import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { openRepository, gitCli, GitError } from "../src/git";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const repository = async (callback: (path: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "git-of-theseus-"));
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

test("real Git commit queries follow merge and first-parent history", async () =>
  repository(async (directory) => {
    init(directory);
    await writeFile(join(directory, "base"), "base\n");
    const base = commit(directory, "base", "2024-01-01T00:00:00Z");
    run(directory, "checkout", "-b", "feature");
    await writeFile(join(directory, "feature"), "feature\n");
    const feature = commit(directory, "feature", "2024-01-02T00:00:00Z");
    run(directory, "checkout", "main");
    await writeFile(join(directory, "main"), "main\n");
    const main = commit(directory, "main", "2024-01-03T00:00:00Z");
    const merge = commitMerge(directory, "2024-01-04T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    expect(await repo.resolve()).toBe(merge);
    const history = await repo.commits().from("HEAD").all();
    expect(history.map((row) => row.oid)).toContain(feature);
    expect(history[0]?.oid).toBe(merge);
    const topological = await repo.commits().from("HEAD").topological().all();
    expect(topological[0]?.oid).toBe(merge);
    expect(topological.slice(1).map((row) => row.oid)).toContain(feature);
    const since = await repo
      .commits()
      .from("HEAD")
      .since("2024-01-02T12:00:00Z")
      .all();
    expect(since.map((row) => row.oid)).toContain(main);
    expect(since.map((row) => row.oid)).not.toContain(feature);
    const until = await repo
      .commits()
      .from("HEAD")
      .until("2024-01-02T00:00:00Z")
      .all();
    expect(until.map((row) => row.oid)).toContain(feature);
    expect(until.map((row) => row.oid)).not.toContain(main);
    expect(
      (await repo.commits().from("HEAD").firstParent().all()).map(
        (row) => row.oid,
      ),
    ).not.toContain(feature);
    expect(
      (await repo.commits().from("HEAD").exclude(feature).all()).map(
        (row) => row.oid,
      ),
    ).not.toContain(feature);
    expect(
      (await repo.commits().from("HEAD").merges().all()).map((row) => row.oid),
    ).toContain(merge);
    expect(
      (await repo.commits().from("HEAD").noMerges().all()).map(
        (row) => row.oid,
      ),
    ).not.toContain(merge);
    expect(
      (await repo.commits().paths("main").all()).map((row) => row.oid),
    ).toContain(main);
    expect(await repo.commits().limit(2).all()).toHaveLength(2);
    expect((await repo.refs().all()).map((ref) => ref.name)).toContain(
      "refs/heads/main",
    );
    expect(base).not.toBe(feature);
  }));

test("trees, rename diffs, unusual paths, and blame match Git", async () =>
  repository(async (directory) => {
    init(directory);
    const unusual = "dir/space name\t[ok].txt";
    await mkdir(join(directory, "dir"), { recursive: true });
    await writeFile(join(directory, unusual), "first line\nsecond line\n");
    await writeFile(join(directory, "stable.txt"), "first line\nsecond line\n");
    const before = commit(directory, "add file", "2024-01-01T00:00:00Z");
    await mkdir(join(directory, "renamed"), { recursive: true });
    await rename(
      join(directory, unusual),
      join(directory, "renamed", "new name.txt"),
    );
    const renamed = commit(directory, "rename file", "2024-01-02T00:00:00Z");
    await writeFile(
      join(directory, "stable.txt"),
      "first   line\nsecond line\n",
    );
    const whitespaceEdit = commit(
      directory,
      "change whitespace",
      "2024-01-03T00:00:00Z",
    );

    await using repo = await openRepository(directory, { driver: gitCli() });
    const paths = (await repo.tree(renamed).recursive().all()).map(
      (entry) => entry.path,
    );
    expect(paths).toContain("renamed/new name.txt");
    expect(
      (await repo.tree(renamed).recursive().paths("renamed").all()).map(
        (entry) => entry.path,
      ),
    ).toContain("renamed/new name.txt");
    expect(await repo.resolve(`${before}:${unusual}`)).toBe(
      run(directory, "rev-parse", `${before}:${unusual}`),
    );
    expect(
      (await repo.tree(`${renamed}:renamed`).all()).map((entry) => entry.path),
    ).toEqual(["new name.txt"]);
    const changes = await repo.diff(before, renamed).detectRenames().all();
    expect(changes).toContainEqual({
      status: "renamed",
      path: "renamed/new name.txt",
      previousPath: unusual,
    });
    expect(
      await repo.diff(renamed, whitespaceEdit).paths("stable.txt").all(),
    ).toContainEqual({
      status: "modified",
      path: "stable.txt",
    });
    const blame = await repo.blame(whitespaceEdit, "stable.txt").all();
    expect(blame.map((group) => group.commit)).toContain(whitespaceEdit);
    expect(
      (await repo.blame(whitespaceEdit, "stable.txt").lines(2, 2).all()).reduce(
        (count, group) => count + group.lineCount,
        0,
      ),
    ).toBe(1);
    expect(
      (await repo.blame(whitespaceEdit, "stable.txt").all())[0]?.commit,
    ).toBe(whitespaceEdit);
    expect(
      (
        await repo.blame(whitespaceEdit, "stable.txt").ignoreWhitespace().all()
      )[0]?.commit,
    ).toBe(before);
  }));

test("nested, bare, worktree, empty, and invalid repository behavior", async () =>
  repository(async (parent) => {
    const directory = join(parent, "nested", "repo");
    await mkdir(directory, { recursive: true });
    init(directory);
    await writeFile(join(directory, "file"), "content\n");
    const head = commit(directory, "initial", "2024-01-01T00:00:00Z");

    const childPath = join(directory, "child");
    await mkdir(childPath);
    await using nested = await openRepository(childPath, { driver: gitCli() });
    expect(await nested.resolve()).toBe(head);

    const barePath = join(parent, "bare.git");
    run(parent, "clone", "--bare", directory, barePath);
    await using bare = await openRepository(barePath, { driver: gitCli() });
    expect(await bare.resolve()).toBe(head);

    const worktreePath = join(parent, "worktree");
    run(directory, "worktree", "add", "-b", "worktree-branch", worktreePath);
    await using worktree = await openRepository(worktreePath, {
      driver: gitCli(),
    });
    expect(await worktree.resolve()).toBe(head);

    const emptyPath = join(parent, "empty");
    await mkdir(emptyPath);
    run(emptyPath, "init", "-b", "main");
    await using empty = await openRepository(emptyPath, { driver: gitCli() });
    expect(await empty.commits().all()).toEqual([]);
    await expect(
      openRepository(join(parent, "missing"), { driver: gitCli() }),
    ).rejects.toThrow();
  }));

test("revisions resolve through tags, paths, and message searches", async () =>
  repository(async (directory) => {
    init(directory);
    await mkdir(join(directory, "src"), { recursive: true });
    await writeFile(join(directory, "src", "main.ts"), "export {};\n");
    const first = commit(directory, "initial commit", "2024-01-01T00:00:00Z");
    run(directory, "tag", "-a", "v1", "-m", "version one");
    await writeFile(join(directory, "src", "main.ts"), "export const x = 1;\n");
    const second = commit(directory, "second commit", "2024-01-02T00:00:00Z");

    await using repo = await openRepository(directory, { driver: gitCli() });
    expect(await repo.resolve("v1")).toBe(run(directory, "rev-parse", "v1"));
    expect(await repo.resolve("v1^{commit}")).toBe(first);
    expect(await repo.resolve(`${second}:src/main.ts`)).toBe(
      run(directory, "rev-parse", `${second}:src/main.ts`),
    );
    expect(
      (await repo.commits().from("v1").all()).map((row) => row.oid),
    ).toEqual([first]);
    expect((await repo.commits().from(":/second").all())[0]?.oid).toBe(second);
    expect(
      (await repo.tree(`${second}:src`).all()).map((entry) => entry.path),
    ).toEqual(["main.ts"]);
    await expect(repo.commits().from("missing").all()).rejects.toBeInstanceOf(
      GitError,
    );
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      repo.commits().signal(controller.signal).all(),
    ).rejects.toThrow("stopped");
  }));
