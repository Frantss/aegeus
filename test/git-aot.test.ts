import { expect, test } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the AOT executable runs a Git query", async () => {
  const directory = await mkdtemp(join(tmpdir(), "git-aot-"));
  try {
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], { cwd: directory });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git("init", "-q");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-qm",
      "Initial commit",
    );
    const head = git("rev-parse", "HEAD");
    const executable = join(directory, "git-probe");
    const build = await Bun.build({
      entrypoints: ["test/git-probe.ts"],
      target: "bun",
      tsconfig: "tsconfig.base.json",
      compile: { outfile: executable, aot: true },
    });
    expect(build.success).toBe(true);
    const result = Bun.spawnSync([executable, directory]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      head,
      commit: head,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
