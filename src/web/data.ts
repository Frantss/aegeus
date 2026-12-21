import type { Datasets, Series } from "../analysis/datasets";
import { chartSeries, survivalCurve } from "../charts";

export type ChartKey = keyof Datasets;
type SeriesChartKey = Exclude<ChartKey, "survival">;

export interface ChartTab {
  key: ChartKey;
  label: string;
  question: string;
  detail: string;
  normalized: boolean;
}

export const CHART_TABS: readonly ChartTab[] = [
  {
    key: "authors",
    label: "Authors",
    question: "How many lines does each author own over time?",
    detail:
      "Lines are attributed to the author of the commit that last changed them.",
    normalized: true,
  },
  {
    key: "cohorts",
    label: "Cohorts",
    question: "How much code from each year is still in the repository?",
    detail:
      "Each cohort groups lines by the year of the commit that last changed them.",
    normalized: true,
  },
  {
    key: "domains",
    label: "Domains",
    question: "How many lines come from each email domain?",
    detail: "Domains come from the email address of the attributed author.",
    normalized: true,
  },
  {
    key: "dirs",
    label: "Directories",
    question: "How do top-level directories change over time?",
    detail:
      "Directories are path prefixes before the first slash. Root files are grouped as /.",
    normalized: true,
  },
  {
    key: "exts",
    label: "Extensions",
    question: "Which file types make up the codebase?",
    detail:
      "Extensions include the dot. Files without an extension are grouped as No extension.",
    normalized: true,
  },
  {
    key: "survival",
    label: "Survival",
    question: "What share of code survives after it is written?",
    detail:
      "Each point shows the share of lines from analyzed commits that are still present after a number of years.",
    normalized: false,
  },
];

export function tabFor(key: ChartKey): ChartTab {
  return CHART_TABS.find((tab) => tab.key === key) ?? CHART_TABS[0]!;
}

export interface BootPayload {
  data: Datasets | null;
  repository: string;
  ref: string;
}

type BootResult =
  { ok: true; payload: BootPayload } | { ok: false; message: string };

export function parseBootPayload(raw: string | null): BootResult {
  if (raw === null || raw.trim() === "") {
    return {
      ok: false,
      message: "This page has no embedded report data.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      message: "The embedded report data is not valid JSON.",
    };
  }
  if (!isRecord(parsed) || !("data" in parsed)) {
    return {
      ok: false,
      message: "The embedded report data is missing required fields.",
    };
  }
  const data = parsed["data"];
  if (data !== null && !isDatasets(data)) {
    return {
      ok: false,
      message: "The embedded report data has an unexpected shape.",
    };
  }
  const repository = parsed["repository"];
  const ref = parsed["ref"];
  return {
    ok: true,
    payload: {
      data: data as Datasets | null,
      repository: typeof repository === "string" ? repository : "",
      ref: typeof ref === "string" ? ref : "",
    },
  };
}

const SERIES_KEYS: readonly SeriesChartKey[] = [
  "authors",
  "cohorts",
  "domains",
  "dirs",
  "exts",
];

export function isDatasets(value: unknown): value is Datasets {
  if (!isRecord(value)) return false;
  for (const key of SERIES_KEYS) {
    if (!isSeries(value[key])) return false;
  }
  return isSurvival(value["survival"]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSeries(value: unknown): value is Series {
  if (!isRecord(value)) return false;
  const y = value["y"];
  const ts = value["ts"];
  const labels = value["labels"];
  return (
    Array.isArray(y) &&
    y.every(
      (row) =>
        Array.isArray(row) &&
        row.every(
          (entry) => typeof entry === "number" && Number.isFinite(entry),
        ),
    ) &&
    Array.isArray(ts) &&
    ts.every((entry) => typeof entry === "string") &&
    Array.isArray(labels) &&
    labels.every((entry) => typeof entry === "string")
  );
}

function isSurvival(value: unknown): value is Datasets["survival"] {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (history) =>
      Array.isArray(history) &&
      history.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === "number" &&
          Number.isFinite(entry[0]) &&
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1]),
      ),
  );
}

export function timelineOf(data: Datasets): string[] {
  for (const key of SERIES_KEYS) {
    const ts = data[key].ts;
    if (ts.length > 0) return ts;
  }
  return data.exts.ts;
}

