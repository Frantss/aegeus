import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeHistory,
  type FileChange,
  type History,
  type HistoryOptions,
  type Snapshot,
} from "../src/analysis/history";
import { buildDatasets } from "../src/analysis/datasets";
import { collectChanges, collectHistory } from "../src/collectors";
import { gitCli, openRepository, type Repository } from "../src/git";
import { openStore, type Store } from "../src/storage";
import { buildFixture } from "./fixtures/theseus/fixture";

type ChangeRow = { commit: string; paths: string[] };
type FileChangesOptions = { exclude?: string; signal?: AbortSignal };

interface FileChangesRepository extends Repository {
  fileChanges(
    tip: string,
    options?: FileChangesOptions,
  ): AsyncIterable<ChangeRow>;
}

type CallCounts = {
  resolve: number;
  commits: number;
  tree: number;
  diff: number;
  blame: number;
  fileChanges: number;
};

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const temporary = async (callback: (root: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "git-of-theseus-collectors-"));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

const init = (directory: string) => {
  run(directory, "init", "-b", "main");
  run(directory, "config", "user.name", "Test User");
  run(directory, "config", "user.email", "test@example.org");
};

const commitWith = (directory: string, message: string, date: string) => {
  const result = spawnSync(
    "git",
    ["commit", "-m", message, "--date", date, "--no-gpg-sign"],
    {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GIT_COMMITTER_DATE: date },
    },
  );
  if (result.status !== 0)
    throw new Error(`git commit failed: ${result.stderr}`);
  return run(directory, "rev-parse", "HEAD");
};

const commit = (directory: string, message: string, date: string) => {
  run(directory, "add", "-A");
  return commitWith(directory, message, date);
};

const commitEmpty = (directory: string, message: string, date: string) => {
  const result = spawnSync(
    "git",
    ["commit", "--allow-empty", "-m", message, "--date", date, "--no-gpg-sign"],
    {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GIT_COMMITTER_DATE: date },
    },
  );
  if (result.status !== 0)
    throw new Error(`git commit failed: ${result.stderr}`);
  return run(directory, "rev-parse", "HEAD");
};

const commitMerge = (directory: string, date: string) => {
  const result = spawnSync(
    "git",
    ["merge", "--no-ff", "feature", "-m", "merge", "--no-edit"],
    {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
    },
  );
  if (result.status !== 0)
    throw new Error(`git merge failed: ${result.stderr}`);
  return run(directory, "rev-parse", "HEAD");
};

const defaults: HistoryOptions = {
  ref: "main",
  interval: 0,
  include: [],
  exclude: [],
  allFiles: false,
  workers: 2,
  ignoreWhitespace: false,
};

const collectSnapshots = async (history: History): Promise<Snapshot[]> => {
  const snapshots: Snapshot[] = [];
  for await (const snapshot of history.snapshots) snapshots.push(snapshot);
  return snapshots;
};

const snapshotJson = (snapshots: readonly Snapshot[]) =>
  snapshots.map((snapshot) => ({
    oid: snapshot.commit.oid,
    changes: snapshot.changes.map((change) => ({
      path: change.path,
      lines:
        change.lines === null
          ? null
          : [...change.lines].sort(([left], [right]) =>
              left < right ? -1 : left > right ? 1 : 0,
            ),
    })),
  }));

const linesOf = (change: FileChange) =>
  change.lines === null ? null : Object.fromEntries(change.lines);

const changeOf = (snapshot: Snapshot, path: string) =>
  snapshot.changes.find((change) => change.path === path);

