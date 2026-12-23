import { afterAll, expect, test } from "vite-plus/test";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = join(import.meta.dirname, "..");
const cli = join(root, "src", "cli", "main.ts");
const defaultCacheHome = mkdtempSync(join(tmpdir(), "aegeus-insights-cache-"));
afterAll(() => rm(defaultCacheHome, { recursive: true, force: true }));

const runCli = (args: string[], environment: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      XDG_CACHE_HOME: defaultCacheHome,
      ...environment,
    },
  });

type Files = Record<string, string | null>;

interface RepoFixture {
  readonly path: string;
  readonly git: (...args: string[]) => string;
  readonly commit: (
    files: Files,
    message: string,
    date: string,
  ) => Promise<string>;
}

async function writeFiles(directory: string, files: Files): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(directory, relative);
    if (content === null) {
      await rm(absolute, { force: true });
      continue;
    }
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

async function withRepository(
  callback: (fixture: RepoFixture) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-insights-"));
  try {
    const git = (...args: string[]): string => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC" },
      });
      if (result.status !== 0)
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git("init", "-b", "main");
    git("config", "user.name", "Test User");
    git("config", "user.email", "test@example.org");
    git("config", "core.autocrlf", "false");

    const commit = async (
      files: Files,
      message: string,
      date: string,
    ): Promise<string> => {
      await writeFiles(directory, files);
      const add = spawnSync("git", ["add", "-A"], {
        cwd: directory,
        encoding: "utf8",
      });
      if (add.status !== 0) throw new Error(add.stderr);
      const result = spawnSync(
        "git",
        ["commit", "-m", message, "--date", date, "--no-gpg-sign"],
        {
          cwd: directory,
          encoding: "utf8",
          env: {
            ...process.env,
            TZ: "UTC",
            GIT_AUTHOR_NAME: "Test User",
            GIT_AUTHOR_EMAIL: "test@example.org",
            GIT_COMMITTER_NAME: "Test User",
            GIT_COMMITTER_EMAIL: "test@example.org",
            GIT_AUTHOR_DATE: date,
            GIT_COMMITTER_DATE: date,
          },
        },
      );
      if (result.status !== 0)
        throw new Error(`git commit failed: ${result.stderr}`);
      return git("rev-parse", "HEAD");
    };

    await callback({ path: directory, git, commit });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("inspect hotspots and coupling print deterministic text and JSON", async () => {
  await withRepository(async ({ path, commit }) => {
    await commit(
      { "a.ts": "1\n", "b.ts": "1\n" },
      "one",
      "2024-01-01T00:00:00Z",
    );
    await commit(
      { "a.ts": "2\n", "c.ts": "1\n" },
      "two",
      "2024-01-02T00:00:00Z",
    );
    await commit(
      { "b.ts": "2\n", "c.ts": "2\n", "d.ts": "1\n" },
      "three",
      "2024-01-03T00:00:00Z",
    );
    await commit({ "b.ts": "3\n" }, "four", "2024-01-04T00:00:00Z");
    await commit(
      { "a.ts": "3\n", "b.ts": "4\n" },
      "five",
      "2024-01-05T00:00:00Z",
    );

    const hotspots = runCli(["inspect", "hotspots", path, "--json"]);
    expect(hotspots.status).toBe(0);
    expect(hotspots.stderr).toBe("");
    expect(JSON.parse(hotspots.stdout)).toEqual([
      { path: "b.ts", count: 4 },
      { path: "a.ts", count: 3 },
      { path: "c.ts", count: 2 },
      { path: "d.ts", count: 1 },
    ]);

    const humanHotspots = runCli(["inspect", "hotspots", path]);
    expect(humanHotspots.status).toBe(0);
    expect(humanHotspots.stderr).toBe("");
    expect(humanHotspots.stdout).toBe("4\tb.ts\n3\ta.ts\n2\tc.ts\n1\td.ts\n");

    const limitedHotspots = runCli([
      "inspect",
      "hotspots",
      path,
      "--limit",
      "2",
      "--json",
    ]);
    expect(limitedHotspots.status).toBe(0);
    expect(JSON.parse(limitedHotspots.stdout)).toEqual([
      { path: "b.ts", count: 4 },
      { path: "a.ts", count: 3 },
    ]);

    const coupling = runCli(["inspect", "coupling", "a.ts", path, "--json"]);
    expect(coupling.status).toBe(0);
    expect(coupling.stderr).toBe("");
    expect(JSON.parse(coupling.stdout)).toEqual([
      { path: "b.ts", count: 2 },
      { path: "c.ts", count: 1 },
    ]);

    const humanCoupling = runCli(["inspect", "coupling", "a.ts", path]);
    expect(humanCoupling.status).toBe(0);
    expect(humanCoupling.stdout).toBe("2\tb.ts\n1\tc.ts\n");

    const limitedCoupling = runCli([
      "inspect",
      "coupling",
      "a.ts",
      path,
      "--limit",
      "1",
      "--json",
    ]);
    expect(limitedCoupling.status).toBe(0);
    expect(JSON.parse(limitedCoupling.stdout)).toEqual([
      { path: "b.ts", count: 2 },
    ]);

    const unknownCoupling = runCli([
      "inspect",
      "coupling",
      "missing.ts",
      path,
      "--json",
    ]);
    expect(unknownCoupling.status).toBe(0);
    expect(JSON.parse(unknownCoupling.stdout)).toEqual([]);
  });
}, 30000);