export function chartHasData(data: Datasets, key: ChartKey): boolean {
  if (key === "survival") return sortedSurvivalCurve(data).length > 0;
  if (timelineOf(data).length === 0) return false;
  return chartSeries(data, key).some((row) =>
    row.values.some((value) => value > 0),
  );
}

export function sortedSurvivalCurve(data: Datasets): SurvivalPoint[] {
  return [...survivalCurve(data.survival)].sort(
    (left, right) => left.years - right.years,
  );
}

export interface SurvivalPoint {
  years: number;
  percent: number;
}

export function seriesLabel(key: ChartKey, label: string): string {
  if (key === "exts" && label === "") return "No extension";
  if (label === "") return "Unnamed series";
  return label;
}

function compareLabels(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function latestValue(values: readonly number[]): number {
  const value = values[values.length - 1];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function valueAt(values: readonly number[], index: number): number {
  const value = values[index];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function totalLatestLines(data: Datasets): number {
  return chartSeries(data, "exts").reduce(
    (sum, row) => sum + latestValue(row.values),
    0,
  );
}

export interface Stat {
  label: string;
  value: number;
  primary: boolean;
}

export function buildStats(data: Datasets): Stat[] {
  return [
    {
      label: "Lines at latest snapshot",
      value: totalLatestLines(data),
      primary: true,
    },
    {
      label: "Authors",
      value: data.authors.labels.length,
      primary: false,
    },
    {
      label: "Snapshots",
      value: timelineOf(data).length,
      primary: false,
    },
    {
      label: "Directories",
      value: data.dirs.labels.length,
      primary: false,
    },
    {
      label: "Extensions",
      value: data.exts.labels.length,
      primary: false,
    },
  ];
}

const countFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const percentFormatter = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return countFormatter.format(Math.round(value));
}

export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "0.0%";
  return `${percentFormatter.format(percent)}%`;
}

function sharePercent(value: number, total: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0)
    return 0;
  return (value / total) * 100;
}

export function formatSigned(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.5) return "0";
  const rounded = Math.round(value);
  return rounded > 0
    ? `+${countFormatter.format(rounded)}`
    : `\u2212${countFormatter.format(-rounded)}`;
}

const yearFormatters = [1, 2, 3, 4].map(
  (digits) => new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }),
);

export function formatYears(years: number): string {
  if (!Number.isFinite(years) || years <= 0) return "0 years";
  const decimals = years >= 1 ? 1 : years >= 0.1 ? 2 : years >= 0.01 ? 3 : 4;
  const rounded = Number(years.toFixed(decimals));
  const value = yearFormatters[decimals - 1]!.format(rounded);
  return `${value} ${rounded === 1 ? "year" : "years"}`;
}

export function parseTimestampMs(timestamp: string): number | null {
  const normalized = /[zZ]$|[+-]\d\d:?\d\d$/.test(timestamp)
    ? timestamp
    : `${timestamp}Z`;
  const milliseconds = Date.parse(normalized);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

export function formatDate(timestamp: string | undefined): string {
  if (timestamp === undefined || timestamp === "") return "Unknown date";
  const milliseconds = parseTimestampMs(timestamp);
  return milliseconds === null
    ? timestamp
    : dateFormatter.format(new Date(milliseconds));
}

export function formatDateTime(timestamp: string | undefined): string {
  if (timestamp === undefined || timestamp === "") return "Unknown time";
  const milliseconds = parseTimestampMs(timestamp);
  return milliseconds === null
    ? timestamp
    : `${dateTimeFormatter.format(new Date(milliseconds))} UTC`;
}

export function clampIndex(index: number, length: number): number {
  if (!Number.isFinite(index) || length <= 0) return 0;
  return Math.min(Math.max(Math.round(index), 0), length - 1);
}

export function indexFromFraction(fraction: number, length: number): number {
  if (length <= 1 || !Number.isFinite(fraction)) return 0;
  const clamped = Math.min(1, Math.max(0, fraction));
  return clampIndex(Math.round(clamped * (length - 1)), length);
}

export function nearestTimelineIndex(
  times: readonly (number | null)[],
  target: number,
): number {
  if (times.length === 0) return 0;
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const value = times[middle] ?? Number.NEGATIVE_INFINITY;
    if (value < target) low = middle + 1;
    else high = middle;
  }
  const upper = low;
  const lower = Math.max(0, upper - 1);
  const upperValue = times[upper];
  const lowerValue = times[lower];
  if (upperValue === undefined || upperValue === null) return lower;
  if (lowerValue === undefined || lowerValue === null) return upper;
  return Math.abs(lowerValue - target) <= Math.abs(upperValue - target)
    ? lower
    : upper;
}