const countingRepository = (repository: Repository) => {
  const counts: CallCounts = {
    resolve: 0,
    commits: 0,
    tree: 0,
    diff: 0,
    blame: 0,
    fileChanges: 0,
  };
  const fileChangeQueries: Array<{ tip: string; exclude?: string }> = [];
  const fileChangeRows: ChangeRow[][] = [];
  const reset = () => {
    for (const key of Object.keys(counts) as (keyof CallCounts)[])
      counts[key] = 0;
    fileChangeQueries.length = 0;
    fileChangeRows.length = 0;
  };
  const proxy = new Proxy(repository, {
    get(target, property) {
      if (property === "fileChanges") {
        return async function* (
          tip: string,
          options?: FileChangesOptions,
        ): AsyncGenerator<ChangeRow> {
          counts.fileChanges++;
          fileChangeQueries.push({
            tip,
            ...(options?.exclude === undefined
              ? {}
              : { exclude: options.exclude }),
          });
          const rows: ChangeRow[] = [];
          const iterable = (target as FileChangesRepository).fileChanges(
            tip,
            options,
          );
          for await (const row of iterable) {
            rows.push(row);
            yield row;
          }
          fileChangeRows.push(rows);
        };
      }
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (typeof property === "string" && property in counts)
          counts[property as keyof CallCounts]++;
        return value.apply(target, args);
      };
    },
  });
  return {
    repository: proxy as Repository,
    counts,
    reset,
    fileChangeQueries,
    fileChangeRows,
  };
};

const countingStore = (store: Store) => {
  const writtenCommits: string[][] = [];
  const writtenChanges: Array<Array<{ commit: string; paths: string[] }>> = [];
  const writtenBlames: Array<{
    commit: string;
    path: string;
    ignoreWhitespace: boolean;
  }> = [];
  const reset = () => {
    writtenCommits.length = 0;
    writtenChanges.length = 0;
    writtenBlames.length = 0;
  };
  const proxy = new Proxy(store, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (property === "putCommits") {
          const commits = [...(args[0] as Iterable<{ oid: string }>)];
          writtenCommits.push(commits.map((entry) => entry.oid));
          return value.apply(target, [commits]);
        }
        if (property === "putChanges") {
          const rows = [
            ...(args[0] as Iterable<{ commit: string; paths: string[] }>),
          ];
          writtenChanges.push(rows);
          return value.apply(target, [rows]);
        }
        if (property === "putBlame") {
          writtenBlames.push({
            commit: args[0] as string,
            path: args[1] as string,
            ignoreWhitespace: args[2] as boolean,
          });
          return value.apply(target, args);
        }
        return value.apply(target, args);
      };
    },
  });
  return {
    store: proxy as Store,
    writtenCommits,
    writtenChanges,
    writtenBlames,
    reset,
  };
};

const commitOids = (rows: Iterable<{ commit: string; path: string }>) =>
  new Set([...rows].map((row) => row.commit));

test("collectHistory and collectChanges avoid repeated Git collection", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "a.py"), "one\ntwo\n");
    await writeFile(join(directory, "empty.py"), "");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "a.py"), "one\nTWO\n");
    await writeFile(join(directory, "b.py"), "b\n");
    const c1 = commit(directory, "edit", "2024-01-02T00:00:00Z");
    const c2 = commitEmpty(directory, "empty", "2024-01-03T00:00:00Z");

    await using rawStore = await openStore(join(root, "theseus.db"));
    const store = countingStore(rawStore);
    await using rawRepo = await openRepository(directory, { driver: gitCli() });
    const repo = countingRepository(rawRepo);
    const options: HistoryOptions = { ...defaults, ref: "main" };

    const first = await collectHistory(repo.repository, store.store, options);
    const firstSnapshots = await collectSnapshots(first);
    expect(first.commits.size).toBe(3);
    expect(first.commits.get(c2)!.parents).toEqual([c1]);
    expect(store.store.getCommit(c0)).toBeDefined();
    expect(store.store.getBlame(c0, "empty.py", false)).toEqual(new Map());
    expect(store.store.getBlame(c0, "a.py", false)?.get(c0)).toBe(2);
    expect(firstSnapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
      c1,
      c2,
    ]);

    const baseline = await analyzeHistory(rawRepo, options);
    expect(snapshotJson(firstSnapshots)).toEqual(
      snapshotJson(await collectSnapshots(baseline)),
    );

    repo.reset();
    store.reset();
    const second = await collectHistory(repo.repository, store.store, options);
    const secondSnapshots = await collectSnapshots(second);
    expect(repo.counts.commits).toBe(0);
    expect(repo.counts.blame).toBe(0);
    expect(repo.counts.tree).toBe(1);
    expect(store.writtenCommits).toEqual([]);
    expect(store.writtenBlames).toEqual([]);
    expect(snapshotJson(secondSnapshots)).toEqual(snapshotJson(firstSnapshots));

    repo.reset();
    const firstChanges = await collectChanges(repo.repository, store.store, {
      ref: "main",
    });
    expect(firstChanges).toBeDefined();
    expect(repo.counts.commits).toBe(0);
    expect(repo.counts.fileChanges).toBe(1);
    expect(store.store.hasChanges(c0)).toBe(true);
    expect(store.store.hasChanges(c1)).toBe(true);
    expect(store.store.hasChanges(c2)).toBe(true);
    expect(commitOids(store.store.changes(c2))).toEqual(new Set([c0, c1]));

    repo.reset();
    const secondChanges = await collectChanges(repo.repository, store.store, {
      ref: "main",
    });
    expect(secondChanges).toBeDefined();
    expect(repo.counts.commits).toBe(0);
    expect(repo.counts.fileChanges).toBe(0);
    expect(store.store.hasChanges(c2)).toBe(true);
  }));

