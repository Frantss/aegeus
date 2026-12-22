#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import packageJson from "../../package.json" with { type: "json" };
import { buildDatasets } from "../analysis/datasets";
import { analyzeHistory, type HistoryOptions } from "../analysis/history";
import { collectChanges, collectHistory } from "../collectors";
import { openRepository } from "../git";
import { DEFAULT_INTELLIGENCE_CONFIG } from "../insights/contracts";
import { runInsight } from "../insights/run";
import type { ChangeScope } from "../insights/scope";
import {
  DATASET_KEYS,
  parseCommand,
  USAGE,
  UsageError,
  type AnalyzeCommand,
  type Command,
  type DatasetKey,
  type InspectCommand,
  type ReportCommand,
  type ServeCommand,
} from "./args";
import { openDatabase, resolveDatabasePath } from "./database";
import {
  formatInsightCoverage,
  formatInspectReport,
  resolveRepositoryRoot,
  serializeJson,
} from "./intelligence";
import {
  emptyHistory,
  raceAbort,
  resolveOptionalTip,
  throwIfAborted,
} from "./repository";

const rawVersion: unknown = Reflect.get(packageJson, "version");
const version = typeof rawVersion === "string" ? rawVersion : "0.0.0";

class InterruptedError extends Error {
  constructor() {
    super("Interrupted");
    this.name = "InterruptedError";
  }
}

type Datasets = Awaited<ReturnType<typeof buildDatasets>>;

interface AnalysisOptions {
  readonly path: string;
  readonly ref: string;
  readonly interval: number;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly ignoreWhitespace: boolean;
  readonly workers: number;
  readonly allFiles: boolean;
  readonly database?: string;
  readonly noCache: boolean;
}

