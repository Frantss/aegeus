import { expect, test } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDatasets } from "../src/analysis/datasets";
import { analyzeHistory, type HistoryOptions } from "../src/analysis/history";
import { gitCli, openRepository, type Repository } from "../src/git";

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
};

const withRepo = async (fn: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "aegeus-forward-"));
  try {
    run(dir, "init", "-b", "main");
    run(dir, "config", "user.name", "Test User");
    run(dir, "config", "user.email", "test@example.org");
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const commit = (dir: string, message: string, date: string) => {
  run(dir, "add", "-A");
  const result = spawnSync(
    "git",
    ["commit", "-m", message, "--date", date, "--no-gpg-sign"],
    {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_COMMITTER_DATE: date },
    },
  );
  if (result.status !== 0)
    throw new Error(`git commit failed: ${result.stderr}`);
  return run(dir, "rev-parse", "HEAD");
};

const legacyProxy = (repo: Repository): Repository =>
  new Proxy(repo, {
    get(target, property) {
      if (property === "supportsDiffTrees") return false;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

const defaults: HistoryOptions = {
  ref: "main",
  interval: 0,
  include: [],
  exclude: [],
  allFiles: false,
  workers: 4,
  ignoreWhitespace: false,
};

test("forward pass matches legacy blame across merges, conflicts, renames, and type changes", async () =>
  withRepo(async (dir) => {
    await writeFile(join(dir, "a.ts"), "l1\nl2\nl3\n");
    await writeFile(join(dir, "keep.ts"), "k1\nk2\n");
    await writeFile(join(dir, "empty.ts"), "");
    commit(dir, "root", "2024-01-01T00:00:00Z");

    // Branch with edits and a rename
    run(dir, "checkout", "-q", "-b", "feat");
    await writeFile(join(dir, "a.ts"), "l1\nl2\nl3\nfeat_line\n");
    run(dir, "mv", "keep.ts", "renamed.ts");
    commit(dir, "feat edit and rename", "2024-01-02T00:00:00Z");

    // Main diverges on the same file (clean auto-merge) + type change
    run(dir, "checkout", "-q", "main");
    await writeFile(join(dir, "a.ts"), "main_top\nl1\nl2\nl3\n");
    await unlink(join(dir, "empty.ts"));
    await symlink("a.ts", join(dir, "empty.ts"));
    commit(dir, "main edit and symlink", "2024-01-03T00:00:00Z");

    const mergeRes = spawnSync(
      "git",
      ["merge", "--no-ff", "feat", "-m", "merge feat", "--no-edit"],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: "2024-01-04T00:00:00Z",
          GIT_COMMITTER_DATE: "2024-01-04T00:00:00Z",
        },
      },
    );
    expect(mergeRes.status).toBe(0);

    await using repo = await openRepository(dir, { driver: gitCli() });
    const forwardDatasets = await buildDatasets(
      await analyzeHistory(repo, defaults),
    );
    const legacyDatasets = await buildDatasets(
      await analyzeHistory(legacyProxy(repo), defaults),
    );

    expect(forwardDatasets).toEqual(legacyDatasets);
  }));