test("inspect honors --ref and reads only the first-parent chain", async () => {
  await withRepository(async ({ path, git, commit }) => {
    const first = await commit(
      { "a.ts": "1\n", "b.ts": "1\n" },
      "one",
      "2024-01-01T00:00:00Z",
    );
    await commit(
      { "a.ts": "2\n", "c.ts": "1\n" },
      "two",
      "2024-01-02T00:00:00Z",
    );
    git("branch", "old", first);
    await commit({ "b.ts": "2\n" }, "three", "2024-01-03T00:00:00Z");

    const head = runCli(["inspect", "hotspots", path, "--json"]);
    expect(head.status).toBe(0);
    expect(JSON.parse(head.stdout)).toEqual([
      { path: "a.ts", count: 2 },
      { path: "b.ts", count: 2 },
      { path: "c.ts", count: 1 },
    ]);

    const older = runCli([
      "inspect",
      "hotspots",
      path,
      "--ref",
      "old",
      "--json",
    ]);
    expect(older.status).toBe(0);
    expect(JSON.parse(older.stdout)).toEqual([
      { path: "a.ts", count: 1 },
      { path: "b.ts", count: 1 },
    ]);
    const olderCoupling = runCli([
      "inspect",
      "coupling",
      "a.ts",
      path,
      "--ref",
      "old",
      "--json",
    ]);
    expect(olderCoupling.status).toBe(0);
    expect(JSON.parse(olderCoupling.stdout)).toEqual([
      { path: "b.ts", count: 1 },
    ]);
  });
}, 30000);

test("inspect counts merge changes on the first-parent chain without renames", async () => {
  await withRepository(async ({ path, git, commit }) => {
    await commit(
      { "a.ts": "a\n", "b.ts": "b\n" },
      "base",
      "2024-01-01T00:00:00Z",
    );
    git("checkout", "-b", "feature");
    await commit({ "f.ts": "f\n" }, "feature", "2024-01-02T00:00:00Z");
    git("checkout", "main");
    await commit(
      { "a.ts": null, "renamed.ts": "a\n", "b.ts": "b2\n" },
      "rename",
      "2024-01-03T00:00:00Z",
    );
    const merge = spawnSync(
      "git",
      ["merge", "--no-ff", "feature", "-m", "merge", "--no-gpg-sign"],
      {
        cwd: path,
        encoding: "utf8",
        env: {
          ...process.env,
          TZ: "UTC",
          GIT_AUTHOR_DATE: "2024-01-04T00:00:00Z",
          GIT_COMMITTER_DATE: "2024-01-04T00:00:00Z",
        },
      },
    );
    expect(merge.status).toBe(0);

    const hotspots = runCli(["inspect", "hotspots", path, "--json"]);
    expect(hotspots.status).toBe(0);
    expect(JSON.parse(hotspots.stdout)).toEqual([
      { path: "a.ts", count: 2 },
      { path: "b.ts", count: 2 },
      { path: "f.ts", count: 1 },
      { path: "renamed.ts", count: 1 },
    ]);

    const coupling = runCli(["inspect", "coupling", "a.ts", path, "--json"]);
    expect(coupling.status).toBe(0);
    expect(JSON.parse(coupling.stdout)).toEqual([
      { path: "b.ts", count: 2 },
      { path: "renamed.ts", count: 1 },
    ]);
  });
}, 30000);

