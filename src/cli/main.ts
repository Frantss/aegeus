#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { run } from "@argix/runner";
import { terminal } from "@argix/terminal/bun";
import {
  cli,
  DATASET_KEYS,
  type DatasetKey,
  type Parsed,
  type AnalyzeCommand,
  type ServeCommand,
} from "./definition";
import { resolveReportOptions } from "./report-options";
import { buildDatasets } from "../analysis/datasets";
import { analyzeHistory, type HistoryOptions } from "../analysis/history";
import { collectChanges, collectHistory } from "../collectors";
import { openRepository } from "../git";
import { openDatabase, resolveDatabasePath } from "./database";
import {
  emptyHistory,
  raceAbort,
  resolveOptionalTip,
  throwIfAborted,
} from "./repository";

type Datasets = Awaited<ReturnType<typeof buildDatasets>>;
type ReportCommand = Extract<Parsed, { command: "report" }> &
  ReturnType<typeof resolveReportOptions>;

interface Analysis {
  readonly datasets: Datasets;
  readonly commits: number;
  readonly snapshots: number;
  readonly contributorAliases?: readonly import("../charts").ContributorAliases[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function labelCount(dataset: { labels?: unknown }): number {
  return Array.isArray(dataset.labels) ? dataset.labels.length : 0;
}

function summary(analysis: Analysis, notes: readonly string[]): string {
  const { commits, snapshots, datasets } = analysis;
  const lines = [
    `Analyzed ${commits} ${commits === 1 ? "commit" : "commits"} (${snapshots} ${snapshots === 1 ? "snapshot" : "snapshots"})`,
    `authors: ${labelCount(datasets.authors)}`,
    `cohorts: ${labelCount(datasets.cohorts)}`,
    `domains: ${labelCount(datasets.domains)}`,
    `dirs: ${labelCount(datasets.dirs)}`,
    `exts: ${labelCount(datasets.exts)}`,
    ...notes,
  ];
  return `${lines.join("\n")}\n`;
}

async function computeAnalysis(
  command: AnalyzeCommand | ReportCommand,
  signal: AbortSignal,
  includeContributorAliases = false,
): Promise<Analysis> {
  const repo = await raceAbort(signal, openRepository(command.path));
  try {
    const tip = await resolveOptionalTip(repo, command.ref, signal);
    if (tip === undefined) {
      const datasets = await buildDatasets(emptyHistory());
      throwIfAborted(signal);
      return { datasets, commits: 0, snapshots: 0 };
    }

    const historyOptions: HistoryOptions = {
      ref: command.ref,
      interval: command.interval,
      include: command.include,
      exclude: command.exclude,
      ignoreWhitespace: command.ignoreWhitespace,
      workers: command.workers,
      allFiles: command.allFiles,
      signal,
    };

    const runWithHistory = async (
      history: Awaited<ReturnType<typeof analyzeHistory>>,
    ): Promise<Analysis> => {
      let snapshots = 0;
      const counted = (async function* () {
        for await (const snapshot of history.snapshots) {
          snapshots += 1;
          yield snapshot;
        }
      })();
      const datasets = await raceAbort(
        signal,
        Promise.resolve(buildDatasets({ ...history, snapshots: counted })),
      );
      throwIfAborted(signal);
      const contributorAliases = includeContributorAliases
        ? (
            await import("../charts/contributor-aliases")
          ).contributorAliasesFromCommits(history.commits.values(), signal)
        : undefined;
      return {
        datasets,
        commits: history.commits.size,
        snapshots,
        ...(contributorAliases === undefined ? {} : { contributorAliases }),
      };
    };

    if (command.noCache) {
      const history = await analyzeHistory(repo, historyOptions);
      throwIfAborted(signal);
      return await runWithHistory(history);
    }

    const databasePath = await resolveDatabasePath(
      command.path,
      command,
      signal,
    );
    await using store = await openDatabase(databasePath);
    throwIfAborted(signal);
    const history = await collectHistory(repo, store, historyOptions);
    throwIfAborted(signal);
    return await runWithHistory(history);
  } finally {
    await repo[Symbol.asyncDispose]();
  }
}

interface Insight {
  readonly path: string;
  readonly count: number;
}

type ChangeCommand = Extract<
  Parsed,
  { command: "inspect hotspots" | "inspect coupling" }
>;

async function computeInsights(
  command: ChangeCommand,
  signal: AbortSignal,
): Promise<Insight[]> {
  const repo = await raceAbort(signal, openRepository(command.path));
  try {
    const databasePath = await resolveDatabasePath(
      command.path,
      command,
      signal,
    );
    await using store = await openDatabase(databasePath);
    throwIfAborted(signal);

    const tip = await resolveOptionalTip(repo, command.ref, signal);
    if (tip === undefined) return [];

    const index = await collectChanges(repo, store, {
      ref: command.ref,
      signal,
    });
    throwIfAborted(signal);
    const entries =
      command.command === "inspect coupling"
        ? index.coupling(command.file, command.limit)
        : index.hotspots(command.limit);
    return entries.map((entry) => ({
      path: entry.path,
      count: entry.count,
    }));
  } finally {
    await repo[Symbol.asyncDispose]();
  }
}

async function writeDatasets(
  output: string,
  datasets: Datasets,
  signal: AbortSignal,
): Promise<void> {
  const files = DATASET_KEYS.map((key) => {
    const serialized = JSON.stringify(datasets[key]);
    if (serialized === undefined) {
      throw new Error(`Dataset "${key}" cannot be serialized as JSON`);
    }
    return {
      temporary: join(
        output,
        `.aegeus-${key}-${process.pid}-${randomUUID()}.tmp`,
      ),
      destination: join(output, `${key}.json`),
      content: `${serialized}\n`,
    };
  });

  await mkdir(output, { recursive: true });
  const staged: typeof files = [];
  try {
    for (const file of files) {
      throwIfAborted(signal);
      await writeFile(file.temporary, file.content, { flag: "wx" });
      staged.push(file);
    }
    throwIfAborted(signal);
    for (const file of files) {
      await rename(file.temporary, file.destination);
    }
  } catch (error) {
    await Promise.all(
      staged.map((file) =>
        rm(file.temporary, { force: true }).catch(() => undefined),
      ),
    );
    throw error;
  }
}

async function assertNotDirectory(path: string): Promise<void> {
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      throw new Error(`Output path is a directory: ${path}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

async function writeOutputFile(
  destination: string,
  content: string | Uint8Array,
): Promise<void> {
  await assertNotDirectory(destination);
  const directory = dirname(destination);
  await mkdir(directory, { recursive: true });
  const temporary = join(
    directory,
    `.aegeus-${basename(destination)}-${process.pid}-${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeHtmlReport(
  command: ReportCommand,
  datasets: Datasets,
  aliases?: readonly import("../charts").ContributorAliases[],
  extension?: import("../analysis/dashboard-contracts").DashboardExtension,
): Promise<void> {
  const { renderHtml } = await import("../report/html");
  const html = renderHtml(
    datasets,
    basename(resolve(command.path)),
    command.ref,
    command.theme,
    aliases,
    extension,
  );
  await writeOutputFile(command.output, html);
}

const PNG_WIDTH = 1440;
const PNG_HEIGHT = 840;

async function writePngReports(
  command: ReportCommand,
  datasets: Datasets,
  signal: AbortSignal,
  aliases?: readonly import("../charts").ContributorAliases[],
): Promise<void> {
  const { createContributorColorScale, getTheme, renderChart, resolveTheme } =
    await import("../charts");
  const { renderPng } = await import("../report/png");
  const keys: readonly DatasetKey[] =
    command.chart === undefined ? DATASET_KEYS : [command.chart];
  const singleFile = /\.png$/i.test(command.output);
  const theme = resolveTheme(command.theme);
  const contributorColors = keys.includes("authors")
    ? createContributorColorScale(
        datasets.authors.labels,
        getTheme(theme),
        aliases,
      )
    : undefined;

  const rendered: ({ path: string; png: Uint8Array } | undefined)[] = new Array(
    keys.length,
  );
  const concurrency = Math.min(
    Math.max(1, Math.floor(command.workers)),
    4,
    keys.length,
  );
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= keys.length) return;
      throwIfAborted(signal);
      const key = keys[index]!;
      const svg = renderChart(datasets, key, {
        width: PNG_WIDTH,
        height: PNG_HEIGHT,
        theme,
        ...(key === "authors" ? { contributorColors } : {}),
      });
      const png = await renderPng(svg);
      throwIfAborted(signal);
      rendered[index] = {
        path: singleFile ? command.output : join(command.output, `${key}.png`),
        png,
      };
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  if (!singleFile) await mkdir(command.output, { recursive: true });
  for (const file of rendered) {
    throwIfAborted(signal);
    if (file !== undefined) await writeOutputFile(file.path, file.png);
  }
}

async function analyze(
  command: AnalyzeCommand,
  signal: AbortSignal,
): Promise<number> {
  const analysis = await computeAnalysis(command, signal);
  if (command.output !== undefined) {
    await writeDatasets(command.output, analysis.datasets, signal);
  }
  throwIfAborted(signal);
  if (!command.quiet) {
    const notes =
      command.output === undefined
        ? []
        : [`Exported ${DATASET_KEYS.length} files to ${command.output}`];
    process.stdout.write(summary(analysis, notes));
  }
  return 0;
}

async function report(
  command: ReportCommand,
  signal: AbortSignal,
): Promise<number> {
  if (
    command.format === "png" &&
    (command.compareRepo.length > 0 ||
      command.churn ||
      command.categorySurvival ||
      command.extended)
  ) {
    throw new Error(
      "Options --compare-repo, --churn, --category-survival and --extended require HTML output",
    );
  }
  let extension:
    | import("../analysis/dashboard-contracts").DashboardExtension
    | undefined;
  let analysis: Analysis;
  if (command.format === "html") {
    const { analyzeDashboardRepository, compareRepositories } =
      await import("./dashboard");
    const options = {
      ...command,
      churn: command.churn || command.extended,
      categorySurvival: command.categorySurvival || command.extended,
    };
    const result = await analyzeDashboardRepository(options, signal);
    const repositories = await compareRepositories(
      result,
      options,
      command.compareRepo,
      signal,
    );
    extension = {
      ...(result.capabilities === undefined
        ? {}
        : { capabilities: result.capabilities }),
      ...(repositories === undefined ? {} : { repositories }),
    };
    analysis = {
      datasets: result.data,
      commits: result.commits ?? 0,
      snapshots: result.snapshots ?? 0,
      contributorAliases: result.contributorAliases,
    };
  } else {
    analysis = await computeAnalysis(
      command,
      signal,
      command.chart === undefined || command.chart === "authors",
    );
  }
  throwIfAborted(signal);

  let note: string;
  if (command.format === "html") {
    await writeHtmlReport(
      command,
      analysis.datasets,
      analysis.contributorAliases,
      extension,
    );
    note = `Wrote report to ${command.output}`;
  } else {
    await writePngReports(
      command,
      analysis.datasets,
      signal,
      analysis.contributorAliases,
    );
    note =
      command.chart === undefined
        ? `Wrote ${DATASET_KEYS.length} charts to ${command.output}`
        : `Wrote chart ${command.chart} to ${command.output}`;
  }
  throwIfAborted(signal);

  if (!command.quiet) process.stdout.write(summary(analysis, [note]));
  return 0;
}

async function inspectChanges(
  command: ChangeCommand,
  signal: AbortSignal,
): Promise<number> {
  const entries = await computeInsights(command, signal);
  throwIfAborted(signal);
  if (command.json) {
    process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
  } else {
    let output = "";
    for (const entry of entries) output += `${entry.count}\t${entry.path}\n`;
    process.stdout.write(output);
  }
  return 0;
}
async function serve(command: ServeCommand): Promise<number> {
  const controller = new AbortController();
  let stopping = false;
  let interrupted = false;
  let stop: (() => Promise<void>) | undefined;
  const onSigint = () => {
    if (stopping) {
      process.exit(130);
    }
    stopping = true;
    interrupted = true;
    controller.abort();
    const shutdown = stop === undefined ? Promise.resolve() : stop();
    void shutdown.finally(() => process.exit(0));
  };
  process.on("SIGINT", onSigint);

  try {
    const { serve: startServer } = await import("../server");
    const server = await startServer({
      path: command.path,
      ref: command.ref,
      interval: command.interval,
      include: command.include,
      exclude: command.exclude,
      ignoreWhitespace: command.ignoreWhitespace,
      workers: command.workers,
      allFiles: command.allFiles,
      port: command.port,
      watch: command.watch,
      open: command.open,
      quiet: command.quiet,
      signal: controller.signal,
      ...(command.database === undefined ? {} : { database: command.database }),
      noCache: command.noCache,
      theme: command.theme,
      compareRepo: command.compareRepo,
      churn: command.churn || command.extended,
      categorySurvival: command.categorySurvival || command.extended,
    });
    stop = server.stop;
    return 0;
  } catch (error) {
    process.off("SIGINT", onSigint);
    if (interrupted) return 130;
    process.stderr.write(`Error: ${errorMessage(error)}\n`);
    return 1;
  }
}

export async function main(argv = Bun.argv.slice(2)): Promise<number> {
  return run({
    cli,
    terminal: terminal(),
    argv,
    execute(data, { signal }) {
      switch (data.command) {
        case "analyze":
          return analyze(data, signal);
        case "serve":
          return serve(data);
        case "report":
          return report({ ...data, ...resolveReportOptions(data) }, signal);
        case "inspect hotspots":
        case "inspect coupling":
          return inspectChanges(data, signal);
      }
    },
  });
}

if (import.meta.main) await main();
