import { expect, test } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  analyzeHistory,
  type History,
  type HistoryOptions,
} from "../src/analysis/history";
import { GitError, gitCli, openRepository } from "../src/git";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const repository = async (callback: (path: string) => Promise<void>) => {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-revisions-"));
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

const options = (ref: string): HistoryOptions => ({
  ref,
  interval: 0,
  include: [],
  exclude: [],
  allFiles: false,
  workers: 2,
  ignoreWhitespace: false,
});

const collect = async (history: History) => {
  const snapshots = [];
  for await (const snapshot of history.snapshots) snapshots.push(snapshot);
  return snapshots;
};

test("history analysis avoids revision resolution per file and per repeated snapshot", async () =>
  repository(async (directory) => {
    init(directory);
    const files = Array.from({ length: 8 }, (_, index) => `f${index}.py`);
    for (const file of files) await writeFile(join(directory, file), "line\n");
    const commits = [commit(directory, "initial", "2024-01-01T00:00:00Z")];
    const dates = [
      "2024-01-02T00:00:00Z",
      "2024-01-03T00:00:00Z",
      "2024-01-04T00:00:00Z",
    ];
    for (const [index, date] of dates.entries()) {
      for (const fileIndex of [index * 2, index * 2 + 1]) {
        await writeFile(
          join(directory, files[fileIndex]!),
          `line\nchange ${index}\n`,
        );
      }
      commits.push(commit(directory, `change ${index}`, date));
    }
    const realGit = spawnSync("/usr/bin/which", ["git"], {
      encoding: "utf8",
    }).stdout.trim();
    expect(realGit).not.toBe("");
    const bin = join(directory, "bin");
    await mkdir(bin);
    const logPath = join(directory, "git.log");
    const wrapper = join(bin, "git");
    await writeFile(
      wrapper,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "$AEGEUS_GIT_LOG"\nexec "$AEGEUS_REAL_GIT" "$@"\n`,
    );
    await chmod(wrapper, 0o755);

    const projectRoot = resolve(import.meta.dirname, "..");
    const script = `
import { analyzeHistory } from ${JSON.stringify(join(projectRoot, "src/analysis/history.ts"))};
import { gitCli, openRepository } from ${JSON.stringify(join(projectRoot, "src/git/index.ts"))};
const repo = await openRepository(${JSON.stringify(directory)}, { driver: gitCli() });
const history = await analyzeHistory(repo, ${JSON.stringify(options("main"))});
const snapshots = [];
for await (const snapshot of history.snapshots) snapshots.push(snapshot.commit.oid);
console.log(JSON.stringify(snapshots));
`;
    const result = spawnSync(process.execPath, ["-e", script], {
      cwd: projectRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        AEGEUS_GIT_LOG: logPath,
        AEGEUS_REAL_GIT: realGit,
      },
    });
    if (result.status !== 0)
      throw new Error(`wrapper run failed: ${result.stderr}`);
    expect(JSON.parse(result.stdout.trim())).toEqual(commits);
    const commands = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const args = line.split(" ");
        expect(args[0]).toBe("--no-pager");
        if (args[1] === "--literal-pathspecs") return args[2]!;
        expect(args[1]).toBe("diff-tree");
        return args[1]!;
      });
    const counts = new Map<string, number>();
    for (const command of commands)
      counts.set(command, (counts.get(command) ?? 0) + 1);
    expect(counts.get("rev-parse")).toBe(6);
    expect(counts.get("log")).toBe(1);
    expect(counts.get("blame") ?? 0).toBe(0);
    expect(counts.get("ls-tree") ?? 0).toBe(0);
    expect(counts.get("diff") ?? 0).toBe(0);
    expect(counts.get("diff-tree")).toBeGreaterThanOrEqual(1);
    expect(counts.get("diff-tree")).toBeLessThanOrEqual(2);
    expect(commands.length).toBeLessThanOrEqual(9);
  }));

test("public revisions resolve freshly while pinned revisions keep their forms", async () =>
  repository(async (directory) => {
    init(directory);
    await mkdir(join(directory, "src"), { recursive: true });
    const odd = "src/space name\t[ok].py";
    await writeFile(join(directory, odd), "line one\n");
    const c0 = commit(directory, "base", "2024-01-01T00:00:00Z");
    run(directory, "tag", "-a", "v1", "-m", "version one");
    await using repo = await openRepository(directory, { driver: gitCli() });

    expect(await repo.resolve("v1")).toBe(run(directory, "rev-parse", "v1"));
    expect(await repo.resolve("v1^{commit}")).toBe(c0);
    expect(await repo.resolve(`${c0}:${odd}`)).toBe(
      run(directory, "rev-parse", `${c0}:${odd}`),
    );
    expect(
      (await repo.tree("v1").recursive().all()).map((entry) => entry.path),
    ).toEqual([odd]);
    expect(
      (await repo.blame("v1", odd).all()).map((group) => group.commit),
    ).toEqual([c0]);
    expect(await repo.resolve(c0.slice(0, 10))).toBe(c0);
    expect(
      (await repo.tree(c0.slice(0, 7)).recursive().all()).map(
        (entry) => entry.path,
      ),
    ).toEqual([odd]);
    expect(
      (await repo.tree(`${c0}:src`).all()).map((entry) => entry.path),
    ).toEqual(["space name\t[ok].py"]);
    expect(
      (await collect(await analyzeHistory(repo, options("main")))).map(
        (snapshot) => snapshot.commit.oid,
      ),
    ).toEqual([c0]);

    await writeFile(join(directory, "new.py"), "new line\n");
    const c1 = commit(directory, "update", "2024-01-02T00:00:00Z");
    expect(await repo.resolve("HEAD")).toBe(c1);
    const updatedPaths = (await repo.tree("HEAD").recursive().all()).map(
      (entry) => entry.path,
    );
    expect(updatedPaths).toContain("new.py");
    expect(updatedPaths).toContain(odd);
    expect(
      (await repo.blame("HEAD", "new.py").all()).map((group) => group.commit),
    ).toEqual([c1]);
    expect((await repo.commits().from("HEAD").limit(1).first())?.oid).toBe(c1);
    expect(await repo.diff(c0, "HEAD").all()).toContainEqual({
      status: "added",
      path: "new.py",
    });
    const snapshots = await collect(
      await analyzeHistory(repo, options("main")),
    );
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([c0, c1]);
    expect(snapshots[1]!.changes.map((change) => change.path)).toEqual([
      "new.py",
    ]);

    await expect(repo.resolve("missing")).rejects.toBeInstanceOf(GitError);
    await expect(repo.tree("missing").all()).rejects.toBeInstanceOf(GitError);
    await expect(repo.tree(`${c0}:missing`).all()).rejects.toBeInstanceOf(
      GitError,
    );
    await expect(repo.blame("HEAD", "missing.py").all()).rejects.toBeInstanceOf(
      GitError,
    );

    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(
      repo.tree(c0).resolved().signal(controller.signal).all(),
    ).rejects.toThrow("stopped");
    await expect(
      repo.blame(c0, odd).resolved().signal(controller.signal).all(),
    ).rejects.toThrow("stopped");
  }));

test("history analysis supports SHA-256 object IDs and unusual paths", async () =>
  repository(async (directory) => {
    init(directory, "sha256");
    await mkdir(join(directory, "dir with space"), { recursive: true });
    const odd = "dir with space/odd\tname.py";
    await writeFile(join(directory, odd), "one\ntwo\n");
    const c0 = commit(directory, "root", "2024-01-01T00:00:00Z");
    expect(c0).toHaveLength(64);
    await writeFile(join(directory, odd), "one\nchanged\n");
    const c1 = commit(directory, "change", "2024-01-02T00:00:00Z");
    expect(c1).toHaveLength(64);
    await using repo = await openRepository(directory, { driver: gitCli() });

    expect(await repo.resolve(`${c0}:${odd}`)).toBe(
      run(directory, "rev-parse", `${c0}:${odd}`),
    );
    const snapshots = await collect(
      await analyzeHistory(repo, options("main")),
    );
    expect(snapshots.map((snapshot) => snapshot.commit.oid)).toEqual([c0, c1]);
    expect(snapshots[0]!.changes).toEqual([
      { path: odd, lines: new Map([[c0, 2]]) },
    ]);
    expect(snapshots[1]!.changes).toEqual([
      {
        path: odd,
        lines: new Map([
          [c0, 1],
          [c1, 1],
        ]),
      },
    ]);
  }));