interface Analysis {
  readonly datasets: Datasets;
  readonly commits: number;
  readonly snapshots: number;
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
  command: AnalysisOptions,
  signal: AbortSignal,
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
      return { datasets, commits: history.commits.size, snapshots };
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

type LegacyInspectCommand = InspectCommand & {
  readonly action: "hotspots" | "coupling";
};

async function computeInsights(
  command: LegacyInspectCommand,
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
      command.action === "coupling"
        ? (() => {
            if (command.file === undefined)
              throw new Error("Missing coupling file");
            return index.coupling(command.file, command.limit);
          })()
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
): Promise<void> {
  const { renderHtml } = await import("../report/html");
  const html = renderHtml(datasets, command.path, command.ref);
  await writeOutputFile(command.output, html);
}

const PNG_WIDTH = 1440;
const PNG_HEIGHT = 840;

async function writePngReports(
  command: ReportCommand,
  datasets: Datasets,
  signal: AbortSignal,
): Promise<void> {
  const { renderChart } = await import("../charts");
  const { renderPng } = await import("../report/png");
  const keys: readonly DatasetKey[] =
    command.chart === undefined ? DATASET_KEYS : [command.chart];
  const singleFile = /\.png$/i.test(command.output);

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

function withInterrupt(
  run: (signal: AbortSignal) => Promise<number>,
): Promise<number> {
  const controller = new AbortController();
  let interrupted = false;
  const onSigint = () => {
    if (controller.signal.aborted) {
      process.exit(130);
    }
    interrupted = true;
    controller.abort(new InterruptedError());
  };
  process.on("SIGINT", onSigint);
  return run(controller.signal)
    .catch((error: unknown) => {
      if (interrupted || controller.signal.aborted) {
        return 130;
      }
      process.stderr.write(`Error: ${errorMessage(error)}\n`);
      return 1;
    })
    .finally(() => {
      process.off("SIGINT", onSigint);
    });
}

async function analyze(command: AnalyzeCommand): Promise<number> {
  return withInterrupt(async (signal) => {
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
  });
}

async function report(command: ReportCommand): Promise<number> {
  return withInterrupt(async (signal) => {
    const analysis = await computeAnalysis(command, signal);
    throwIfAborted(signal);

    let note: string;
    if (command.format === "html") {
      await writeHtmlReport(command, analysis.datasets);
      note = `Wrote report to ${command.output}`;
    } else {
      await writePngReports(command, analysis.datasets, signal);
      note =
        command.chart === undefined
          ? `Wrote ${DATASET_KEYS.length} charts to ${command.output}`
          : `Wrote chart ${command.chart} to ${command.output}`;
    }
    throwIfAborted(signal);

    if (!command.quiet) process.stdout.write(summary(analysis, [note]));
    return 0;
  });
}

function scopeOf(command: InspectCommand): ChangeScope | undefined {
  if (command.staged === true) return { kind: "staged" };
  if (command.worktree === true) return { kind: "worktree" };
  if (command.base !== undefined) {
    return { kind: "ref", base: command.base, target: command.ref };
  }
  return undefined;
}

async function computeIntelligenceReport(
  command: InspectCommand,
  signal: AbortSignal,
) {
  const root = await resolveRepositoryRoot(command.path, signal);
  throwIfAborted(signal);
  const databasePath = await resolveDatabasePath(command.path, command, signal);
  await using store = await openDatabase(databasePath);
  throwIfAborted(signal);
  const scope = scopeOf(command);
  return await runInsight({
    root,
    action: command.action as Parameters<typeof runInsight>[0]["action"],
    ref: command.ref,
    selection: {
      include: command.include ?? [],
      exclude: command.exclude ?? [],
      allFiles: command.allFiles ?? false,
    },
    ignoreWhitespace: command.ignoreWhitespace ?? false,
    config: command.config ?? DEFAULT_INTELLIGENCE_CONFIG,
    store,
    signal,
    ...(command.workers === undefined ? {} : { workers: command.workers }),
    ...(command.by === undefined ? {} : { by: command.by }),
    ...(command.file === undefined ? {} : { path: command.file }),
    ...(scope === undefined ? {} : { scope }),
  });
}

async function inspect(command: InspectCommand): Promise<number> {
  if (command.action === "hotspots" || command.action === "coupling") {
    const legacy = command as LegacyInspectCommand;
    return withInterrupt(async (signal) => {
      const entries = await computeInsights(legacy, signal);
      throwIfAborted(signal);
      if (legacy.json) {
        process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
      } else {
        let output = "";
        for (const entry of entries)
          output += `${entry.count}\t${entry.path}\n`;
        process.stdout.write(output);
      }
      return 0;
    });
  }
  return withInterrupt(async (signal) => {
    const report = await computeIntelligenceReport(command, signal);
    throwIfAborted(signal);
    const limited =
      command.limit === undefined
        ? report
        : { ...report, items: report.items.slice(0, command.limit) };
    if (command.json) {
      process.stdout.write(`${serializeJson(limited)}\n`);
    } else {
      process.stdout.write(formatInspectReport(limited));
      if (!command.quiet)
        process.stderr.write(formatInsightCoverage(report, command.by));
    }
    return 0;
  });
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
  let command: Command;
  try {
    command = await parseCommand(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      const hint = error.message.includes("--help")
        ? ""
        : "\nTry 'aegeus --help'.";
      process.stderr.write(`${error.message}${hint}\n`);
      return 2;
    }
    process.stderr.write(`Error: ${errorMessage(error)}\n`);
    return 1;
  }
  switch (command.command) {
    case "help":
      process.stdout.write(`${USAGE}\n`);
      return 0;
    case "version":
      process.stdout.write(`aegeus ${version}\n`);
      return 0;
    case "analyze":
      return analyze(command);
    case "report":
      return report(command);
    case "serve":
      return serve(command);
    case "inspect":
      return inspect(command);
  }
}

if (import.meta.main) {
  const exitCode = await main();
  if (exitCode === 130) process.exit(exitCode);
  process.exitCode = exitCode;
}
