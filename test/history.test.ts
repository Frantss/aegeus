import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  openRepository,
  gitCli,
  Repository,
  type Commit,
  type GitConnection,
} from "../src/git";
import {
  analyzeHistory,
  type FileChange,
  type History,
  type HistoryOptions,
  type Snapshot,
} from "../src/analysis/history";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const repository = async (callback: (path: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "git-of-theseus-history-"));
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

const gitCommit = (directory: string, message: string, date: string) => {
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
  return gitCommit(directory, message, date);
};

const commitMerge = (directory: string, date: string) => {
  const result = spawnSync(
    "git",
    ["merge", "--no-ff", "feature", "-m", "merge", "--no-edit"],
    {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GIT_COMMITTER_DATE: date },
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

const analyze = (repo: Repository, overrides: Partial<HistoryOptions> = {}) =>
  analyzeHistory(repo, { ...defaults, ...overrides });

const collect = async (history: History) => {
  const snapshots: Snapshot[] = [];
  for await (const snapshot of history.snapshots) snapshots.push(snapshot);
  return snapshots;
};

const pathsOf = (snapshot: Snapshot) =>
  snapshot.changes.map((change) => change.path);

const linesOf = (change: FileChange) =>
  change.lines === null ? null : Object.fromEntries(change.lines);

const changeOf = (snapshot: Snapshot, path: string) =>
  snapshot.changes.find((change) => change.path === path);

test("maps every reachable commit and samples first-parent snapshots", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.py"), "one\ntwo\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    run(directory, "checkout", "-b", "feature");
    await writeFile(join(directory, "feature.py"), "feature\n");
    const c1 = commit(directory, "feature", "2024-01-02T00:00:00Z");
    run(directory, "checkout", "main");
    await writeFile(join(directory, "b.py"), "b\n");
    const c2 = commit(directory, "main", "2024-01-03T00:00:00Z");
    const c3 = commitMerge(directory, "2024-01-04T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const history = await analyze(repo);
    expect([...history.commits.keys()].sort()).toEqual([c0, c1, c2, c3].sort());

    const snapshots = await collect(history);
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
      c2,
      c3,
    ]);
    expect(pathsOf(snapshots[0]!)).toEqual(["a.py"]);
    expect(linesOf(snapshots[0]!.changes[0]!)).toEqual({ [c0]: 2 });
    expect(pathsOf(snapshots[1]!)).toEqual(["b.py"]);
    expect(linesOf(snapshots[1]!.changes[0]!)).toEqual({ [c2]: 1 });
    expect(pathsOf(snapshots[2]!)).toEqual(["feature.py"]);
    expect(linesOf(snapshots[2]!.changes[0]!)).toEqual({ [c1]: 1 });

    const feature = await analyze(repo, { ref: c1 });
    expect(
      (await collect(feature)).map((snapshot) => snapshot.commit.oid),
    ).toEqual([c0, c1]);
  }));

test("keeps a snapshot only when the gap exceeds the interval", async () =>
  repository(async (directory) => {
    init(directory);
    const dates = [
      "2024-01-01T00:00:00Z",
      "2024-01-01T00:00:10Z",
      "2024-01-01T00:00:20Z",
      "2024-01-01T00:00:30Z",
    ];
    const commits: string[] = [];
    for (const [index, date] of dates.entries()) {
      await writeFile(join(directory, `f${index}.py`), `line ${index}\n`);
      commits.push(commit(directory, `commit ${index}`, date));
    }

    await using repo = await openRepository(directory, { driver: gitCli() });
    const sampled = await collect(await analyze(repo, { interval: 15 }));
    expect(sampled.map((snapshot) => snapshot.commit.oid)).toEqual([
      commits[1]!,
      commits[3]!,
    ]);
    const dense = await collect(await analyze(repo, { interval: 0 }));
    expect(dense.map((snapshot) => snapshot.commit.oid)).toEqual(commits);
  }));

