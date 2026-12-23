import { expect, test } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeHistory,
  type HistoryOptions,
  type Snapshot,
} from "../src/analysis/history";
import { ChangeIndex } from "../src/collections/changes";
import { collectChanges, collectHistory } from "../src/collectors";
import { gitCli, openRepository, type Repository } from "../src/git";
import { openStore, type Store } from "../src/storage";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const temporary = async (callback: (root: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-shallow-cache-"));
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
  run(directory, "config", "core.autocrlf", "false");
};

const commit = (directory: string, message: string, date: string) => {
  run(directory, "add", "-A");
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

const defaults: HistoryOptions = {
  ref: "main",
  interval: 0,
  include: [],
  exclude: [],
  allFiles: false,
  workers: 2,
  ignoreWhitespace: false,
};

const snapshotsOf = async (history: {
  snapshots: AsyncIterable<Snapshot>;
}): Promise<Snapshot[]> => {
  const snapshots: Snapshot[] = [];
  for await (const snapshot of history.snapshots) snapshots.push(snapshot);
  return snapshots;
};

const snapshotJson = (snapshots: readonly Snapshot[]) =>
  JSON.stringify(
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
    })),
  );

const freshIndex = async (
  repo: Repository,
  tip: string,
): Promise<ChangeIndex> => {
  const rows: { commit: string; path: string }[] = [];
  for await (const row of repo.fileChanges(tip)) {
    for (const path of row.paths) rows.push({ commit: row.commit, path });
  }
  return ChangeIndex.from(rows);
};

const indexJson = (index: ChangeIndex, commits: readonly string[]) => {
  const paths = index.hotspots().map((entry) => entry.path);
  return JSON.stringify({
    commitCount: index.commitCount,
    fileCount: index.fileCount,
    edgeCount: index.edgeCount,
    hotspots: index.hotspots(),
    byPath: paths.map((path) => [path, index.commitsOf(path)]),
    byCommit: commits.map((commit) => [commit, index.filesOf(commit)]),
  });
};

const untouchedStore = (store: Store): Store =>
  new Proxy(store, {
    get() {
      throw new Error("Store must not be accessed for uncacheable history");
    },
  });

const expectUncachedHistoryMatches = async (
  repo: Repository,
  store: Store,
  options: HistoryOptions,
) => {
  const cold = await snapshotsOf(await analyzeHistory(repo, options));
  const collected = await snapshotsOf(
    await collectHistory(repo, untouchedStore(store), options),
  );
  expect(snapshotJson(collected)).toBe(snapshotJson(cold));
  return cold;
};

const expectUncachedChangesMatch = async (
  repo: Repository,
  store: Store,
  commits: readonly string[],
) => {
  const tip = await repo.resolve("main^{commit}");
  const expected = await freshIndex(repo, tip);
  const actual = await collectChanges(repo, untouchedStore(store), {
    ref: "main",
  });
  expect(indexJson(actual, commits)).toBe(indexJson(expected, commits));
  return actual;
};

test("shallow clone deepening and unshallow bypass and later populate the store", async () =>
  temporary(async (root) => {
    const origin = join(root, "origin");
    const shallow = join(root, "shallow");
    await mkdir(origin, { recursive: true });
    init(origin);
    await writeFile(join(origin, "a.py"), "one\ntwo\n");
    const c0 = commit(origin, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(origin, "a.py"), "ONE\ntwo\n");
    await writeFile(join(origin, "b.py"), "b\n");
    const c1 = commit(origin, "edit", "2024-01-02T00:00:00Z");
    await writeFile(join(origin, "c.py"), "c\n");
    const c2 = commit(origin, "add c", "2024-01-03T00:00:00Z");
    await writeFile(join(origin, "d.py"), "d\n");
    const c3 = commit(origin, "add d", "2024-01-04T00:00:00Z");
    const clone = spawnSync(
      "git",
      ["clone", "-q", "--depth", "2", `file://${origin}`, shallow],
      { encoding: "utf8" },
    );
    if (clone.status !== 0)
      throw new Error(`git clone failed: ${clone.stderr}`);
    run(shallow, "config", "user.name", "Test User");
    run(shallow, "config", "user.email", "test@example.org");

    await using store = await openStore(join(root, "aegeus.db"));
    await using repo = await openRepository(shallow, { driver: gitCli() });
    const options: HistoryOptions = { ...defaults, ref: "main" };

    expect(await repo.isHistoryCacheable()).toBe(false);
    await expectUncachedHistoryMatches(repo, store, options);
    await expectUncachedChangesMatch(repo, store, [c0, c1, c2, c3]);
    expect(store.getCommit(c2)).toBeUndefined();
    expect(store.getCommit(c3)).toBeUndefined();
    expect(store.hasChanges(c2)).toBe(false);
    expect(store.getBlame(c2, "a.py", false)).toBeUndefined();

    const worktree = join(root, "shallow-worktree");
    run(shallow, "worktree", "add", "-q", worktree, "-b", "side");
    await using worktreeRepo = await openRepository(worktree, {
      driver: gitCli(),
    });
    expect(await worktreeRepo.isHistoryCacheable()).toBe(false);
    await expectUncachedHistoryMatches(worktreeRepo, store, {
      ...options,
      ref: "side",
    });
    await collectChanges(worktreeRepo, untouchedStore(store), {
      ref: "side",
    });

    run(shallow, "fetch", "-q", "--deepen=1");
    expect(run(shallow, "rev-parse", "--is-shallow-repository")).toBe("true");
    expect(await repo.isHistoryCacheable()).toBe(false);
    const deepened = await expectUncachedHistoryMatches(repo, store, options);
    expect(deepened.map((snapshot) => snapshot.commit.oid)).toEqual([
      c1,
      c2,
      c3,
    ]);
    await expectUncachedChangesMatch(repo, store, [c0, c1, c2, c3]);
    expect(store.getCommit(c1)).toBeUndefined();

    run(shallow, "fetch", "-q", "--unshallow");
    expect(await repo.isHistoryCacheable()).toBe(true);
    const full = await snapshotsOf(await collectHistory(repo, store, options));
    const fullCold = await snapshotsOf(await analyzeHistory(repo, options));
    expect(snapshotJson(full)).toBe(snapshotJson(fullCold));
    expect(full.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
      c1,
      c2,
      c3,
    ]);
    expect(store.getCommit(c0)).toBeDefined();
    expect(store.getCommit(c3)).toBeDefined();
    const fullIndex = await collectChanges(repo, store, { ref: "main" });
    const tip = await repo.resolve("main^{commit}");
    const expectedIndex = await freshIndex(repo, tip);
    expect(indexJson(fullIndex, [c0, c1, c2, c3])).toBe(
      indexJson(expectedIndex, [c0, c1, c2, c3]),
    );
    for (const oid of [c0, c1, c2, c3])
      expect(store.hasChanges(oid)).toBe(true);

    await writeFile(join(shallow, "e.py"), "e\n");
    const c4 = commit(shallow, "add e", "2024-01-05T00:00:00Z");
    const warm = await snapshotsOf(await collectHistory(repo, store, options));
    const warmCold = await snapshotsOf(await analyzeHistory(repo, options));
    expect(snapshotJson(warm)).toBe(snapshotJson(warmCold));
    expect(store.getCommit(c4)).toBeDefined();
    const warmIndex = await collectChanges(repo, store, { ref: "main" });
    const nextTip = await repo.resolve("main^{commit}");
    const expectedWarmIndex = await freshIndex(repo, nextTip);
    expect(indexJson(warmIndex, [c0, c1, c2, c3, c4])).toBe(
      indexJson(expectedWarmIndex, [c0, c1, c2, c3, c4]),
    );
  }));

