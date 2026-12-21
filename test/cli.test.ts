import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { USAGE } from "../src/cli/args";

const root = join(import.meta.dir, "..");
const cli = join(root, "src", "cli", "main.ts");
const runCli = (args: string[], cwd = root) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });

const pngDimensions = (bytes: Buffer) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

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
    "serve",
    "report",
    "--port",
    "--no-open",
    "--no-watch",
    "--format",
    "--chart",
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
    expect(result.stderr).toContain("--help");
  }
});

test("report fails before writing when the path is not a repository", async () => {
  const directory = await mkdtemp(join(tmpdir(), "theseus-cli-report-bad-"));
  try {
    const output = join(directory, "report.html");
    const result = runCli(["report", directory, "--output", output]);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Error:");
    expect(existsSync(output)).toBe(false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("writes an HTML report to the output file", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "theseus-cli-html-"));
    try {
      const output = join(directory, "report.html");
      const result = runCli(["report", path, "--output", output, "--quiet"]);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe("");
      const html = await readFile(output, "utf8");
      expect(html).toContain("<!doctype html>");
      expect(html).toContain('id="theseus-data"');
      expect(await readdir(directory)).toEqual(["report.html"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("writes the default HTML report into the working directory", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "theseus-cli-default-"));
    try {
      const result = runCli(["report", path], directory);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Wrote report to theseus.html");
      expect(await readdir(directory)).toEqual(["theseus.html"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

test("writes one PNG chart inferred from a .png output", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "theseus-cli-png-"));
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
    const directory = await mkdtemp(join(tmpdir(), "theseus-cli-png-one-"));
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

test("writes all six PNG charts into the default output directory", async () => {
  await withRepository(async (path) => {
    const directory = await mkdtemp(join(tmpdir(), "theseus-cli-png-all-"));
    try {
      const result = runCli(["report", path, "--format", "png"], directory);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Wrote 6 charts to theseus-charts");
      const output = join(directory, "theseus-charts");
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