test("append refresh persists only new commits, changes and blames", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "a.py"), "a1\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "b.py"), "b1\n");
    const c1 = commit(directory, "add b", "2024-01-02T00:00:00Z");

    await using rawStore = await openStore(join(root, "theseus.db"));
    const store = countingStore(rawStore);
    await using rawRepo = await openRepository(directory, { driver: gitCli() });
    const repo = countingRepository(rawRepo);
    const options: HistoryOptions = { ...defaults, ref: "main" };

    await collectSnapshots(
      await collectHistory(repo.repository, store.store, options),
    );
    await collectChanges(repo.repository, store.store, { ref: "main" });
    expect(store.store.hasChanges(c1)).toBe(true);

    await writeFile(join(directory, "a.py"), "a2\n");
    const c2 = commit(directory, "edit", "2024-01-03T00:00:00Z");

    repo.reset();
    store.reset();
    const history = await collectHistory(repo.repository, store.store, options);
    const snapshots = await collectSnapshots(history);
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
      c1,
      c2,
    ]);
    expect(repo.counts.commits).toBe(1);
    expect(repo.counts.blame).toBe(1);
    expect(store.writtenCommits).toEqual([[c2]]);
    expect(store.writtenBlames.map((entry) => entry.path)).toEqual(["a.py"]);
    const baseline = await analyzeHistory(rawRepo, options);
    expect(snapshotJson(snapshots)).toEqual(
      snapshotJson(await collectSnapshots(baseline)),
    );

    repo.reset();
    store.reset();
    await collectChanges(repo.repository, store.store, { ref: "main" });
    expect(repo.counts.commits).toBe(0);
    expect(repo.counts.fileChanges).toBe(1);
    expect(repo.fileChangeQueries).toEqual([{ tip: c2, exclude: c1 }]);
    expect(repo.fileChangeRows).toHaveLength(1);
    expect(repo.fileChangeRows[0]!.map((row) => row.commit)).toEqual([c2]);
    expect(repo.fileChangeRows[0]![0]!.paths).toContain("a.py");
    expect(store.writtenChanges).toHaveLength(1);
    expect(store.writtenChanges[0]!.map((row) => row.commit)).toEqual([c2]);
    expect(store.store.hasChanges(c2)).toBe(true);

    repo.reset();
    await collectChanges(repo.repository, store.store, { ref: "main" });
    expect(repo.counts.fileChanges).toBe(0);
  }));

