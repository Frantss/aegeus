import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { USAGE } from "../src/cli/args";

const root = join(import.meta.dir, "..");
const cli = join(root, "src", "cli", "main.ts");
const runCli = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
  });

async function withRepository(callback: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "theseus-cli-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
      });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    const commit = (message: string, date: string) => {
      git("add", "-A");
      const result = spawnSync(
        "git",
        ["commit", "-m", message, "--date", date, "--no-gpg-sign"],
        {
          cwd: directory,
          encoding: "utf8",
          env: { ...process.env, GIT_COMMITTER_DATE: date },
        },
      );
      if (result.status !== 0) throw new Error(result.stderr);
    };

    git("init", "-b", "main");
    git("config", "user.name", "Test User");
    git("config", "user.email", "test@example.org");
    await writeFile(join(directory, "hello.txt"), "hello\n");
    commit("initial", "2024-01-01T00:00:00Z");
    await writeFile(join(directory, "world.txt"), "world\n");
    commit("second", "2024-01-02T00:00:00Z");
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("help exits 0 with the shared usage text documenting every flag", () => {
  const flags = [
    "--ref",
    "--interval",
    "--include",
    "--exclude",
    "--ignore-whitespace",
    "--workers",
    "--output",
    "-o",
    "--quiet",
    "-q",
    "--all-files",
    "--help",
    "-h",
    "--version",
    "-v",
  ];
  for (const args of [["--help"], ["-h"], ["analyze", "--help"]]) {
    const result = runCli(args);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`${USAGE}\n`);
    for (const flag of flags) expect(result.stdout).toContain(flag);
  }
});

test("version exits 0 with the package.json version", async () => {
  const packageInfo = (await Bun.file(join(root, "package.json")).json()) as {
    version?: string;
  };
  for (const flag of ["--version", "-v"]) {
    const result = runCli([flag]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`theseus ${packageInfo.version ?? "0.0.0"}\n`);
  }
});

test("usage errors exit 2", () => {
  for (const args of [
    ["--unknown"],
    ["--interval", "soon"],
    ["--workers", "0"],
    ["--output"],
  ]) {
    const result = runCli(args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--help");
  }
});

test("runtime errors exit 1 without partial exports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "theseus-cli-bad-"));
  try {
    const output = join(directory, "out");
    const result = runCli([directory, "--output", output]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Error:");
    expect(existsSync(output)).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("prints summary and quiet suppresses it", async () => {
  await withRepository(async (path) => {
    const result = runCli([path]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Analyzed 2 commits");
    expect(result.stdout).toContain("authors: 1");
    expect(result.stdout).not.toContain("Exported");

    const quiet = runCli([path, "--quiet"]);
    expect(quiet.status).toBe(0);
    expect(quiet.stderr).toBe("");
    expect(quiet.stdout).toBe("");
  });
});

test("exports all six datasets and preserves unrelated files", async () => {
  await withRepository(async (path) => {
    const output = await mkdtemp(join(tmpdir(), "theseus-cli-out-"));
    try {
      await writeFile(join(output, "keep.txt"), "keep\n");
      const result = runCli(["analyze", path, "--output", output, "--quiet"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      expect((await readdir(output)).sort()).toEqual([
        "authors.json",
        "cohorts.json",
        "dirs.json",
        "domains.json",
        "exts.json",
        "keep.txt",
        "survival.json",
      ]);
      for (const key of [
        "authors",
        "cohorts",
        "domains",
        "dirs",
        "exts",
        "survival",
      ]) {
        const content = await readFile(join(output, `${key}.json`), "utf8");
        expect(() => JSON.parse(content)).not.toThrow();
      }
      expect(await readFile(join(output, "keep.txt"), "utf8")).toBe("keep\n");
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  });
});