test("skips commits that repeat the previous sampled timestamp", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.py"), "a\n");
    const c0 = commit(directory, "first", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "b.py"), "b\n");
    const c1 = commit(directory, "second", "2024-01-01T00:00:10Z");
    await writeFile(join(directory, "c.py"), "c\n");
    const c2 = commit(directory, "third", "2024-01-01T00:00:10Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const snapshots = await collect(await analyze(repo, { interval: 0 }));
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([c0, c2]);
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).not.toContain(c1);
  }));

test("filters by source file, include globs and exclude globs", async () =>
  repository(async (directory) => {
    init(directory);
    await mkdir(join(directory, "src"), { recursive: true });
    await writeFile(join(directory, "Makefile"), "all:\n");
    await writeFile(join(directory, "src", "app.py"), "app\n");
    await writeFile(join(directory, "src", "notes.md"), "notes\n");
    await writeFile(join(directory, "config.json"), "{}\n");
    await writeFile(join(directory, "data.txt"), "data\n");
    commit(directory, "files", "2024-01-01T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const first = async (overrides: Partial<HistoryOptions>) =>
      pathsOf((await collect(await analyze(repo, overrides)))[0]!);

    expect(await first({})).toEqual(["Makefile", "src/app.py"]);
    expect(await first({ include: ["src/**"] })).toEqual(["src/app.py"]);
    expect(await first({ exclude: ["src/**"] })).toEqual(["Makefile"]);
    expect(await first({ allFiles: true, exclude: ["src/**"] })).toEqual([
      "Makefile",
      "config.json",
      "data.txt",
    ]);
    expect(
      await first({ allFiles: true, include: ["*.json", "src/*.md"] }),
    ).toEqual(["config.json", "src/notes.md"]);
  }));

test("reports modified and deleted files as snapshot changes", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "keep.py"), "one\ntwo\n");
    await writeFile(join(directory, "gone.py"), "gone\n");
    await writeFile(join(directory, "stable.py"), "stable\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "keep.py"), "ONE\ntwo\n");
    await rm(join(directory, "gone.py"));
    const c1 = commit(directory, "edit", "2024-01-02T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const snapshots = await collect(await analyze(repo));
    expect(pathsOf(snapshots[0]!)).toEqual(["gone.py", "keep.py", "stable.py"]);
    expect(linesOf(changeOf(snapshots[0]!, "keep.py")!)).toEqual({ [c0]: 2 });

    const changed = snapshots[1]!;
    expect(pathsOf(changed)).toEqual(["gone.py", "keep.py"]);
    expect(changeOf(changed, "gone.py")).toEqual({
      path: "gone.py",
      lines: null,
    });
    expect(linesOf(changeOf(changed, "keep.py")!)).toEqual({
      [c0]: 1,
      [c1]: 1,
    });
    expect(changeOf(changed, "stable.py")).toBeUndefined();
  }));

test("emits snapshots that contain no changes", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.py"), "a\n");
    const c0 = commit(directory, "code", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "notes.md"), "notes\n");
    const c1 = commit(directory, "docs", "2024-01-02T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const filtered = await collect(await analyze(repo));
    expect(filtered.map((snapshot) => snapshot.commit.oid)).toEqual([c0, c1]);
    expect(filtered[1]!.changes).toEqual([]);

    const everything = await collect(await analyze(repo, { allFiles: true }));
    expect(pathsOf(everything[1]!)).toEqual(["notes.md"]);
    expect(linesOf(everything[1]!.changes[0]!)).toEqual({ [c1]: 1 });
  }));

test("includes symlink blobs and skips gitlinks", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.py"), "one\ntwo\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await symlink("a.py", join(directory, "link.py"));
    const c1 = commit(directory, "symlink", "2024-01-02T00:00:00Z");
    run(directory, "update-index", "--add", "--cacheinfo", `160000,${c0},sub`);
    const c2 = gitCommit(directory, "gitlink", "2024-01-03T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const snapshots = await collect(await analyze(repo, { allFiles: true }));
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([
      c0,
      c1,
      c2,
    ]);
    expect(pathsOf(snapshots[1]!)).toEqual(["link.py"]);
    expect(linesOf(snapshots[1]!.changes[0]!)).toEqual({ [c1]: 1 });
    expect(snapshots[2]!.changes).toEqual([]);
  }));

