import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cacheDirectory } from "../src/cli/database";

const root = join(import.meta.dir, "..");
const cli = join(root, "src", "cli", "main.ts");
const defaultCacheHome = mkdtempSync(join(tmpdir(), "aegeus-cli-cache-"));
afterAll(() => rm(defaultCacheHome, { recursive: true, force: true }));
const runCli = (
  args: string[],
  cwd = root,
  environment: Record<string, string> = {},
) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, XDG_CACHE_HOME: defaultCacheHome, ...environment },
  });

const pngDimensions = (bytes: Buffer) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

async function withRepository(callback: (path: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-"));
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

test("generated help lists the commands and scopes options to the selected command", () => {
  for (const [path, visible, hidden] of [
    [
      [],
      [
        "analyze",
        "serve",
        "report",
        "inspect",
        "--ref",
        "--database",
        "--no-cache",
        "--quiet",
        "-q",
        "--help",
        "-h",
        "--version",
        "-v",
      ],
      ["--chart", "--[no-]watch"],
    ],
    [
      ["analyze"],
      [
        "--interval",
        "--include",
        "--exclude",
        "--ignore-whitespace",
        "--workers",
        "--all-files",
        "--output",
        "-o",
      ],
      ["--port", "--format"],
    ],
    [
      ["serve"],
      ["--port", "--[no-]open", "--[no-]watch"],
      ["--output", "--chart"],
    ],
    [
      ["report"],
      ["--output", "--format", "--chart"],
      ["--port", "--[no-]watch"],
    ],
    [
      ["inspect", "hotspots"],
      ["--limit", "--json"],
      ["--include", "--output"],
    ],
  ] as const) {
    const result = runCli([...path, "--help"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage");
    for (const word of visible) expect(result.stdout).toContain(word);
    for (const word of hidden) expect(result.stdout).not.toContain(word);
  }
  expect(runCli(["-h"]).stdout).toBe(runCli(["--help"]).stdout);
});

test("version exits 0 with the package.json version", async () => {
  const packageInfo = (await Bun.file(join(root, "package.json")).json()) as {
    version?: string;
  };
  for (const flag of ["--version", "-v"]) {
    const result = runCli([flag]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`aegeus ${packageInfo.version ?? "0.0.0"}\n`);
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
    expect(result.stderr.trim()).not.toBe("");
  }
});

test("runtime errors exit 1 without partial exports", async () => {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-bad-"));
  try {
    const output = join(directory, "out");
    const result = runCli([directory, "--output", output]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).not.toBe("");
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
    const output = await mkdtemp(join(tmpdir(), "aegeus-cli-out-"));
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

test("rejects options and values that do not fit the command", () => {
  for (const args of [
    ["serve", "--output", "out"],
    ["report", "--port", "80"],
    ["analyze", "--chart", "cohorts"],
    ["serve", "--port", "0"],
    ["report", "--format", "yaml"],
    ["report", "--chart", "nope"],
    ["report", "--chart", "cohorts"],
    ["report", "--output", "out.png", "--format", "html"],
  ]) {
    const result = runCli(args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).not.toBe("");
  }
});

test("report fails before writing when the path is not a repository", async () => {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-report-bad-"));
  try {
    const output = join(directory, "report.html");
    const result = runCli(["report", directory, "--output", output]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("not a git repository");
    expect(existsSync(output)).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("writes an HTML report to the output file", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-html-"));
    try {
      const output = join(directory, "report.html");
      const result = runCli(["report", path, "--output", output, "--quiet"]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe("");
      const html = await readFile(output, "utf8");
      expect(html).toContain("<!doctype html>");
      expect(html).toContain('id="aegeus-data"');
      const payload = JSON.parse(
        /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/.exec(
          html,
        )![1]!,
      ) as { signals?: { anchor: { oid: string } } };
      const oid = spawnSync("git", ["rev-parse", "HEAD"], {
        cwd: path,
        encoding: "utf8",
      }).stdout.trim();
      expect(payload.signals?.anchor.oid).toBe(oid);
      const uncached = runCli([
        "report",
        path,
        "--output",
        output,
        "--quiet",
        "--no-cache",
      ]);
      expect(uncached.status).toBe(0);
      const uncachedHtml = await readFile(output, "utf8");
      const uncachedPayload = JSON.parse(
        /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/.exec(
          uncachedHtml,
        )![1]!,
      ) as { signals?: { anchor: { oid: string } } };
      expect(uncachedPayload.signals?.anchor.oid).toBe(oid);
      expect(await readdir(directory)).toEqual(["report.html"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("writes the default HTML report into the working directory", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-default-"));
    try {
      const result = runCli(["report", path], directory);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Wrote report to aegeus.html");
      expect(await readdir(directory)).toEqual(["aegeus.html"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("writes one PNG chart inferred from a .png output", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-png-"));
    try {
      const output = join(directory, "cohorts.png");
      const result = runCli(["report", path, "--output", output, "--quiet"]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      const png = await readFile(output);
      expect([...png.subarray(0, 8)]).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
      expect(pngDimensions(png)).toEqual({ width: 1440, height: 840 });
      expect(await readdir(directory)).toEqual(["cohorts.png"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("writes a selected PNG chart into a directory", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-png-one-"));
    try {
      await writeFile(join(directory, "keep.txt"), "keep\n");
      const output = join(directory, "charts");
      const result = runCli([
        "report",
        path,
        "--format",
        "png",
        "--chart",
        "exts",
        "--output",
        output,
        "--quiet",
      ]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(await readdir(output)).toEqual(["exts.png"]);
      const png = await readFile(join(output, "exts.png"));
      expect(pngDimensions(png)).toEqual({ width: 1440, height: 840 });
      expect(await readFile(join(directory, "keep.txt"), "utf8")).toBe(
        "keep\n",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("resolves user cache directories by platform and environment", () => {
  expect(cacheDirectory({ XDG_CACHE_HOME: "/cache" }, "darwin")).toBe(
    "/cache/aegeus",
  );
  expect(cacheDirectory({ HOME: "/home/user" }, "darwin")).toBe(
    "/home/user/Library/Caches/aegeus",
  );
  expect(cacheDirectory({ HOME: "/home/user" }, "linux")).toBe(
    "/home/user/.cache/aegeus",
  );
  expect(
    cacheDirectory({ HOME: "/home/user", XDG_CACHE_HOME: "relative" }, "linux"),
  ).toBe("/home/user/.cache/aegeus");
  expect(
    cacheDirectory({ LOCALAPPDATA: "C:/Local" }, "win32").replaceAll("\\", "/"),
  ).toMatch(/aegeus/);
});

test("uses one persistent user cache per canonical repository outside the checkout", async () => {
  await withRepository(async (path) => {
    const container = await mkdtemp(join(tmpdir(), "aegeus-cli-cache-test-"));
    const cacheHome = join(container, "cache");
    const alias = join(container, "repo-link");
    try {
      await symlink(path, alias);
      const before = (await readdir(path)).sort();
      const first = runCli([path, "--quiet"], root, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(first.status).toBe(0);
      expect(first.stderr).toBe("");
      expect((await readdir(path)).sort()).toEqual(before);

      const cacheFiles = await readdir(join(cacheHome, "aegeus"));
      expect(cacheFiles).toHaveLength(1);
      expect(cacheFiles[0]).toEndWith(".sqlite");

      const second = runCli([alias, "--quiet"], root, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(second.status).toBe(0);
      expect(second.stderr).toBe("");
      expect(await readdir(join(cacheHome, "aegeus"))).toEqual(cacheFiles);
    } finally {
      await rm(container, { recursive: true, force: true });
    }
  });
}, 30000);

test("runs analyze, inspect and report from an alternate working directory", async () => {
  await withRepository(async (path) => {
    const container = await mkdtemp(join(tmpdir(), "aegeus-cli-alt-cwd-"));
    const cwd = join(container, "work");
    const cacheHome = join(container, "cache");
    try {
      await mkdir(cwd);
      const analyze = runCli([path, "--quiet"], cwd, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(analyze.status).toBe(0);
      expect(analyze.stderr).toBe("");

      const hotspots = runCli(["inspect", "hotspots", path, "--json"], cwd, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(hotspots.status).toBe(0);
      expect(
        (JSON.parse(hotspots.stdout) as { path: string }[])
          .map((entry) => entry.path)
          .sort(),
      ).toEqual(["hello.txt", "world.txt"]);
      expect(await readdir(cwd)).toEqual([]);

      const report = runCli(["report", path, "--quiet"], cwd, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(report.status).toBe(0);
      expect(await readdir(cwd)).toEqual(["aegeus.html"]);
    } finally {
      await rm(container, { recursive: true, force: true });
    }
  });
}, 30000);

test("uses an in-memory database with --no-cache", async () => {
  await withRepository(async (path) => {
    const container = await mkdtemp(join(tmpdir(), "aegeus-cli-memory-"));
    const cacheHome = join(container, "cache");
    try {
      const before = (await readdir(path)).sort();
      const result = runCli([path, "--no-cache", "--quiet"], root, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(existsSync(join(cacheHome, "aegeus"))).toBe(false);
      expect((await readdir(path)).sort()).toEqual(before);
    } finally {
      await rm(container, { recursive: true, force: true });
    }
  });
}, 30000);

test("uses an explicit database path and never clobbers an unrelated file", async () => {
  await withRepository(async (path) => {
    const container = await mkdtemp(join(tmpdir(), "aegeus-cli-database-"));
    const cacheHome = join(container, "cache");
    const explicit = join(path, "explicit.sqlite");
    try {
      const result = runCli([path, "--database", explicit, "--quiet"], root, {
        XDG_CACHE_HOME: cacheHome,
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(existsSync(explicit)).toBe(true);
      expect(existsSync(join(cacheHome, "aegeus"))).toBe(false);

      const unrelated = join(container, "unrelated.txt");
      await writeFile(unrelated, "keep this file\n");
      const failed = runCli(
        ["analyze", path, "--database", unrelated, "--quiet"],
        root,
        { XDG_CACHE_HOME: cacheHome },
      );
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("not a SQLite database");
      expect(await readFile(unrelated, "utf8")).toBe("keep this file\n");
    } finally {
      await rm(container, { recursive: true, force: true });
    }
  });
}, 30000);

test("writes all six PNG charts into the default output directory", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "aegeus-cli-png-all-"));
    try {
      const result = runCli(["report", path, "--format", "png"], directory);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Wrote 6 charts to aegeus-charts");
      const output = join(directory, "aegeus-charts");
      const names = (await readdir(output)).sort();
      expect(names).toEqual([
        "authors.png",
        "cohorts.png",
        "dirs.png",
        "domains.png",
        "exts.png",
        "survival.png",
      ]);
      for (const name of names) {
        const png = await readFile(join(output, name));
        expect([...png.subarray(0, 8)]).toEqual([
          137, 80, 78, 71, 13, 10, 26, 10,
        ]);
        expect(pngDimensions(png)).toEqual({ width: 1440, height: 840 });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("runner renders help for a nested action without running its analysis", () => {
  const result = runCli(["inspect", "unexpected-omissions", "--help"]);
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("aegeus inspect unexpected-omissions");
  expect(result.stdout).toContain("--worktree");
  expect(result.stdout).not.toContain("--chart");
  expect(result.stdout).not.toContain("\x1b[");
});

test("the runner validates options before touching a repository", () => {
  const result = runCli(["--port", "65536", "serve", "missing-directory"]);
  expect(result.status).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("port: must be at most 65535");
  expect(result.stderr.trim()).not.toBe("");
});
