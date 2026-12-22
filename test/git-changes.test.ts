import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  gitCli,
  GitError,
  openRepository,
  Repository,
  type GitConnection,
} from "../src/git";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const repository = async (callback: (path: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "git-of-theseus-changes-"));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

const init = (directory: string, objectFormat?: string) => {
  run(
    directory,
    "init",
    "-b",
    "main",
    ...(objectFormat === undefined ? [] : [`--object-format=${objectFormat}`]),
  );
  run(directory, "config", "user.name", "Test User");
  run(directory, "config", "user.email", "test@example.org");
};

const commit = (directory: string, message: string, date: string) => {
  run(directory, "add", "-A");
  const result = spawnSync(
    "git",
    ["commit", "-m", message, "--date", date, "--no-gpg-sign", "--allow-empty"],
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

const commitMerge = (directory: string, date: string, branch: string) => {
  const result = spawnSync(
    "git",
    ["merge", "--no-ff", branch, "-m", "merge", "--no-edit"],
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

const collectChanges = async (
  repo: Repository,
  tip: string,
  options: { exclude?: string; signal?: AbortSignal } = {},
) => {
  const rows: { commit: string; paths: string[] }[] = [];
  for await (const row of repo.fileChanges(tip, options)) rows.push(row);
  return rows;
};

const normalize = (row: { commit: string; paths: string[] }) => ({
  commit: row.commit,
  paths: [...row.paths].sort(),
});

const naiveChanges = async (
  repo: Repository,
  tip: string,
  exclude?: string,
) => {
  let query = repo.commits().from(tip).firstParent();
  if (exclude !== undefined) query = query.exclude(exclude);
  const rows: { commit: string; paths: string[] }[] = [];
  for await (const commit of query) {
    const paths: string[] = [];
    if (commit.parents.length === 0) {
      for await (const entry of repo.tree(commit.oid).recursive()) {
        if (entry.type !== "tree") paths.push(entry.path);
      }
    } else {
      for await (const change of repo.diff(commit.parents[0]!, commit.oid)) {
        paths.push(change.path);
        if (change.previousPath !== undefined) paths.push(change.previousPath);
      }
    }
    rows.push({ commit: commit.oid, paths: paths.sort() });
  }
  return rows;
};

test("fileChanges matches naive first-parent diffs across merges, root, empty commits, renames and odd paths", async () =>
  repository(async (directory) => {
    init(directory);
    await mkdir(join(directory, "dir"), { recursive: true });
    const leadingNewline = "\nleading-newline.txt";
    const trailingNewline = "trailing-newline\n";
    const markerLike = "COMMIT-HEADER-0000";
    const hashLike40 = "0".repeat(40);
    const hashLike64 = "f".repeat(64);
    await writeFile(join(directory, "alpha.txt"), "alpha\n");
    await writeFile(join(directory, "dir", "space name\t[ok].txt"), "tab\n");
    await writeFile(join(directory, leadingNewline), "leading\n");
    await writeFile(join(directory, trailingNewline), "trailing\n");
    await writeFile(join(directory, markerLike), "marker\n");
    await writeFile(join(directory, hashLike40), "hash40\n");
    await writeFile(join(directory, hashLike64), "hash64\n");
    const root = commit(directory, "root", "2024-01-01T00:00:00Z");

    const empty = commit(directory, "empty", "2024-01-02T00:00:00Z");

    await writeFile(join(directory, root), "named after root\n");
    await writeFile(join(directory, empty), "named after empty\n");
    const hashNamed = commit(
      directory,
      "hash named files",
      "2024-01-03T00:00:00Z",
    );

    run(directory, "checkout", "-b", "feature");
    await writeFile(join(directory, "feature.txt"), "feature\n");
    const feature = commit(directory, "feature", "2024-01-04T00:00:00Z");

    run(directory, "checkout", "main");
    await mkdir(join(directory, "renamed"), { recursive: true });
    await rename(
      join(directory, "dir", "space name\t[ok].txt"),
      join(directory, "renamed", "new\tname.txt"),
    );
    await writeFile(join(directory, "alpha.txt"), "ALPHA\n");
    const main = commit(
      directory,
      "main rename and edit",
      "2024-01-05T00:00:00Z",
    );

    const merge = commitMerge(directory, "2024-01-06T00:00:00Z", "feature");

    await rm(join(directory, trailingNewline));
    const deletion = commit(
      directory,
      "delete trailing newline",
      "2024-01-07T00:00:00Z",
    );

    await using repo = await openRepository(directory, { driver: gitCli() });
    const actual = await collectChanges(repo, "HEAD");
    const expected = await naiveChanges(repo, "HEAD");
    expect(actual.map(normalize)).toEqual(expected.map(normalize));
    expect(actual.map((row) => row.commit)).toEqual([
      deletion,
      merge,
      main,
      hashNamed,
      empty,
      root,
    ]);
    expect(actual.map((row) => row.commit)).not.toContain(feature);

    const byCommit = new Map(
      actual.map((row) => [row.commit, [...row.paths].sort()]),
    );
    expect(byCommit.get(empty)).toEqual([]);
    expect(byCommit.get(root)).toEqual(
      [
        "alpha.txt",
        "dir/space name\t[ok].txt",
        leadingNewline,
        trailingNewline,
        markerLike,
        hashLike40,
        hashLike64,
      ].sort(),
    );
    expect(byCommit.get(hashNamed)).toEqual([empty, root].sort());
    expect(byCommit.get(main)).toEqual(
      ["alpha.txt", "dir/space name\t[ok].txt", "renamed/new\tname.txt"].sort(),
    );
    expect(byCommit.get(merge)).toEqual(["feature.txt"]);
    expect(byCommit.get(deletion)).toEqual([trailingNewline]);
  }));

test("fileChanges excludes reachable history with Git append, rewind and divergence semantics", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.txt"), "a\n");
    const a = commit(directory, "a", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "b.txt"), "b\n");
    const b = commit(directory, "b", "2024-01-02T00:00:00Z");
    await writeFile(join(directory, "c.txt"), "c\n");
    const c = commit(directory, "c", "2024-01-03T00:00:00Z");

    run(directory, "checkout", "-b", "side", a);
    await writeFile(join(directory, "s1.txt"), "s1\n");
    const s1 = commit(directory, "s1", "2024-01-04T00:00:00Z");
    await writeFile(join(directory, "s2.txt"), "s2\n");
    const s2 = commit(directory, "s2", "2024-01-05T00:00:00Z");

    run(directory, "checkout", "main");
    const merge = commitMerge(directory, "2024-01-06T00:00:00Z", "side");

    await using repo = await openRepository(directory, { driver: gitCli() });
    const check = async (tip: string, exclude?: string) => {
      const actual = await collectChanges(
        repo,
        tip,
        exclude === undefined ? {} : { exclude },
      );
      const expected = await naiveChanges(repo, tip, exclude);
      expect(actual.map(normalize)).toEqual(expected.map(normalize));
      return actual;
    };

    expect((await check(merge)).map((row) => row.commit)).toEqual([
      merge,
      c,
      b,
      a,
    ]);
    expect((await check(merge, c)).map((row) => row.commit)).toEqual([merge]);
    expect(await check(c, merge)).toEqual([]);
    expect((await check(s2, c)).map((row) => row.commit)).toEqual([s2, s1]);
    expect(await check(s2, merge)).toEqual([]);
    expect((await check(c, s2)).map((row) => row.commit)).toEqual([c, b]);
  }));

test("fileChanges falls back to commits, tree and diff on drivers without bulk support", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.txt"), "a\n");
    const root = commit(directory, "root", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "leading\nname.txt"), "odd\n");
    const odd = commit(directory, "odd", "2024-01-02T00:00:00Z");
    await rename(join(directory, "a.txt"), join(directory, "moved.txt"));
    const moved = commit(directory, "move", "2024-01-03T00:00:00Z");
    const empty = commit(directory, "empty", "2024-01-04T00:00:00Z");

    const inner = await gitCli().open(directory);
    const connection: GitConnection = {
      resolve: (revision) => inner.resolve(revision),
      commits: (query) => inner.commits(query),
      refs: (query) => inner.refs(query),
      tree: (query) => inner.tree(query),
      diff: (query) => inner.diff(query),
      blame: (query) => inner.blame(query),
      async [Symbol.asyncDispose]() {
        await inner[Symbol.asyncDispose]();
      },
    };
    await using native = await openRepository(directory, {
      driver: gitCli(),
    });
    await using fallback = new Repository(connection);
    for (const options of [{}, { exclude: odd }]) {
      const actual = await collectChanges(fallback, "HEAD", options);
      const expected = await collectChanges(native, "HEAD", options);
      expect(actual.map(normalize)).toEqual(expected.map(normalize));
    }
    expect(await collectChanges(fallback, empty)).toEqual([
      { commit: empty, paths: [] },
      { commit: moved, paths: ["a.txt", "moved.txt"] },
      { commit: odd, paths: ["leading\nname.txt"] },
      { commit: root, paths: ["a.txt"] },
    ]);
  }));