test("ignores whitespace changes only when asked", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "w.py"), "x = 1\ny = 2\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "w.py"), "x  = 1\ny = 2\n");
    const c1 = commit(directory, "spacing", "2024-01-02T00:00:00Z");
    await writeFile(join(directory, "w.py"), "x  = 1\ny = 3\n");
    const c2 = commit(directory, "edit", "2024-01-03T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const plain = await collect(await analyze(repo));
    expect(linesOf(changeOf(plain[1]!, "w.py")!)).toEqual({
      [c0]: 1,
      [c1]: 1,
    });
    expect(linesOf(changeOf(plain[2]!, "w.py")!)).toEqual({
      [c1]: 1,
      [c2]: 1,
    });
    const ignoring = await collect(
      await analyze(repo, { ignoreWhitespace: true }),
    );
    expect(linesOf(changeOf(ignoring[0]!, "w.py")!)).toEqual({ [c0]: 2 });
    const snap1 = changeOf(ignoring[1]!, "w.py");
    if (snap1 !== undefined) expect(linesOf(snap1)).toEqual({ [c0]: 2 });
    expect(linesOf(changeOf(ignoring[2]!, "w.py")!)).toEqual({
      [c0]: 1,
      [c2]: 1,
    });
  }));

const fakeCommit = (oid: string, parents: string[] = []): Commit => ({
  oid,
  parents,
  author: { name: "Test", email: "test@example.org" },
  authoredAt: new Date("2024-01-01T00:00:00Z"),
  committedAt: new Date("2024-01-01T00:00:00Z"),
});

const fakeRepository = (
  files: string[],
  blame: (path: string) => AsyncGenerator<{
    commit: string;
    originalLine: number;
    finalLine: number;
    lineCount: number;
  }>,
) => {
  const connection: GitConnection = {
    resolve: async () => "tip",
    async *commits() {
      yield fakeCommit("tip");
    },
    refs: () => {
      throw new Error("Unexpected refs query");
    },
    async *tree() {
      for (const path of files)
        yield { path, mode: "100644", type: "blob", oid: `oid-${path}` };
    },
    diff: () => {
      throw new Error("Unexpected diff query");
    },
    blame: (query) => blame(query.path),
    async [Symbol.asyncDispose]() {},
  };
  return new Repository(connection);
};

test("bounds concurrent blame work and streams each file", async () => {
  let active = 0;
  let maximum = 0;
  const repo = fakeRepository(
    Array.from({ length: 6 }, (_, index) => `f${index}.py`),
    async function* () {
      active++;
      maximum = Math.max(maximum, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield { commit: "origin", originalLine: 1, finalLine: 1, lineCount: 1 };
      } finally {
        active--;
      }
    },
  );

  const history = await analyze(repo, { workers: 2 });
  const snapshots = await collect(history);
  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]!.changes).toHaveLength(6);
  expect(linesOf(snapshots[0]!.changes[0]!)).toEqual({ origin: 1 });
  expect(maximum).toBe(2);
  expect(active).toBe(0);
});

test("propagates blame failures", async () => {
  const repo = fakeRepository(["a.py", "b.py"], async function* (path) {
    if (path === "b.py") throw new Error("blame exploded");
    yield { commit: "origin", originalLine: 1, finalLine: 1, lineCount: 1 };
  });

  const history = await analyze(repo);
  await expect(collect(history)).rejects.toThrow("blame exploded");
});

test("rejects invalid options and stops when aborted", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.py"), "a\n");
    commit(directory, "base", "2024-01-01T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    await expect(analyze(repo, { interval: -1 })).rejects.toBeInstanceOf(
      RangeError,
    );
    await expect(analyze(repo, { workers: 0 })).rejects.toBeInstanceOf(
      RangeError,
    );

    const controller = new AbortController();
    const history = await analyze(repo, { signal: controller.signal });
    controller.abort(new Error("stopped"));
    await expect(
      history.snapshots[Symbol.asyncIterator]().next(),
    ).rejects.toThrow("stopped");
  }));