export interface ChartGeometry {
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
}

export function chartGeometry(
  width: number,
  height: number,
  seriesCount: number,
): ChartGeometry {
  const padding = width < 480 ? 14 : 22;
  const titleSize = width < 480 ? 15 : 17;
  const inner = width - padding * 2;
  const minimumColumn = width < 480 ? 130 : 165;
  const maximumColumns = Math.max(
    1,
    Math.min(4, Math.floor(inner / minimumColumn)),
  );
  const legendColumns =
    seriesCount === 0
      ? 1
      : Math.max(
          1,
          Math.min(
            maximumColumns,
            seriesCount,
            Math.ceil(Math.sqrt(seriesCount)),
          ),
        );
  const rows = seriesCount === 0 ? 0 : Math.ceil(seriesCount / legendColumns);
  const legendHeight = rows === 0 ? 0 : rows * 20 + 6;
  const legendTop = height - padding - legendHeight;
  const plotTop = padding + titleSize + 20;
  const plotBottom = Math.max(plotTop + 60, legendTop - 28);
  return {
    plotLeft: width < 480 ? 44 : 56,
    plotRight: width - padding,
    plotTop,
    plotBottom,
  };
}

export function nearestCurveIndex(
  points: readonly SurvivalPoint[],
  years: number,
): number {
  if (points.length === 0) return 0;
  let best = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < points.length; index++) {
    const distance = Math.abs(points[index]!.years - years);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

export function defaultSurvivalIndex(points: readonly SurvivalPoint[]): number {
  return nearestCurveIndex(points, 1);
}

export interface InspectionItem {
  label: string;
  color: string | null;
  value: number;
  share: number;
}

export interface SeriesInspection {
  total: number;
  visibleCount: number;
  items: InspectionItem[];
}

export interface SeriesRow {
  label: string;
  color: string;
  values: number[];
}

export function inspectSeries(
  rows: readonly SeriesRow[],
  index: number,
  hidden: ReadonlySet<string>,
): SeriesInspection {
  const ordered = rows
    .filter((row) => !hidden.has(row.label))
    .map((row) => ({ row, value: valueAt(row.values, index) }))
    .sort(
      (left, right) =>
        right.value - left.value ||
        compareLabels(left.row.label, right.row.label),
    );
  const total = ordered.reduce((sum, entry) => sum + entry.value, 0);
  return {
    total,
    visibleCount: ordered.length,
    items: ordered.map((entry) => ({
      label: entry.row.label,
      color: entry.row.color,
      value: entry.value,
      share: sharePercent(entry.value, total),
    })),
  };
}

export interface SeriesTableRow {
  label: string;
  color: string;
  value: number;
  share: number;
  latest: number;
  change: number;
}

export interface SeriesTable {
  rows: SeriesTableRow[];
  totalValue: number;
  totalLatest: number;
  totalChange: number;
}

export function buildSeriesTable(
  rows: readonly SeriesRow[],
  index: number,
): SeriesTable {
  const totalValue = rows.reduce(
    (sum, row) => sum + valueAt(row.values, index),
    0,
  );
  const totalLatest = rows.reduce(
    (sum, row) => sum + latestValue(row.values),
    0,
  );
  const tableRows = rows
    .map((row) => {
      const value = valueAt(row.values, index);
      const latest = latestValue(row.values);
      return {
        label: row.label,
        color: row.color,
        value,
        share: sharePercent(value, totalValue),
        latest,
        change: latest - value,
      };
    })
    .sort(
      (left, right) =>
        right.value - left.value || compareLabels(left.label, right.label),
    );
  return {
    rows: tableRows,
    totalValue,
    totalLatest,
    totalChange: totalLatest - totalValue,
  };
}

export function emptyChartMessage(key: ChartKey): string {
  if (key === "survival") {
    return "No survival data is available. The analyzer records survival for lines attributed to analyzed commits.";
  }
  if (key === "exts") {
    return "No attributed lines are available for extensions in this report.";
  }
  return "No attributed lines are available for this chart in this report.";
}
