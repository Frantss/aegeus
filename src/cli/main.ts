#!/usr/bin/env bun
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import packageJson from "../../package.json" with { type: "json" };
import { analyzeHistory } from "../analysis/history";
import { buildDatasets } from "../analysis/datasets";
import { openRepository } from "../git";
import {
  parseCommand,
  USAGE,
  UsageError,
  type AnalyzeCommand,
  type Command,
} from "./args";

const DATASET_KEYS = [
  "authors",
  "cohorts",
  "domains",
  "dirs",
  "exts",
  "survival",
] as const;

const rawVersion: unknown = Reflect.get(packageJson, "version");
const version = typeof rawVersion === "string" ? rawVersion : "0.0.0";

class InterruptedError extends Error {
  constructor() {
    super("Interrupted");
    this.name = "InterruptedError";
  }
}

type Datasets = Awaited<ReturnType<typeof buildDatasets>>;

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

function summary(
  commits: number,
  snapshots: number,
  datasets: Datasets,
  output: string | undefined,
): string {
  const lines = [
    `Analyzed ${commits} ${commits === 1 ? "commit" : "commits"} (${snapshots} ${snapshots === 1 ? "snapshot" : "snapshots"})`,
    `authors: ${labelCount(datasets.authors)}`,
    `cohorts: ${labelCount(datasets.cohorts)}`,
    `domains: ${labelCount(datasets.domains)}`,
    `dirs: ${labelCount(datasets.dirs)}`,
    `exts: ${labelCount(datasets.exts)}`,
  ];
  if (output !== undefined) {
    lines.push(`Exported ${DATASET_KEYS.length} files to ${output}`);
  }
  return `${lines.join("\n")}\n`;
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

async function analyze(command: AnalyzeCommand): Promise<number> {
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
  try {
    const repo = await raceAbort(
      controller.signal,
      openRepository(command.path),
    );
    try {
      const history = await analyzeHistory(repo, {
        ref: command.ref,
        interval: command.interval,
        include: command.include,
        exclude: command.exclude,
        ignoreWhitespace: command.ignoreWhitespace,
        workers: command.workers,
        allFiles: command.allFiles,
        signal: controller.signal,
      });
      throwIfAborted(controller.signal);

      let snapshotCount = 0;
      const snapshots = (async function* () {
        for await (const snapshot of history.snapshots) {
          snapshotCount += 1;
          yield snapshot;
        }
      })();
      const datasets = await raceAbort(
        controller.signal,
        Promise.resolve(buildDatasets({ ...history, snapshots })),
      );
      throwIfAborted(controller.signal);

      if (command.output !== undefined) {
        await writeDatasets(command.output, datasets, controller.signal);
      }
      throwIfAborted(controller.signal);

      if (!command.quiet) {
        process.stdout.write(
          summary(
            history.commits.size,
            snapshotCount,
            datasets,
            command.output,
          ),
        );
      }
      return 0;
    } finally {
      await repo[Symbol.asyncDispose]();
    }
  } catch (error) {
    if (interrupted || controller.signal.aborted) {
      return 130;
    }
    process.stderr.write(`Error: ${errorMessage(error)}\n`);
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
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
  }
}

if (import.meta.main) {
  const exitCode = await main();
  if (exitCode === 130) process.exit(exitCode);
  process.exitCode = exitCode;
}