test("portable fallback uses existing driver methods lazily and preserves options", async () => {
  const calls: Array<[string, unknown]> = [];
  let disposed = false;
  const connection: GitConnection = {
    resolve: () => {
      throw new Error("Unexpected resolve query");
    },
    refs: () => {
      throw new Error("Unexpected refs query");
    },
    blame: () => {
      throw new Error("Unexpected blame query");
    },
    async *commits(query) {
      calls.push(["commits", query]);
      yield {
        oid: "tip",
        parents: ["parent"],
        author: { name: "Test", email: "test@example.org" },
        authoredAt: new Date(0),
        committedAt: new Date(0),
      };
    },
    tree(query) {
      calls.push(["tree", query]);
      throw new Error("Unexpected tree query");
    },
    async *diff(query) {
      calls.push(["diff", query]);
      yield { status: "renamed" as const, path: "new", previousPath: "old" };
      yield { status: "deleted" as const, path: "gone" };
    },
    async [Symbol.asyncDispose]() {
      disposed = true;
    },
  };
  const controller = new AbortController();
  {
    await using repo = new Repository(connection);
    const iterable = repo.fileChanges("tip", {
      exclude: "base",
      signal: controller.signal,
    });
    expect(calls).toEqual([]);
    const rows: { commit: string; paths: string[] }[] = [];
    for await (const row of iterable) rows.push(row);
    expect(rows).toEqual([{ commit: "tip", paths: ["new", "old", "gone"] }]);
    expect(calls).toEqual([
      [
        "commits",
        {
          from: ["tip"],
          exclude: ["base"],
          firstParent: true,
          signal: controller.signal,
        },
      ],
      [
        "diff",
        {
          from: "parent",
          to: "tip",
          detectRenames: false,
          signal: controller.signal,
        },
      ],
    ]);
  }
  expect(disposed).toBe(true);
});

