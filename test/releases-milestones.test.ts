import { expect, test } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { collectReleases } from "../src/analysis/releases";
import {
  mapReleases,
  milestones,
  selectedSnapshotFraction,
} from "../src/web/milestone-calculations";

function git(cwd: string, args: string[], date = "2020-01-01T00:00:00Z") {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

test("collects reachable lightweight and annotated tags with exact UTC dates", async () => {
  const dir = await mkdtemp(
    join(process.env.TMPDIR ?? "/tmp", "aegeus-release-"),
  );
  try {
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.name", "Test"]);
    git(dir, ["config", "user.email", "test@example.org"]);
    await writeFile(join(dir, "file"), "one\n");
    git(dir, ["add", "file"]);
    git(dir, ["commit", "-m", "first"]);
    const first = git(dir, ["rev-parse", "HEAD"]);
    expect(await collectReleases(dir, first)).toEqual([]);
    expect(await collectReleases(dir, "not-a-revision")).toEqual([]);
    git(dir, ["tag", "light"]);
    git(
      dir,
      ["tag", "-a", "annotated", "-m", "release"],
      "2020-02-01T12:30:00+02:00",
    );
    const blob = git(dir, ["rev-parse", "HEAD:file"]);
    git(dir, ["tag", "blob", blob]);
    await writeFile(join(dir, "large-blob"), Buffer.alloc(8 * 1024 * 1024, 65));
    const largeBlob = git(dir, ["hash-object", "-w", "large-blob"]);
    git(dir, ["tag", "large-blob", largeBlob]);
    git(dir, ["checkout", "-b", "other"]);
    await writeFile(join(dir, "file"), "two\n");
    git(dir, ["commit", "-am", "other"], "2020-03-01T00:00:00Z");
    git(dir, ["tag", "unreachable"]);
    await writeFile(
      join(dir, ".git", "refs", "tags", "missing"),
      `${"1".repeat(40)}\n`,
    );
    const realGit = spawnSync("which", ["git"], {
      encoding: "utf8",
    }).stdout.trim();
    const shimDir = join(dir, "shim");
    await mkdir(shimDir);
    await writeFile(
      join(shimDir, "git"),
      `#!/bin/sh\nif [ "$1" = cat-file ] && [ "$2" = --batch ]; then\n  input=$(cat)\n  case "$input" in *${largeBlob}*) exit 91;; esac\n  printf '%s\\n' "$input" | "${realGit}" "$@"\nelse\n  exec "${realGit}" "$@"\nfi\n`,
      { mode: 0o755 },
    );
    const originalPath = process.env.PATH;
    let releases;
    try {
      process.env.PATH = `${shimDir}:${originalPath}`;
      releases = await collectReleases(dir, first);
    } finally {
      process.env.PATH = originalPath;
    }
    expect(releases).toEqual([
      {
        name: "light",
        commit: first,
        commitTimeUtc: "2020-01-01T00:00:00.000Z",
        tagTimeUtc: null,
      },
      {
        name: "annotated",
        commit: first,
        commitTimeUtc: "2020-01-01T00:00:00.000Z",
        tagTimeUtc: "2020-02-01T10:30:00.000Z",
      },
    ]);
    git(dir, ["tag", "-a", "nested", "annotated", "-m", "outer"]);
    await writeFile(
      join(dir, "large-tag"),
      `object ${first}\ntype commit\ntag large-tag\ntagger Test <test@example.org> 1577836800 +0000\n\n${"x".repeat(1024 * 1024)}\n`,
    );
    const largeTag = git(dir, ["hash-object", "-t", "tag", "-w", "large-tag"]);
    git(dir, ["update-ref", "refs/tags/large-tag", largeTag]);
    const nested = await collectReleases(dir, first);
    expect(nested.find((release) => release.name === "nested")?.commit).toBe(
      first,
    );
    expect(nested.some((release) => release.name === "large-tag")).toBe(false);
    git(dir, ["checkout", "main"]);
    git(dir, ["merge", "--no-ff", "other", "-m", "merge"]);
    const merged = await collectReleases(dir, git(dir, ["rev-parse", "HEAD"]));
    expect(merged.map((release) => release.name)).toContain("unreachable");
    const abort = new AbortController();
    abort.abort();
    await expect(collectReleases(dir, first, abort.signal)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("milestones use first observed threshold including regressions and ties", () => {
  expect(milestones([0, 5, 10], [8, 2, 12])).toEqual([
    { threshold: 2, index: 0, time: 0, total: 8 },
    { threshold: 4, index: 0, time: 0, total: 8 },
    { threshold: 6, index: 0, time: 0, total: 8 },
    { threshold: 8, index: 0, time: 0, total: 8 },
    { threshold: 10, index: 2, time: 10, total: 12 },
    { threshold: 12, index: 2, time: 10, total: 12 },
  ]);
  expect(milestones([], [])).toEqual([]);
});

test("release mapping uses exact tag time and chooses the earlier sample on a tie", () => {
  const release = {
    name: "v1",
    commit: "abc",
    commitTimeUtc: "2020-01-01T00:00:00Z",
    tagTimeUtc: "2020-01-02T00:00:00Z",
  };
  const times = [
    Date.parse("2020-01-01T00:00:00Z"),
    Date.parse("2020-01-03T00:00:00Z"),
  ];
  expect(mapReleases([release], times)).toEqual([
    { release, time: Date.parse(release.tagTimeUtc), index: 0 },
  ]);
  expect(mapReleases([], times)).toEqual([]);
  expect(mapReleases([release], [null])).toEqual([]);
});

test("selected cursor follows snapshot time and rejects invalid indexes", () => {
  expect(selectedSnapshotFraction([0, 10, 100], 1)).toBe(0.1);
  expect(selectedSnapshotFraction([0, 10, 100], 2)).toBe(1);
  expect(selectedSnapshotFraction([42], 0)).toBe(0.5);
  expect(selectedSnapshotFraction([0, null, 100], 1)).toBe(0.5);
  expect(selectedSnapshotFraction([0], undefined)).toBeNull();
  expect(selectedSnapshotFraction([0], -1)).toBeNull();
  expect(selectedSnapshotFraction([0], 1)).toBeNull();
  expect(selectedSnapshotFraction([0], 0.5)).toBeNull();
});
