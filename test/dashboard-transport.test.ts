import { expect, test } from "vite-plus/test";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

async function run(args: string[], cwd: string) {
  const process = Bun.spawn(args, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...globalThis.process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  const [code, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test("offline report transports primary, comparison and opt-in facts", async () => {
  const root = await mkdtemp(join(tmpdir(), "aegeus-transport-"));
  try {
    for (const name of ["one", "two"]) {
      const repo = join(root, name);
      await mkdir(repo);
      for (const args of [
        ["git", "init", "-q"],
        ["git", "config", "user.name", "Test"],
        ["git", "config", "user.email", "test@example.invalid"],
      ])
        expect((await run(args, repo)).code).toBe(0);
      await writeFile(join(repo, "main.ts"), "const value = 1;\n");
      expect((await run(["git", "add", "main.ts"], repo)).code).toBe(0);
      expect((await run(["git", "commit", "-qm", "first"], repo)).code).toBe(0);
    }
    const output = join(root, "report.html");
    const result = await run(
      [
        process.execPath,
        join(import.meta.dirname, "../src/cli/main.ts"),
        "--no-cache",
        "report",
        join(root, "one"),
        "--compare-repo",
        join(root, "two"),
        "--extended",
        "-o",
        output,
      ],
      root,
    );
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const html = await readFile(output, "utf8");
    const payload = JSON.parse(
      html.match(
        /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/,
      )![1]!,
    );
    expect(payload.repository).toBe("one");
    expect(payload.repositories.map((repo: { id: string }) => repo.id)).toEqual(
      ["primary", "comparison-1"],
    );
    expect(payload.repositories[1].selection.ref).toBe("HEAD");
    expect(
      payload.repositories.map(
        (repo: { selection: { shallow: boolean | null } }) =>
          repo.selection.shallow,
      ),
    ).toEqual([false, false]);
    const shallowPath = join(root, "shallow");
    expect(
      (
        await run(
          [
            "git",
            "clone",
            "-q",
            "--depth=1",
            `file://${join(root, "one")}`,
            shallowPath,
          ],
          root,
        )
      ).code,
    ).toBe(0);
    const { shallowState } = await import("../src/cli/dashboard");
    expect(await shallowState(shallowPath, new AbortController().signal)).toBe(
      true,
    );
    expect(
      await shallowState(join(root, "missing"), new AbortController().signal),
    ).toBeNull();
    const database = join(root, "persistent.sqlite");
    const cached = await run(
      [
        process.execPath,
        join(import.meta.dirname, "../src/cli/main.ts"),
        "--database",
        database,
        "report",
        join(root, "one"),
        "--churn",
        "-o",
        join(root, "cached.html"),
      ],
      root,
    );
    expect(cached.code).toBe(0);
    const directory = `${database}.dashboard`;
    expect((await stat(directory)).mode & 0o077).toBe(0);
    expect(
      (await readdir(directory)).some((name) =>
        name.startsWith("monthly-changes-"),
      ),
    ).toBe(true);
    expect(payload.capabilities.activity.status).toBe("available");
    expect(payload.capabilities.releases.data).toEqual([]);
    expect(payload.capabilities.monthlyChanges.status).toBe("available");
    expect(payload.capabilities.categoryOrigins.status).toBe("available");
    expect(html).not.toContain(root);
    const rejected = await run(
      [
        process.execPath,
        join(import.meta.dirname, "../src/cli/main.ts"),
        "--no-cache",
        "report",
        join(root, "one"),
        "--format",
        "png",
        "--churn",
      ],
      root,
    );
    expect(rejected.code).not.toBe(0);
    expect(rejected.stderr).toContain("require HTML output");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