test("reuses stored metadata across branches and rewinds", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "a.py"), "a\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    run(directory, "checkout", "-b", "feature");
    await writeFile(join(directory, "feature.py"), "f\n");
    const c1 = commit(directory, "feature", "2024-01-02T00:00:00Z");
    run(directory, "checkout", "main");
    await writeFile(join(directory, "b.py"), "b\n");
    const c2 = commit(directory, "main", "2024-01-03T00:00:00Z");
    const c3 = commitMerge(directory, "2024-01-04T00:00:00Z");

    await using rawStore = await openStore(join(root, "theseus.db"));
    const store = countingStore(rawStore);
    await using rawRepo = await openRepository(directory, { driver: gitCli() });
    const repo = countingRepository(rawRepo);

    const main = await collectHistory(repo.repository, store.store, defaults);
    const mainSnapshots = await collectSnapshots(main);
    expect(main.commits.get(c3)!.parents).toEqual([c2, c1]);
    expect(main.commits.get(c1)).toBeDefined();

    repo.reset();
    store.reset();
    const repeated = await collectHistory(
      repo.repository,
      store.store,
      defaults,
    );
    expect(snapshotJson(await collectSnapshots(repeated))).toEqual(
      snapshotJson(mainSnapshots),
    );
    expect(repo.counts.commits).toBe(0);
    expect(repeated.commits.get(c3)!.parents).toEqual([c2, c1]);
    expect(store.writtenCommits).toEqual([]);

    repo.reset();
    const featureOptions: HistoryOptions = { ...defaults, ref: c1 };
    const feature = await collectHistory(
      repo.repository,
      store.store,
      featureOptions,
    );
    const featureSnapshots = await collectSnapshots(feature);
    expect(repo.counts.commits).toBe(0);
    expect(snapshotJson(featureSnapshots)).toEqual(
      snapshotJson(
        await collectSnapshots(await analyzeHistory(rawRepo, featureOptions)),
      ),
    );

    repo.reset();
    const rewind = await collectHistory(repo.repository, store.store, {
      ...defaults,
      ref: c0,
    });
    const rewindSnapshots = await collectSnapshots(rewind);
    expect(repo.counts.commits).toBe(0);
    expect(repo.counts.blame).toBe(0);
    expect(rewindSnapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
    ]);

    await collectChanges(repo.repository, store.store, { ref: "main" });
    repo.reset();
    await collectChanges(repo.repository, store.store, { ref: c1 });
    expect(repo.fileChangeQueries).toEqual([{ tip: c1, exclude: c0 }]);
    expect(commitOids(store.store.changes(c1))).toEqual(new Set([c0, c1]));

    repo.reset();
    await collectChanges(repo.repository, store.store, { ref: c0 });
    expect(repo.counts.fileChanges).toBe(0);
    expect(commitOids(store.store.changes(c0))).toEqual(new Set([c0]));
  }));