test("analysis, reports and inspect handle an empty repository", async () => {
  await withRepository(async ({ path }) => {
    const analyzed = runCli([path]);
    expect(analyzed.status).toBe(0);
    expect(analyzed.stderr).toBe("");
    expect(analyzed.stdout).toContain("Analyzed 0 commits (0 snapshots)");
    expect(analyzed.stdout).toContain("authors: 0");

    const quiet = runCli([path, "--quiet"]);
    expect(quiet.status).toBe(0);
    expect(quiet.stdout).toBe("");

    const hotspots = runCli(["inspect", "hotspots", path, "--json"]);
    expect(hotspots.status).toBe(0);
    expect(hotspots.stdout).toBe("[]\n");
    const human = runCli(["inspect", "hotspots", path]);
    expect(human.status).toBe(0);
    expect(human.stdout).toBe("");
    const coupling = runCli(["inspect", "coupling", "a.ts", path, "--json"]);
    expect(coupling.status).toBe(0);
    expect(coupling.stdout).toBe("[]\n");

    const output = await mkdtemp(join(tmpdir(), "aegeus-empty-report-"));
    try {
      const report = runCli([
        "report",
        path,
        "--output",
        join(output, "report.html"),
        "--quiet",
      ]);
      expect(report.status).toBe(0);
      expect(report.stderr).toBe("");
      expect(existsSync(join(output, "report.html"))).toBe(true);
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  });
}, 30000);

test("inspect uses persistent cache, explicit databases and --no-cache", async () => {
  await withRepository(async ({ path, commit }) => {
    await commit({ "a.ts": "1\n" }, "one", "2024-01-01T00:00:00Z");
    const container = await mkdtemp(join(tmpdir(), "aegeus-insights-db-"));
    const cacheHome = join(container, "cache");
    try {
      const memory = runCli(
        ["inspect", "hotspots", path, "--json", "--no-cache"],
        { XDG_CACHE_HOME: cacheHome },
      );
      expect(memory.status).toBe(0);
      expect(JSON.parse(memory.stdout)).toEqual([{ path: "a.ts", count: 1 }]);
      expect(existsSync(join(cacheHome, "aegeus"))).toBe(false);

      const explicit = join(container, "explicit.sqlite");
      const explicitRun = runCli(
        ["inspect", "hotspots", path, "--json", "--database", explicit],
        { XDG_CACHE_HOME: cacheHome },
      );
      expect(explicitRun.status).toBe(0);
      expect(existsSync(explicit)).toBe(true);
      expect(existsSync(join(cacheHome, "aegeus"))).toBe(false);

      const first = runCli(["inspect", "hotspots", path, "--json"], {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(first.status).toBe(0);
      expect(JSON.parse(first.stdout)).toEqual([{ path: "a.ts", count: 1 }]);
      const cacheDirectory = join(cacheHome, "aegeus");
      const cacheFiles = await readdir(cacheDirectory);
      expect(cacheFiles).toHaveLength(1);
      expect(cacheFiles[0].endsWith(".sqlite")).toBe(true);

      const second = runCli(["inspect", "hotspots", path, "--json"], {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(second.status).toBe(0);
      expect(JSON.parse(second.stdout)).toEqual([{ path: "a.ts", count: 1 }]);
      expect(await readdir(cacheDirectory)).toEqual(cacheFiles);
    } finally {
      await rm(container, { recursive: true, force: true });
    }
  });
}, 30000);
