import type { Commit } from "../git";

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

type FileContribution = Map<Category, Map<string, number>>;

export async function buildDatasets(history: History): Promise<Datasets> {
  const attributions = new Map<string, Attribution>();
  const current = new Map<Category, Map<string, number>>();
  const keys = new Map<Category, Set<string>>();
  const series = new Map<Category, Map<string, number[]>>();
  for (const category of CATEGORIES) {
    current.set(category, new Map());
    keys.set(category, new Set());
    series.set(category, new Map());
  }

  for (const [oid, commit] of history.commits) {
    const attribution = {
      cohort: formatCohort(commit.committedAt),
      author: commit.author.name,
      domain: domainOf(commit.author.email),
    };
    attributions.set(oid, attribution);
    keys.get("cohort")!.add(attribution.cohort);
    keys.get("author")!.add(attribution.author);
    keys.get("domain")!.add(attribution.domain);
  }

  const ts: string[] = [];
  const lastFiles = new Map<string, FileContribution>();
  const seen = new Set<string>();
  const survival = new Map<string, [number, number][]>();

  const adjust = (category: Category, key: string, delta: number) => {
    const values = current.get(category)!;
    const value = (values.get(key) ?? 0) + delta;
    if (value === 0) values.delete(key);
    else values.set(key, value);
  };

  const contribute = (
    contribution: FileContribution,
    category: Category,
    key: string,
    count: number,
  ) => {
    let values = contribution.get(category);
    if (!values) {
      values = new Map();
      contribution.set(category, values);
    }
    values.set(key, (values.get(key) ?? 0) + count);
  };

  for await (const snapshot of history.snapshots) {
    ts.push(formatTimestamp(snapshot.commit.committedAt));

    for (const change of snapshot.changes) {
      const previous = lastFiles.get(change.path);
      if (previous) {
        for (const [category, values] of previous) {
          for (const [key, count] of values) adjust(category, key, -count);
        }
        lastFiles.delete(change.path);
      }
      if (change.lines === null) continue;

      const ext = splitExtension(change.path)[1];
      const dir = topDirectory(change.path);
      keys.get("ext")!.add(ext);
      keys.get("dir")!.add(dir);

      const contribution: FileContribution = new Map();
      for (const [oid, count] of change.lines) {
        if (count <= 0) continue;
        contribute(contribution, "ext", ext, count);
        contribute(contribution, "dir", dir, count);
        const attribution = attributions.get(oid);
        if (!attribution) continue;
        contribute(contribution, "cohort", attribution.cohort, count);
        contribute(contribution, "author", attribution.author, count);
        contribute(contribution, "domain", attribution.domain, count);
        contribute(contribution, "sha", oid, count);
        seen.add(oid);
      }
      lastFiles.set(change.path, contribution);
      for (const [category, values] of contribution) {
        for (const [key, count] of values) adjust(category, key, count);
      }
    }

    for (const category of SERIES_CATEGORIES) {
      const values = current.get(category)!;
      const pointsByKey = series.get(category)!;
      for (const key of keys.get(category)!) {
        let points = pointsByKey.get(key);
        if (!points) {
          points = new Array(ts.length - 1).fill(0);
          pointsByKey.set(key, points);
        }
        points.push(values.get(key) ?? 0);
      }
    }

    const seconds = epochSeconds(snapshot.commit.committedAt);
    for (const oid of seen) {
      let history = survival.get(oid);
      if (!history) {
        history = [];
        survival.set(oid, history);
      }
      history.push([seconds, current.get("sha")!.get(oid) ?? 0]);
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

  return {
    authors: buildSeries("author"),
    cohorts: buildSeries("cohort"),
    domains: buildSeries("domain"),
    dirs: buildSeries("dir"),
    exts: buildSeries("ext"),
    survival: survivalByOid,
  };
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
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = a[index].codePointAt(0)! - b[index].codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}
