import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { openRepository } from "../src/git";
import { collectDashboardSignals } from "../src/insights/dashboard";
import {
  createModuleMembership,
  type ModuleProvider,
} from "../src/insights/contracts";

test("collector pins the ref, invokes a validated provider, and respects cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "dashboard-signals-test-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Fixture",
          GIT_AUTHOR_EMAIL: "fixture@example.org",
          GIT_COMMITTER_NAME: "Fixture",
          GIT_COMMITTER_EMAIL: "fixture@example.org",
        },
      });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git("init", "-b", "main");
    await writeFile(join(root, "a.ts"), "export const a = 1;\n");
    git("add", "a.ts");
    git("commit", "-m", "fixture", "--no-gpg-sign");
    await writeFile(
      join(root, "a.ts"),
      "export const a = 1;\nexport const b = 2;\n",
    );
    git("add", "a.ts");
    git(
      "commit",
      "-m",
      "alias",
      "--author",
      "Alternate <fixture@example.org>",
      "--no-gpg-sign",
    );
    const oid = git("rev-parse", "HEAD");
    const repo = await openRepository(root);
    try {
      let calls = 0;
      const provider: ModuleProvider = ({ paths, anchor }) => {
        calls++;
        expect(anchor.oid).toBe(oid);
        return createModuleMembership({
          modules: [{ id: "custom", name: "Custom", files: paths }],
        });
      };
      const result = await collectDashboardSignals({
        repository: repo,
        ref: oid,
        provider,
      });
      expect(calls).toBe(1);
      expect(result.anchor.oid).toBe(oid);
      expect(result.ownership[0]).toMatchObject({
        module: { id: "custom" },
        totalLines: 2,
      });
      expect(result.related.files.nodes).toEqual([
        { id: "a.ts", name: "a.ts", touches: 2 },
      ]);
      expect(result.contributorAliases).toEqual([
        { name: "Alternate", aliases: ["Alternate", "Fixture"] },
      ]);
      expect(result.related.files.edges).toEqual([]);
      expect(JSON.stringify(result)).not.toContain("fixture@example.org");
      await writeFile(
        join(root, "a.ts"),
        "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
      );
      git("add", "a.ts");
      git(
        "commit",
        "-m",
        "ambiguous name",
        "--author",
        "Fixture <another@example.org>",
        "--no-gpg-sign",
      );
      const ambiguous = await collectDashboardSignals({
        repository: repo,
        provider: ({ paths }) =>
          createModuleMembership({
            modules: [{ id: "custom", name: "Custom", files: paths }],
          }),
      });
      expect(ambiguous.contributorAliases).toEqual([
        { name: "Alternate", aliases: ["Alternate"] },
      ]);
      expect(JSON.stringify(ambiguous)).not.toContain("another@example.org");
      await expect(
        collectDashboardSignals({
          repository: repo,
          ref: oid,
          provider: () => createModuleMembership({ modules: [] }),
        }),
      ).rejects.toThrow("missing path");
      const controller = new AbortController();
      controller.abort();
      await expect(
        collectDashboardSignals({
          repository: repo,
          ref: oid,
          signal: controller.signal,
        }),
      ).rejects.toThrow();
    } finally {
      await repo[Symbol.asyncDispose]();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
