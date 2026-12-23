import { expect, test } from "vite-plus/test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixture } from "./fixtures/theseus/fixture";

const repositoryRoot = join(import.meta.dirname, "..");

type Curve = {
  y: number[][];
  ts: Array<string | number>;
  labels: string[];
};

type Survival = Record<string, Array<[string | number, number]>>;

type AnalyzerOutput = {
  cohorts: Curve;
  exts: Curve;
  authors: Curve;
  dirs: Curve;
  domains: Curve;
  survival: Survival;
};

const epochSeconds = (value: string | number) => {
  if (typeof value === "number")
    return value > 1e12 ? Math.floor(value / 1000) : value;
  const timestamp = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`;
  return Math.floor(Date.parse(timestamp) / 1000);
};

const normalizeCurve = (curve: Curve) => {
  const rows = new Map(
    curve.labels.map((label, index) => [label, curve.y[index]]),
  );
  const labels = [...curve.labels].sort();
  return {
    labels,
    ts: curve.ts.map(epochSeconds),
    y: labels.map((label) => rows.get(label)),
  };
};

const commitLabels = (directory: string) => {
  const result = spawnSync(
    "git",
    ["log", "--reverse", "--format=%H", "master"],
    { cwd: directory, encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(`git log failed: ${result.stderr.trim()}`);
  const labels = new Map<string, string>();
  for (const [index, sha] of result.stdout.trim().split("\n").entries())
    labels.set(sha, `c${index + 1}`);
  return labels;
};

const normalizeSurvival = (survival: Survival, labels: Map<string, string>) => {
  const order = (label: string) => {
    const match = /^c(\d+)$/.exec(label);
    return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
  };
  return Object.fromEntries(
    Object.entries(survival)
      .map(
        ([sha, entries]) =>
          [
            labels.get(sha) ?? sha,
            entries
              .map(([timestamp, count]) => [epochSeconds(timestamp), count])
              .sort(([left], [right]) => left - right),
          ] as const,
      )
      .sort(
        ([left], [right]) =>
          order(left) - order(right) || left.localeCompare(right),
      ),
  );
};

const readOutput = async (directory: string): Promise<AnalyzerOutput> => ({
  cohorts: JSON.parse(await readFile(join(directory, "cohorts.json"), "utf8")),
  exts: JSON.parse(await readFile(join(directory, "exts.json"), "utf8")),
  authors: JSON.parse(await readFile(join(directory, "authors.json"), "utf8")),
  dirs: JSON.parse(await readFile(join(directory, "dirs.json"), "utf8")),
  domains: JSON.parse(await readFile(join(directory, "domains.json"), "utf8")),
  survival: JSON.parse(
    await readFile(join(directory, "survival.json"), "utf8"),
  ),
});

test("analyze matches the reference analyzer on a deterministic fixture", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "aegeus-parity-"));
  try {
    const fixture = join(temporary, "fixture");
    const output = join(temporary, "output");
    await buildFixture(fixture);

    const run = spawnSync(
      "bun",
      [
        join(repositoryRoot, "src/cli/main.ts"),
        "analyze",
        fixture,
        "--output",
        output,
        "--quiet",
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC" },
        timeout: 120_000,
      },
    );
    if (run.status !== 0)
      throw new Error(`analyze failed (${run.status}):\n${run.stderr}`);

    const actual = await readOutput(output);
    const expected = JSON.parse(
      await readFile(
        join(import.meta.dirname, "fixtures", "theseus", "expected.json"),
        "utf8",
      ),
    ) as AnalyzerOutput;
    const labels = commitLabels(fixture);

    for (const key of [
      "cohorts",
      "exts",
      "authors",
      "dirs",
      "domains",
    ] as const)
      expect(normalizeCurve(actual[key])).toEqual(
        normalizeCurve(expected[key]),
      );
    expect(normalizeSurvival(actual.survival, labels)).toEqual(
      normalizeSurvival(expected.survival, labels),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
