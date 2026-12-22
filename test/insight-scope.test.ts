import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GitError } from "../src/git";
import { changedPaths, targetPaths } from "../src/insights/scope";

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC" },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function write(root: string, path: string, value: string): void {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, value);
}

function remove(root: string, path: string): void {
  unlinkSync(join(root, path));
}

function move(root: string, from: string, to: string): void {
  const absolute = join(root, to);
  mkdirSync(dirname(absolute), { recursive: true });
  renameSync(join(root, from), absolute);
}

function withRepository(
  callback: (root: string) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "aegeus-scope-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.org");
  git(root, "config", "core.autocrlf", "false");
  return Promise.resolve(callback(root)).finally(() => {
    rmSync(root, { recursive: true, force: true });
  });
}

function commit(root: string, message: string): string {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message, "--no-gpg-sign");
  return git(root, "rev-parse", "HEAD");
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

test("collects staged and worktree changes without writing the index", async () => {
  await withRepository(async (root) => {
    write(root, ".gitignore", "*.ignored\n");
    write(root, "a.txt", "one\n");
    write(root, "old.txt", "rename me\nline\n");
    write(root, "del.txt", "delete\n");
    write(root, "u.txt", "unstaged\n");
    write(root, "undel.txt", "unstaged delete\n");
    commit(root, "base");

    write(root, "a.txt", "two\n");
    git(root, "add", "a.txt");
    move(root, "old.txt", "renamed/new name.txt");
    git(root, "add", "-A");
    remove(root, "del.txt");
    git(root, "add", "-A");
    write(root, "dir/tab\tname.txt", "tab\n");
    write(root, "dir/new\nline.txt", "newline\n");
    git(root, "add", "dir");

    write(root, "u.txt", "changed in worktree\n");
    remove(root, "undel.txt");
    write(root, "untracked.txt", "untracked\n");
    write(root, "ignored.ignored", "ignored\n");
    utimesSync(
      join(root, "a.txt"),
      new Date("2030-01-01T00:00:00Z"),
      new Date("2030-01-01T00:00:00Z"),
    );

    const indexPath = join(root, ".git", "index");
    const before = readFileSync(indexPath);
    const beforeMtime = statSync(indexPath).mtimeMs;

    expect(await changedPaths(root, { kind: "staged" })).toEqual(
      sorted([
        "a.txt",
        "old.txt",
        "renamed/new name.txt",
        "del.txt",
        "dir/tab\tname.txt",
        "dir/new\nline.txt",
      ]),
    );

    expect(await changedPaths(root, { kind: "worktree" })).toEqual(
      sorted([
        "a.txt",
        "old.txt",
        "renamed/new name.txt",
        "del.txt",
        "dir/tab\tname.txt",
        "dir/new\nline.txt",
        "u.txt",
        "undel.txt",
        "untracked.txt",
      ]),
    );

    expect(readFileSync(indexPath)).toEqual(before);
    expect(statSync(indexPath).mtimeMs).toBe(beforeMtime);
    expect(existsSync(join(root, ".git", "index.lock"))).toBe(false);

    expect(await targetPaths(root, { kind: "staged" })).toEqual(
      sorted([
        ".gitignore",
        "a.txt",
        "u.txt",
        "undel.txt",
        "renamed/new name.txt",
        "dir/tab\tname.txt",
        "dir/new\nline.txt",
      ]),
    );

    expect(await targetPaths(root, { kind: "worktree" })).toEqual(
      sorted([
        ".gitignore",
        "a.txt",
        "u.txt",
        "untracked.txt",
        "renamed/new name.txt",
        "dir/tab\tname.txt",
        "dir/new\nline.txt",
      ]),
    );
  });
});