test("active replacements and grafts bypass the store in worktrees", async () =>
  temporary(async (root) => {
    const directory = join(root, "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "a.py"), "one\ntwo\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "a.py"), "ONE\ntwo\n");
    await writeFile(join(directory, "b.py"), "b\n");
    const c1 = commit(directory, "edit", "2024-01-02T00:00:00Z");
    await writeFile(join(directory, "c.py"), "c\n");
    const c2 = commit(directory, "add c", "2024-01-03T00:00:00Z");

    await using store = await openStore(join(root, "aegeus.db"));
    await using repo = await openRepository(directory, { driver: gitCli() });
    const options: HistoryOptions = { ...defaults, ref: "main" };
    await snapshotsOf(await collectHistory(repo, store, options));
    await collectChanges(repo, store, { ref: "main" });
    const primed = snapshotJson(
      await snapshotsOf(await analyzeHistory(repo, options)),
    );
    expect(store.hasChanges(c2)).toBe(true);
    expect(await repo.isHistoryCacheable()).toBe(true);

    const worktree = join(root, "worktree");
    run(directory, "worktree", "add", "-q", worktree, "-b", "work");
    await using worktreeRepo = await openRepository(worktree, {
      driver: gitCli(),
    });
    expect(await worktreeRepo.isHistoryCacheable()).toBe(true);

    run(directory, "replace", "--graft", c1);
    expect(await repo.isHistoryCacheable()).toBe(false);
    expect(await worktreeRepo.isHistoryCacheable()).toBe(false);
    const replacedCold = await snapshotsOf(
      await analyzeHistory(worktreeRepo, { ...options, ref: "work" }),
    );
    expect(snapshotJson(replacedCold)).not.toBe(primed);
    await expectUncachedHistoryMatches(worktreeRepo, store, {
      ...options,
      ref: "work",
    });
    await expectUncachedChangesMatch(worktreeRepo, store, [c0, c1, c2]);

    run(directory, "replace", "-d", c1);
    expect(await repo.isHistoryCacheable()).toBe(true);
    expect(await worktreeRepo.isHistoryCacheable()).toBe(true);
    const restored = await snapshotsOf(
      await collectHistory(repo, store, options),
    );
    expect(snapshotJson(restored)).toBe(primed);
    await collectChanges(repo, store, { ref: "main" });
    const tip = await repo.resolve("main^{commit}");
    expect(
      indexJson(await collectChanges(repo, store, { ref: "main" }), [
        c0,
        c1,
        c2,
      ]),
    ).toBe(indexJson(await freshIndex(repo, tip), [c0, c1, c2]));

    const graftPath = join(directory, ".git", "info", "grafts");
    await mkdir(join(directory, ".git", "info"), { recursive: true });
    await writeFile(graftPath, "# comment\n\n");
    expect(await repo.isHistoryCacheable()).toBe(true);
    await writeFile(graftPath, `${c1}\n`);
    expect(await repo.isHistoryCacheable()).toBe(false);
    expect(await worktreeRepo.isHistoryCacheable()).toBe(false);
    await expectUncachedHistoryMatches(repo, store, options);
    await expectUncachedChangesMatch(repo, store, [c0, c1, c2]);
    await rm(graftPath);
    expect(await repo.isHistoryCacheable()).toBe(true);
  }));
