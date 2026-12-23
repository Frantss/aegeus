import { mkdir, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { buildDatasets } from "../analysis/datasets";
import type {
  DashboardAnalysis,
  HistorySelection,
  RepositoryReport,
} from "../analysis/dashboard-contracts";
import type { HistoryOptions } from "../analysis/history";
import { collectDashboard } from "../collectors";
import { openRepository } from "../git";
import { gitRecords } from "../git/drivers/process";
import { openDatabase, resolveDatabasePath } from "./database";
import { emptyHistory, resolveOptionalTip } from "./repository";

export type DashboardOptions = Omit<HistoryOptions, "signal"> & {
  readonly path: string;
  readonly noCache?: boolean;
  readonly database?: string;
  readonly churn: boolean;
  readonly categorySurvival: boolean;
};

export function selectionOf(
  options: DashboardOptions,
  shallow: boolean | null = null,
): HistorySelection {
  return {
    ref: options.ref,
    intervalSeconds: options.interval,
    include: options.include,
    exclude: options.exclude,
    allFiles: options.allFiles,
    ignoreWhitespace: options.ignoreWhitespace,
    shallow,
  };
}

export async function shallowState(
  root: string,
  signal: AbortSignal,
): Promise<boolean | null> {
  try {
    let result = "";
    for await (const line of gitRecords(
      root,
      ["rev-parse", "--is-shallow-repository"],
      "\n",
      signal,
    ))
      result += line;
    return result === "true" ? true : result === "false" ? false : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export async function privateDashboardCache(
  database: string,
  enabled: boolean,
): Promise<string | undefined> {
  if (!enabled || database === ":memory:") return undefined;
  const directory = `${database}.dashboard`;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await stat(directory);
    return info.isDirectory() && (info.mode & 0o077) === 0
      ? directory
      : undefined;
  } catch {
    return undefined;
  }
}

export async function analyzeDashboardRepository(
  options: DashboardOptions,
  signal: AbortSignal,
): Promise<DashboardAnalysis> {
  const root = resolve(options.path);
  await using repo = await openRepository(root);
  const tip = await resolveOptionalTip(repo, options.ref, signal);
  const shallow = await shallowState(root, signal);
  if (tip === undefined)
    return { data: await buildDatasets(emptyHistory()), shallow };
  const database = await resolveDatabasePath(root, options, signal);
  await using store = await openDatabase(database);
  const cacheable = await repo.isHistoryCacheable(signal);
  const cacheDirectory = await privateDashboardCache(
    database,
    options.churn && !options.noCache && cacheable,
  );
  const analysis = await collectDashboard(repo, store, {
    ...options,
    root,
    anchorOid: tip,
    signal,
    ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
  });
  return { ...analysis, shallow };
}

export async function compareRepositories(
  primary: DashboardAnalysis,
  options: DashboardOptions,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<readonly RepositoryReport[] | undefined> {
  if (paths.length === 0) return undefined;
  const report = (
    id: string,
    path: string,
    selection: HistorySelection,
    analysis: DashboardAnalysis,
  ): RepositoryReport => ({
    id,
    label: basename(resolve(path)) || "Repository",
    selection,
    data: analysis.data,
    ...(analysis.capabilities === undefined
      ? {}
      : { capabilities: analysis.capabilities }),
  });
  const result = [
    report(
      "primary",
      options.path,
      selectionOf(options, primary.shallow ?? null),
      primary,
    ),
  ];
  for (const [index, path] of paths.entries()) {
    signal.throwIfAborted();
    const next = { ...options, path, ref: "HEAD", database: undefined };
    const analysis = await analyzeDashboardRepository(next, signal);
    result.push(
      report(
        `comparison-${index + 1}`,
        path,
        selectionOf(next, analysis.shallow ?? null),
        analysis,
      ),
    );
  }
  return result;
}
