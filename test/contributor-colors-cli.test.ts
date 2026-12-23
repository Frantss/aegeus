import { expect, test } from "vite-plus/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDatasets } from "../src/analysis/datasets";
import { analyzeHistory } from "../src/analysis/history";
import {
  createContributorColorScale,
  getTheme,
  renderChart,
} from "../src/charts";
import { openRepository } from "../src/git";
import { contributorAliasesFromCommits } from "../src/charts/contributor-aliases";
import { renderPng } from "../src/report/png";

test("CLI author PNG uses history aliases without collecting signals", async () => {
  const root = await mkdtemp(join(tmpdir(), "aegeus-color-cli-"));
  try {
    const git = (args: string[], environment: Record<string, string> = {}) => {
      const result = spawnSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_COMMITTER_NAME: "Fixture",
          GIT_COMMITTER_EMAIL: "fixture@example.org",
          ...environment,
        },
      });
      if (result.status !== 0) throw new Error(result.stderr);
    };
    git(["init", "-b", "main"]);
    const versions = [
      { name: "Alice", email: "one@example.org", date: "2024-01-01T00:00:00Z" },
      { name: "Zoe", email: "one@example.org", date: "2024-02-01T00:00:00Z" },
      { name: "Bob", email: "two@example.org", date: "2024-03-01T00:00:00Z" },
    ];
    for (const [index, author] of versions.entries()) {
      await writeFile(
        join(root, "file.ts"),
        Array.from(
          { length: index + 1 },
          (_, i) => `export const item${i} = ${index === 2 ? i + 10 : i};\n`,
        ).join(""),
      );
      git(["add", "file.ts"]);
      git(["commit", "-m", `commit ${index}`, "--no-gpg-sign"], {
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_AUTHOR_DATE: author.date,
        GIT_COMMITTER_DATE: author.date,
      });
    }
    const output = join(root, "authors.png");
    const cli = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../src/cli/main.ts"),
        "report",
        root,
        "--no-cache",
        "--format",
        "png",
        "--chart",
        "authors",
        "--theme",
        "light",
        "--output",
        output,
        "--quiet",
      ],
      { encoding: "utf8" },
    );
    expect(cli.status).toBe(0);
    const repository = await openRepository(root);
    try {
      const history = await analyzeHistory(repository, {
        ref: "HEAD",
        interval: 604800,
        include: [],
        exclude: [],
        ignoreWhitespace: false,
        workers: 2,
        allFiles: false,
      });
      const aliases = contributorAliasesFromCommits(history.commits.values());
      expect(aliases).toContainEqual({
        name: "Alice",
        aliases: ["Alice", "Zoe"],
      });
      expect(JSON.stringify(aliases)).not.toContain("@example.org");
      const htmlOutput = join(root, "authors.html");
      const html = spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, "../src/cli/main.ts"),
          "report",
          root,
          "--no-cache",
          "--output",
          htmlOutput,
          "--quiet",
        ],
        { encoding: "utf8" },
      );
      expect(html.status).toBe(0);
      const embedded = await readFile(htmlOutput, "utf8");
      const payload = JSON.parse(
        /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/.exec(
          embedded,
        )![1]!,
      );
      expect(payload.contributorAliases).toEqual(aliases);
      expect(payload.signals).toBeUndefined();
      const datasets = await buildDatasets(history);
      const scale = createContributorColorScale(
        datasets.authors.labels,
        getTheme("light"),
        aliases,
      );
      const scopedHistory = await analyzeHistory(repository, {
        ref: "HEAD",
        interval: 604800,
        include: ["not-present.ts"],
        exclude: [],
        ignoreWhitespace: false,
        workers: 2,
        allFiles: false,
      });
      const scoped = await buildDatasets(scopedHistory);
      const scopedScale = createContributorColorScale(
        scoped.authors.labels,
        getTheme("light"),
        contributorAliasesFromCommits(scopedHistory.commits.values()),
      );
      expect(scoped.authors.labels).toEqual(datasets.authors.labels);
      expect(scoped.authors.labels.map(scopedScale)).toEqual(
        datasets.authors.labels.map(scale),
      );
      const options = { width: 1440, height: 840, theme: "light" as const };
      const expected = await renderPng(
        renderChart(datasets, "authors", {
          ...options,
          contributorColors: scale,
        }),
      );
      const different = await renderPng(
        renderChart(datasets, "authors", options),
      );
      expect(Buffer.from(expected)).not.toEqual(Buffer.from(different));
      expect(await readFile(output)).toEqual(Buffer.from(expected));
    } finally {
      await repository[Symbol.asyncDispose]();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