test("collects ref changes from the merge base to the target", async () => {
  await withRepository(async (root) => {
    write(root, "keep.txt", "keep\n");
    write(root, "a.txt", "one\n");
    write(root, "old.txt", "rename me\nline\n");
    write(root, "del.txt", "delete\n");
    const mergeBase = commit(root, "root");

    git(root, "checkout", "-q", "-b", "target");
    write(root, "a.txt", "target\n");
    move(root, "old.txt", "new.txt");
    remove(root, "del.txt");
    write(root, "dir/ref\tname.txt", "tab\n");
    write(root, "dir/ref\nline.txt", "newline\n");
    const target = commit(root, "target");

    git(root, "checkout", "-q", "main");
    write(root, "base-only.txt", "base\n");
    const base = commit(root, "base");

    const targetChanges = sorted([
      "a.txt",
      "old.txt",
      "new.txt",
      "del.txt",
      "dir/ref\tname.txt",
      "dir/ref\nline.txt",
    ]);

    expect(await changedPaths(root, { kind: "ref", base, target })).toEqual(
      targetChanges,
    );
    expect(
      await changedPaths(root, { kind: "ref", base: target, target: base }),
    ).toEqual(["base-only.txt"]);
    expect(
      await changedPaths(root, { kind: "ref", base: mergeBase, target }),
    ).toEqual(targetChanges);
    expect(
      await changedPaths(root, { kind: "ref", base: target, target }),
    ).toEqual([]);

    expect(await targetPaths(root, { kind: "ref", base, target })).toEqual(
      sorted([
        "keep.txt",
        "a.txt",
        "new.txt",
        "dir/ref\tname.txt",
        "dir/ref\nline.txt",
      ]),
    );

    await expect(
      changedPaths(root, { kind: "ref", base: "--output=/tmp/pwn", target }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      changedPaths(root, { kind: "ref", base, target: "-p" }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      changedPaths(root, { kind: "ref", base: "", target }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      changedPaths(root, { kind: "ref", base: "missing", target }),
    ).rejects.toBeInstanceOf(GitError);

    const unrelated = "orphan";
    git(root, "checkout", "-q", "--orphan", unrelated);
    git(root, "rm", "-rfq", "--ignore-unmatch", ".");
    write(root, "orphan.txt", "orphan\n");
    git(root, "add", "orphan.txt");
    git(root, "commit", "-q", "-m", "orphan", "--no-gpg-sign");
    const orphan = git(root, "rev-parse", "HEAD");
    await expect(
      changedPaths(root, { kind: "ref", base, target: orphan }),
    ).rejects.toBeInstanceOf(GitError);
  });
});

test("includes unmerged paths in staged and worktree scopes", async () => {
  await withRepository(async (root) => {
    write(root, "conflict.txt", "base\n");
    write(root, "md.txt", "base\n");
    commit(root, "base");

    git(root, "checkout", "-q", "-b", "feature");
    write(root, "conflict.txt", "feature\n");
    remove(root, "md.txt");
    commit(root, "feature");

    git(root, "checkout", "-q", "main");
    write(root, "conflict.txt", "main\n");
    write(root, "md.txt", "main modified\n");
    commit(root, "main");

    const merge = spawnSync("git", ["merge", "feature"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(merge.status).not.toBe(0);

    expect(await changedPaths(root, { kind: "staged" })).toEqual([
      "conflict.txt",
      "md.txt",
    ]);
    expect(await changedPaths(root, { kind: "worktree" })).toEqual([
      "conflict.txt",
      "md.txt",
    ]);
  });
});

test("supports empty and unborn repositories", async () => {
  await withRepository(async (root) => {
    expect(await changedPaths(root, { kind: "staged" })).toEqual([]);
    expect(await changedPaths(root, { kind: "worktree" })).toEqual([]);
    expect(await targetPaths(root, { kind: "staged" })).toEqual([]);
    expect(await targetPaths(root, { kind: "worktree" })).toEqual([]);

    write(root, ".gitignore", "*.ignored\n");
    write(root, "a.txt", "staged\n");
    write(root, "b.txt", "untracked\n");
    write(root, "ignored.ignored", "ignored\n");
    git(root, "add", ".gitignore", "a.txt");

    expect(await changedPaths(root, { kind: "staged" })).toEqual(
      sorted([".gitignore", "a.txt"]),
    );
    expect(await changedPaths(root, { kind: "worktree" })).toEqual(
      sorted([".gitignore", "a.txt", "b.txt"]),
    );
    expect(await targetPaths(root, { kind: "staged" })).toEqual(
      sorted([".gitignore", "a.txt"]),
    );
    expect(await targetPaths(root, { kind: "worktree" })).toEqual(
      sorted([".gitignore", "a.txt", "b.txt"]),
    );
  });
});

test("rejects non-repositories and aborted signals", async () => {
  const directory = mkdtempSync(join(tmpdir(), "aegeus-scope-missing-"));
  try {
    await expect(
      changedPaths(directory, { kind: "staged" }),
    ).rejects.toBeInstanceOf(GitError);

    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      changedPaths(directory, { kind: "worktree" }, controller.signal),
    ).rejects.toThrow("stopped");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