test("handles shallow repository boundaries", async () =>
  temporary(async (root) => {
    const origin = join(root, "origin");
    const shallow = join(root, "shallow");
    await mkdir(origin, { recursive: true });
    init(origin);
    await writeFile(join(origin, "a.py"), "a1\n");
    const c0 = commit(origin, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(origin, "a.py"), "a2\n");
    const c1 = commit(origin, "edit", "2024-01-02T00:00:00Z");
    await writeFile(join(origin, "b.py"), "b\n");
    const c2 = commit(origin, "add", "2024-01-03T00:00:00Z");
    const clone = spawnSync(
      "git",
      ["clone", "-q", "--depth", "2", `file://${origin}`, shallow],
      { encoding: "utf8" },
    );
    if (clone.status !== 0)
      throw new Error(`git clone failed: ${clone.stderr}`);
    run(shallow, "config", "user.name", "Test User");
    run(shallow, "config", "user.email", "test@example.org");

    await using rawStore = await openStore(join(root, "theseus.db"));
    const store = countingStore(rawStore);
    await using rawRepo = await openRepository(shallow, { driver: gitCli() });
    const repo = countingRepository(rawRepo);
    const options: HistoryOptions = { ...defaults, ref: "main" };

    const stored = await collectHistory(repo.repository, store.store, options);
    const storedSnapshots = await collectSnapshots(stored);
    expect([...stored.commits.keys()].sort()).toEqual([c1, c2].sort());
    expect(stored.commits.has(c0)).toBe(false);
    expect(stored.commits.get(c1)!.parents).toEqual([]);
    expect(storedSnapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c1,
      c2,
    ]);
    expect(snapshotJson(storedSnapshots)).toEqual(
      snapshotJson(
        await collectSnapshots(await analyzeHistory(rawRepo, options)),
      ),
    );

    repo.reset();
    store.reset();
    await collectSnapshots(
      await collectHistory(repo.repository, store.store, options),
    );
    expect(repo.counts.commits).toBe(1);
    expect(repo.counts.blame).toBe(2);
    expect(store.writtenCommits).toEqual([]);
    expect(store.writtenChanges).toEqual([]);
    expect(store.writtenBlames).toEqual([]);

    const shallowIndex = await collectChanges(repo.repository, store.store, {
      ref: "main",
    });
    expect(shallowIndex.filesOf(c1)).toEqual(["a.py"]);
    expect(shallowIndex.filesOf(c2)).toEqual(["b.py"]);
    expect(store.writtenChanges).toEqual([]);
    expect(store.store.hasChanges(c1)).toBe(false);
    expect(store.store.hasChanges(c2)).toBe(false);
    expect([...store.store.changes(c2)]).toEqual([]);

    await writeFile(join(shallow, "c.py"), "c\n");
    const c3 = commit(shallow, "new", "2024-01-04T00:00:00Z");
    repo.reset();
    const appended = await collectChanges(repo.repository, store.store, {
      ref: "main",
    });
    expect(repo.fileChangeQueries).toEqual([{ tip: c3 }]);
    expect(appended.filesOf(c3)).toEqual(["c.py"]);
    expect(store.writtenChanges).toEqual([]);
    expect(store.store.hasChanges(c3)).toBe(false);
  }));

test("recovers from failed blame and change collections", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "a.py"), "a\n");
    await writeFile(join(directory, "b.py"), "b\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "c.py"), "c\n");
    const c1 = commit(directory, "add c", "2024-01-02T00:00:00Z");
    await writeFile(join(directory, "d.py"), "d\n");
    const c2 = commit(directory, "add d", "2024-01-03T00:00:00Z");

    await using rawStore = await openStore(join(root, "theseus.db"));
    await using rawRepo = await openRepository(directory, { driver: gitCli() });
    await collectChanges(rawRepo, rawStore, { ref: c1 });
    expect(rawStore.hasChanges(c1)).toBe(true);

    let failChanges = true;
    const changeFailure = new Proxy(rawRepo, {
      get(target, property) {
        if (property === "fileChanges") {
          return async function* (
            tip: string,
            options?: FileChangesOptions,
          ): AsyncGenerator<ChangeRow> {
            for await (const row of (
              target as FileChangesRepository
            ).fileChanges(tip, options)) {
              if (failChanges) {
                failChanges = false;
                yield row;
                throw new Error("changes failed");
              }
              yield row;
            }
          };
        }
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => value.apply(target, args);
      },
    }) as Repository;
    await expect(
      collectChanges(changeFailure, rawStore, { ref: c2 }),
    ).rejects.toThrow("changes failed");
    expect(rawStore.hasChanges(c1)).toBe(true);
    expect(rawStore.hasChanges(c2)).toBe(false);
    await collectChanges(changeFailure, rawStore, { ref: c2 });
    expect(rawStore.hasChanges(c2)).toBe(true);

    const blameRepo = countingRepository(rawRepo);
    let failBlame = true;
    const failingQuery = {
      resolved() {
        return failingQuery;
      },
      ignoreWhitespace() {
        return failingQuery;
      },
      signal() {
        return failingQuery;
      },
      [Symbol.asyncIterator]() {
        return {
          async next() {
            throw new Error("blame failed");
          },
        };
      },
    };
    const blameFailure = new Proxy(blameRepo.repository, {
      get(target, property) {
        if (property === "blame") {
          return (revision: string, path: string) => {
            if (path === "b.py" && failBlame) {
              failBlame = false;
              return failingQuery as unknown as ReturnType<Repository["blame"]>;
            }
            return (target as Repository).blame(revision, path);
          };
        }
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => value.apply(target, args);
      },
    }) as Repository;
    const options: HistoryOptions = { ...defaults, ref: c0, workers: 1 };
    await expect(
      collectSnapshots(await collectHistory(blameFailure, rawStore, options)),
    ).rejects.toThrow("blame failed");
    expect(rawStore.getBlame(c0, "a.py", false)).toBeDefined();
    expect(rawStore.getBlame(c0, "b.py", false)).toBeUndefined();
    blameRepo.reset();
    const recovered = await collectSnapshots(
      await collectHistory(blameFailure, rawStore, options),
    );
    expect(blameRepo.counts.blame).toBe(1);
    expect(recovered[0]!.changes.map((change) => change.path)).toEqual([
      "a.py",
      "b.py",
    ]);
  }));