test("fileChanges supports SHA-256 repositories", async () =>
  repository(async (directory) => {
    init(directory, "sha256");
    await writeFile(join(directory, "a.txt"), "a\n");
    const root = commit(directory, "root", "2024-01-01T00:00:00Z");
    expect(root).toHaveLength(64);
    await writeFile(join(directory, root), "named after root\n");
    await writeFile(join(directory, "odd\nname.txt"), "odd\n");
    const next = commit(directory, "next", "2024-01-02T00:00:00Z");
    await using repo = await openRepository(directory, { driver: gitCli() });
    const all = await collectChanges(repo, next);
    expect(all.map((row) => row.commit)).toEqual([next, root]);
    expect(all.map(normalize)).toEqual(
      (await naiveChanges(repo, next)).map(normalize),
    );
    expect(all[0]!.paths.sort()).toEqual([root, "odd\nname.txt"].sort());
    expect(
      (await collectChanges(repo, next, { exclude: root })).map(normalize),
    ).toEqual([normalize({ commit: next, paths: [root, "odd\nname.txt"] })]);
  }));

test("fileChanges validates revisions safely and honors cancellation", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "a.txt"), "a\n");
    const head = commit(directory, "root", "2024-01-01T00:00:00Z");
    await using repo = await openRepository(directory, { driver: gitCli() });

    const aborted = new AbortController();
    aborted.abort(new Error("stopped"));
    await expect(
      collectChanges(repo, head, { signal: aborted.signal }),
    ).rejects.toThrow("stopped");

    await expect(collectChanges(repo, "missing")).rejects.toBeInstanceOf(
      GitError,
    );
    await expect(
      collectChanges(repo, head, { exclude: "missing" }),
    ).rejects.toBeInstanceOf(GitError);
    await expect(collectChanges(repo, "--all")).rejects.toBeInstanceOf(
      GitError,
    );
    await expect(
      collectChanges(repo, head, { exclude: "--all" }),
    ).rejects.toBeInstanceOf(GitError);

    const controller = new AbortController();
    const iterable = repo.fileChanges(head, { signal: controller.signal });
    const iterator = iterable[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value).toEqual({ commit: head, paths: ["a.txt"] });
    controller.abort(new Error("cancelled"));
    await expect(iterator.next()).rejects.toThrow("cancelled");
  }));
