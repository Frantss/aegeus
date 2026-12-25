import type { Commit } from "../git";
import { CategoryOriginCollector } from "./category-origins";
import type { CategoryOrigins } from "./dashboard-contracts";

export interface SnapshotChange {
  path: string;
  lines: Map<string, number> | null;
}

export interface HistorySnapshot {
  commit: Commit;
  changes: SnapshotChange[];
}

export interface History {
  commits: Map<string, Commit>;
  snapshots: AsyncIterable<HistorySnapshot>;
}

export interface Series {
  y: number[][];
  ts: string[];
  labels: string[];
}

export interface Datasets {
  authors: Series;
  cohorts: Series;
  domains: Series;
  dirs: Series;
  exts: Series;
  survival: Record<string, [number, number][]>;
}

type Category = "cohort" | "ext" | "author" | "dir" | "domain" | "sha";

const CATEGORIES: readonly Category[] = [
  "cohort",
  "ext",
  "author",
  "dir",
  "domain",
  "sha",
];

const SERIES_CATEGORIES: readonly Category[] = [
  "cohort",
  "ext",
  "author",
  "dir",
  "domain",
];

interface Attribution {
  cohort: string;
  author: string;
  domain: string;
}

interface FileContribution {
  ext: string;
  dir: string;
  total: number;
  cohort: Map<string, number>;
  author: Map<string, number>;
  domain: Map<string, number>;
  sha: Map<string, number>;
  categorySha?: Map<string, number>;
}

export async function buildDatasets(history: History): Promise<Datasets> {
  return (await build(history)).data;
}

export async function buildDashboardDatasets(history: History): Promise<{
  data: Datasets;
  categoryOrigins: readonly CategoryOrigins[];
}> {
  return build(history, new CategoryOriginCollector(history.commits));
}

