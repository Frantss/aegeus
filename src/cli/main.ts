#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import packageJson from "../../package.json" with { type: "json" };
import { analyzeHistory } from "../analysis/history";
import { buildDatasets } from "../analysis/datasets";
import { openRepository } from "../git";
import {
  DATASET_KEYS,
  parseCommand,
  USAGE,
  UsageError,
  type AnalyzeCommand,
  type Command,
  type DatasetKey,
  type ReportCommand,
  type ServeCommand,
} from "./args";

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
}

interface Analysis {
  readonly datasets: Datasets;
  readonly commits: number;
  readonly snapshots: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("Interrupted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

function raceAbort<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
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
    const history = await analyzeHistory(repo, {
      ref: command.ref,
      interval: command.interval,
      include: command.include,
      exclude: command.exclude,
      ignoreWhitespace: command.ignoreWhitespace,
      workers: command.workers,
      allFiles: command.allFiles,
      signal,
    });
    throwIfAborted(signal);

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
        `.theseus-${key}-${process.pid}-${randomUUID()}.tmp`,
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
    `.theseus-${basename(destination)}-${process.pid}-${randomUUID()}.tmp`,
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

  const rendered: { path: string; png: Uint8Array }[] = [];
  for (const key of keys) {
    throwIfAborted(signal);
    const svg = renderChart(datasets, key, {
      width: PNG_WIDTH,
      height: PNG_HEIGHT,
    });
    const png = await renderPng(svg);
    throwIfAborted(signal);
    rendered.push({
      path: singleFile ? command.output : join(command.output, `${key}.png`),
      png,
    });
  }

  if (!singleFile) await mkdir(command.output, { recursive: true });
  for (const file of rendered) {
    throwIfAborted(signal);
    await writeOutputFile(file.path, file.png);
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
        : "\nTry 'theseus --help'.";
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
      process.stdout.write(`theseus ${version}\n`);
      return 0;
    case "analyze":
      return analyze(command);
    case "report":
      return report(command);
    case "serve":
      return serve(command);
  }
}

if (import.meta.main) {
  const exitCode = await main();
  if (exitCode === 130) process.exit(exitCode);
  process.exitCode = exitCode;
}