test("collectHistory matches no-store dataset JSON on the fixture", async () =>
  temporary(async (root) => {
    const directory = join(root, "fixture");
    await buildFixture(directory);
    await using store = await openStore(join(root, "theseus.db"));
    await using repo = await openRepository(directory, { driver: gitCli() });
    const cases: Array<Partial<HistoryOptions>> = [
      { ref: "master", interval: 0 },
      {
        ref: "master",
        interval: 604800,
        include: ["src/**", "*.ts"],
        exclude: ["**/*.py"],
      },
      {
        ref: "master",
        interval: 604800,
        allFiles: true,
        ignoreWhitespace: true,
      },
    ];
    for (const overrides of cases) {
      const options: HistoryOptions = { ...defaults, ...overrides };
      const plain = await analyzeHistory(repo, options);
      const stored = await collectHistory(repo, store, options);
      expect([...stored.commits.keys()].sort()).toEqual(
        [...plain.commits.keys()].sort(),
      );
      expect(JSON.stringify(await buildDatasets(stored))).toBe(
        JSON.stringify(await buildDatasets(plain)),
      );
    }
  }));

test("keys blame observations by revision, path and whitespace option", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "w.py"), "x = 1\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "w.py"), "x  = 1\n");
    const c1 = commit(directory, "spacing", "2024-01-02T00:00:00Z");

    await using rawStore = await openStore(join(root, "theseus.db"));
    const store = countingStore(rawStore);
    await using rawRepo = await openRepository(directory, { driver: gitCli() });
    const repo = countingRepository(rawRepo);
    const options: HistoryOptions = { ...defaults, ref: "main" };

    const plain = await collectSnapshots(
      await collectHistory(repo.repository, store.store, options),
    );
    expect(linesOf(changeOf(plain[1]!, "w.py")!)).toEqual({ [c1]: 1 });
    expect(store.store.getBlame(c1, "w.py", false)).toEqual(new Map([[c1, 1]]));

    repo.reset();
    store.reset();
    const ignoringOptions: HistoryOptions = {
      ...options,
      ignoreWhitespace: true,
    };
    const ignoring = await collectSnapshots(
      await collectHistory(repo.repository, store.store, ignoringOptions),
    );
    expect(linesOf(changeOf(ignoring[1]!, "w.py")!)).toEqual({ [c0]: 1 });
    expect(repo.counts.blame).toBe(2);
    expect(store.store.getBlame(c1, "w.py", true)).toEqual(new Map([[c0, 1]]));
    expect(store.store.getBlame(c1, "w.py", false)).toEqual(new Map([[c1, 1]]));
    expect(snapshotJson(ignoring)).toEqual(
      snapshotJson(
        await collectSnapshots(await analyzeHistory(rawRepo, ignoringOptions)),
      ),
    );

    repo.reset();
    await collectSnapshots(
      await collectHistory(repo.repository, store.store, options),
    );
    expect(repo.counts.blame).toBe(0);

    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      collectHistory(repo.repository, store.store, {
        ...options,
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
    await expect(
      collectChanges(repo.repository, store.store, {
        ref: "main",
        signal: controller.signal,
      }),
    ).rejects.toThrow("stopped");
  }));