async function build(
  history: History,
  categoryOrigins?: CategoryOriginCollector,
): Promise<{
  data: Datasets;
  categoryOrigins: readonly CategoryOrigins[];
}> {
  const attributions = new Map<string, Attribution>();
  const current = new Map<Category, Map<string, number>>();
  const keys = new Map<Category, Set<string>>();
  const series = new Map<Category, Map<string, number[]>>();
  for (const category of CATEGORIES) {
    current.set(category, new Map());
    keys.set(category, new Set());
    series.set(category, new Map());
  }

  const cohortKeys = keys.get("cohort")!;
  const authorKeys = keys.get("author")!;
  const domainKeys = keys.get("domain")!;
  const extKeys = keys.get("ext")!;
  const dirKeys = keys.get("dir")!;

  for (const [oid, commit] of history.commits) {
    const attribution = {
      cohort: formatCohort(commit.committedAt),
      author: commit.author.name,
      domain: domainOf(commit.author.email),
    };
    attributions.set(oid, attribution);
    cohortKeys.add(attribution.cohort);
    authorKeys.add(attribution.author);
    domainKeys.add(attribution.domain);
  }

  const ts: string[] = [];
  const lastFiles = new Map<string, FileContribution>();
  const seen = new Set<string>();
  const survival = new Map<string, [number, number][]>();

  const cohortCurrent = current.get("cohort")!;
  const authorCurrent = current.get("author")!;
  const domainCurrent = current.get("domain")!;
  const extCurrent = current.get("ext")!;
  const dirCurrent = current.get("dir")!;
  const shaCurrent = current.get("sha")!;

  const adjust = (values: Map<string, number>, key: string, delta: number) => {
    const value = (values.get(key) ?? 0) + delta;
    if (value === 0) values.delete(key);
    else values.set(key, value);
  };

  for await (const snapshot of history.snapshots) {
    ts.push(formatTimestamp(snapshot.commit.committedAt));

    for (const change of snapshot.changes) {
      const previous = lastFiles.get(change.path);
      if (previous !== undefined) {
        if (previous.categorySha !== undefined)
          categoryOrigins?.adjust(
            previous.ext,
            previous.dir,
            previous.categorySha,
            -1,
          );
        adjust(extCurrent, previous.ext, -previous.total);
        adjust(dirCurrent, previous.dir, -previous.total);
        for (const [key, count] of previous.cohort)
          adjust(cohortCurrent, key, -count);
        for (const [key, count] of previous.author)
          adjust(authorCurrent, key, -count);
        for (const [key, count] of previous.domain)
          adjust(domainCurrent, key, -count);
        for (const [key, count] of previous.sha)
          adjust(shaCurrent, key, -count);
        lastFiles.delete(change.path);
      }
      if (change.lines === null) continue;

      const ext = splitExtension(change.path)[1];
      const dir = topDirectory(change.path);
      extKeys.add(ext);
      dirKeys.add(dir);

      const cohort = new Map<string, number>();
      const author = new Map<string, number>();
      const domain = new Map<string, number>();
      const sha = new Map<string, number>();
      const categorySha =
        categoryOrigins === undefined ? undefined : new Map<string, number>();
      let total = 0;

      for (const [oid, count] of change.lines) {
        if (count <= 0) continue;
        total += count;
        categorySha?.set(oid, count);
        const attribution = attributions.get(oid);
        if (attribution === undefined) continue;
        cohort.set(
          attribution.cohort,
          (cohort.get(attribution.cohort) ?? 0) + count,
        );
        author.set(
          attribution.author,
          (author.get(attribution.author) ?? 0) + count,
        );
        domain.set(
          attribution.domain,
          (domain.get(attribution.domain) ?? 0) + count,
        );
        sha.set(oid, (sha.get(oid) ?? 0) + count);
        seen.add(oid);
      }

      const contribution: FileContribution = {
        ext,
        dir,
        total,
        cohort,
        author,
        domain,
        sha,
        ...(categorySha === undefined ? {} : { categorySha }),
      };
      lastFiles.set(change.path, contribution);
      if (categorySha !== undefined)
        categoryOrigins?.adjust(ext, dir, categorySha, 1);

      if (total > 0) {
        adjust(extCurrent, ext, total);
        adjust(dirCurrent, dir, total);
      }
      for (const [key, count] of cohort) adjust(cohortCurrent, key, count);
      for (const [key, count] of author) adjust(authorCurrent, key, count);
      for (const [key, count] of domain) adjust(domainCurrent, key, count);
      for (const [key, count] of sha) adjust(shaCurrent, key, count);
    }

    for (const category of SERIES_CATEGORIES) {
      const values = current.get(category)!;
      const pointsByKey = series.get(category)!;
      for (const key of keys.get(category)!) {
        let points = pointsByKey.get(key);
        if (points === undefined) {
          points = Array.from({ length: ts.length - 1 }, () => 0);
          pointsByKey.set(key, points);
        }
        points.push(values.get(key) ?? 0);
      }
    }

    const seconds = epochSeconds(snapshot.commit.committedAt);
    categoryOrigins?.snapshot(seconds);
    for (const oid of seen) {
      let entries = survival.get(oid);
      if (entries === undefined) {
        entries = [];
        survival.set(oid, entries);
      }
      entries.push([seconds, shaCurrent.get(oid) ?? 0]);
    }
  }

  const buildSeries = (category: Category): Series => {
    const labels = [...keys.get(category)!].sort(compareCodePoints);
    const pointsByKey = series.get(category)!;
    return {
      y: labels.map((label) => pointsByKey.get(label) ?? []),
      ts: ts.slice(),
      labels:
        category === "cohort"
          ? labels.map((label) => `Code added in ${label}`)
          : labels,
    };
  };

  const survivalByOid: Record<string, [number, number][]> = {};
  for (const oid of [...survival.keys()].sort(compareCodePoints)) {
    survivalByOid[oid] = survival.get(oid)!;
  }

  const data = {
    authors: buildSeries("author"),
    cohorts: buildSeries("cohort"),
    domains: buildSeries("domain"),
    dirs: buildSeries("dir"),
    exts: buildSeries("ext"),
    survival: survivalByOid,
  };
  return { data, categoryOrigins: categoryOrigins?.finish() ?? [] };
}

function formatCohort(date: Date): string {
  const year = date.getUTCFullYear();
  return year >= 0 && year <= 9999
    ? String(year).padStart(4, "0")
    : String(year);
}

function formatTimestamp(date: Date): string {
  return date.toISOString().slice(0, 19);
}

function epochSeconds(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}

function splitExtension(path: string): [string, string] {
  const separator = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot > separator) {
    let index = separator + 1;
    while (index < dot) {
      if (path[index] !== ".") return [path.slice(0, dot), path.slice(dot)];
      index++;
    }
  }
  return [path, ""];
}

function topDirectory(path: string): string {
  const separator = path.indexOf("/");
  return separator < 0 ? "/" : `${path.slice(0, separator)}/`;
}

function compareCodePoints(left: string, right: string): number {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left.codePointAt(i)!;
    const b = right.codePointAt(j)!;
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
    j += b > 0xffff ? 2 : 1;
  }
  return left.length - i - (right.length - j);
}
