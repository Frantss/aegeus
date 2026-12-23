import type { Datasets } from "../analysis/datasets";
import {
  chartSeries,
  createContributorColorScale,
  halfLife,
  survivalCurve,
  type SeriesKey,
  type SurvivalPoint,
  type Theme,
  type ContributorColorScale,
} from "../charts";
import { parseTimestampMs } from "./data";

export interface ComparePeriod {
  key: string;
  label: string;
  /** Calendar months before the selected snapshot; null means the first snapshot. */
  months: number | null;
}

export const COMPARE_PERIODS: readonly ComparePeriod[] = [
  { key: "3m", label: "3 months ago", months: 3 },
  { key: "1y", label: "1 year ago", months: 12 },
  { key: "2y", label: "2 years ago", months: 24 },
  { key: "start", label: "the first snapshot", months: null },
];

export const DEFAULT_COMPARE_PERIOD = COMPARE_PERIODS[1]!;

/** Snapshot times in milliseconds; null where a timestamp cannot be parsed. */
export function snapshotTimes(stamps: readonly string[]): (number | null)[] {
  return stamps.map(parseTimestampMs);
}

/** When the period starts, or null for "the first snapshot" or an unknown time. */
function periodStart(
  times: readonly (number | null)[],
  selected: number,
  period: ComparePeriod,
): number | null {
  const end = times[selected];
  if (period.months === null || end === null || end === undefined) return null;
  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - period.months);
  return start.getTime();
}

/** The latest snapshot at or before the period's start, never after `selected`. */
export function compareIndexFor(
  times: readonly (number | null)[],
  selected: number,
  period: ComparePeriod,
): number {
  const target = periodStart(times, selected, period);
  if (target === null || selected <= 0) return 0;
  let found = 0;
  for (let index = 0; index <= selected; index++) {
    const time = times[index];
    if (time !== null && time !== undefined && time <= target) found = index;
  }
  return found;
}

/** Whether the history reaches back to the period's start. */
export function periodInHistory(
  times: readonly (number | null)[],
  selected: number,
  period: ComparePeriod,
): boolean {
  if (period.months === null) return true;
  const target = periodStart(times, selected, period);
  const first = times[0];
  return (
    target !== null && first !== null && first !== undefined && first <= target
  );
}

/** Where a snapshot sits on the time axis, from 0 to 1, as renderChart places it. */
export function timeFraction(
  times: readonly (number | null)[],
  index: number,
): number {
  const length = times.length;
  if (length <= 1) return 0.5;
  const first = times[0];
  const last = times[length - 1];
  if (
    first !== null &&
    first !== undefined &&
    last !== null &&
    last !== undefined &&
    last > first &&
    times.every((time) => time !== null)
  ) {
    return ((times[index] ?? first) - first) / (last - first);
  }
  return index / (length - 1);
}

/** The snapshot nearest to a point on the time axis. */
export function indexAtFraction(
  times: readonly (number | null)[],
  fraction: number,
): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < times.length; index++) {
    const distance = Math.abs(timeFraction(times, index) - fraction);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

/**
 * The snapshot a slider key moves to, or null for keys a slider ignores.
 * Page keys jump a tenth of the history.
 */
export function snapshotForKey(
  key: string,
  index: number,
  last: number,
): number | null {
  const page = Math.max(1, Math.round(last / 10));
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowDown: -1,
    ArrowRight: 1,
    ArrowUp: 1,
    PageDown: -page,
    PageUp: page,
  };
  let next: number;
  if (key in steps) next = index + steps[key]!;
  else if (key === "Home") next = 0;
  else if (key === "End") next = last;
  else return null;
  return Math.min(last, Math.max(0, next));
}

export function totalLinesAt(data: Datasets, index: number): number {
  return data.authors.y.reduce((sum, row) => sum + (row[index] ?? 0), 0);
}

export function activeAuthorsAt(data: Datasets, index: number): number {
  return data.authors.y.filter((row) => (row[index] ?? 0) > 0).length;
}

export const ACTIVE_AUTHORS_LABEL = "Active authors";

/**
 * Active authors per snapshot as a one-series dataset, so the chart renderer
 * can draw it like any other series.
 */
export function activeAuthorsHistory(data: Datasets): Datasets {
  const timeline = data.authors.ts;
  const empty = { labels: [], y: [], ts: timeline };
  return {
    authors: {
      labels: [ACTIVE_AUTHORS_LABEL],
      y: [timeline.map((_, index) => activeAuthorsAt(data, index))],
      ts: timeline,
    },
    cohorts: empty,
    domains: empty,
    dirs: empty,
    exts: empty,
    survival: {},
  };
}

/** Change from `before` to `now` in percent, or null when `before` is zero. */
export function percentChange(now: number, before: number): number | null {
  if (!(before > 0)) return null;
  return ((now - before) / before) * 100;
}

/** Evenly spaced values for a sparkline. */
export function sampleSeries(
  length: number,
  valueAt: (index: number) => number,
  points = 48,
): number[] {
  if (length <= 0) return [];
  const count = Math.min(length, points);
  if (count === 1) return [valueAt(length - 1)];
  return Array.from({ length: count }, (_, position) =>
    valueAt(Math.round((position * (length - 1)) / (count - 1))),
  );
}

export interface RecentShare {
  year: number;
  /** Percent of lines at the snapshot that were added in `year`. */
  percent: number;
}

/** The share of lines written in the calendar year of the snapshot. */
export function recentShare(
  data: Datasets,
  index: number,
  time: number | null,
): RecentShare | null {
  if (time === null) return null;
  const year = new Date(time).getUTCFullYear();
  const total = totalLinesAt(data, index);
  if (!(total > 0)) return null;
  const position = data.cohorts.labels.findIndex(
    (label) => label.match(/(\d{4})$/)?.[1] === String(year),
  );
  const value = position < 0 ? 0 : (data.cohorts.y[position]?.[index] ?? 0);
  return { year, percent: (value / total) * 100 };
}

export function sortedCurve(data: Datasets): SurvivalPoint[] {
  return [...survivalCurve(data.survival)].sort(
    (left, right) => left.years - right.years,
  );
}

/** The share of lines still present after `years`, or null past the end of the curve. */
export function survivalAt(
  curve: readonly SurvivalPoint[],
  years: number,
): number | null {
  return curve.find((point) => point.years >= years)?.percent ?? null;
}

/**
 * The share still present after `years`, read off the curve between its
 * points, or null outside the curve.
 */
export function survivalPercentAt(
  curve: readonly SurvivalPoint[],
  years: number,
): number | null {
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (first === undefined || last === undefined) return null;
  if (years < first.years || years > last.years) return null;
  const after = curve.findIndex((point) => point.years >= years);
  const right = curve[after]!;
  const left = curve[after - 1];
  if (left === undefined || right.years === left.years) return right.percent;
  const fraction = (years - left.years) / (right.years - left.years);
  return left.percent + (right.percent - left.percent) * fraction;
}

export { halfLife };

export interface BreakdownRow {
  label: string;
  color: string;
  value: number;
  before: number;
  /** Percent of all lines at the selected snapshot. */
  share: number;
}

export interface Breakdown {
  rows: BreakdownRow[];
  total: number;
  totalBefore: number;
}

/**
 * Every series at the selected snapshot, largest first, with its value at the
 * comparison snapshot. Colors match the main chart; series it merges into
 * "Other" get the Other color.
 */
export function breakdown(
  data: Datasets,
  key: SeriesKey,
  theme: Theme,
  selected: number,
  compare: number,
  contributorColors?: ContributorColorScale,
): Breakdown {
  const colors = new Map(
    chartSeries(data, key, theme, contributorColors).map((entry) => [
      entry.label,
      entry.color,
    ]),
  );
  const source = data[key];
  const authorColors =
    key === "authors"
      ? (contributorColors ?? createContributorColorScale(source.labels, theme))
      : undefined;
  const rows = source.labels.map((label, position) => ({
    label: shortLabel(key, label),
    color: authorColors?.(label) ?? colors.get(label) ?? theme.chart.other,
    value: source.y[position]?.[selected] ?? 0,
    before: source.y[position]?.[compare] ?? 0,
    share: 0,
  }));
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const totalBefore = rows.reduce((sum, row) => sum + row.before, 0);
  for (const row of rows) row.share = total > 0 ? (row.value / total) * 100 : 0;
  rows.sort(
    (left, right) =>
      right.value - left.value ||
      right.before - left.before ||
      left.label.localeCompare(right.label),
  );
  return { rows, total, totalBefore };
}

/** The first `limit - 1` rows and one "Other" row for the rest, dropping empty rows. */
export function topRows(
  rows: readonly BreakdownRow[],
  limit: number,
  otherColor: string,
): BreakdownRow[] {
  const present = rows.filter((row) => row.value > 0 || row.before > 0);
  if (present.length <= limit) return present;
  const head = present.slice(0, limit - 1);
  const rest = present.slice(limit - 1);
  return [
    ...head,
    {
      label: `${rest.length} more`,
      color: otherColor,
      value: rest.reduce((sum, row) => sum + row.value, 0),
      before: rest.reduce((sum, row) => sum + row.before, 0),
      share: rest.reduce((sum, row) => sum + row.share, 0),
    },
  ];
}

/** Labels as the dashboard shows them: "2024" rather than "Code added in 2024". */
export function shortLabel(key: SeriesKey, label: string): string {
  if (key === "cohorts") return label.replace(/^Code added in /, "");
  if (key === "exts" && label === "") return "No extension";
  if (label === "") return "Unnamed";
  return label;
}

export function repositoryName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).pop() ?? "";
  return name === "" ? "Unnamed repository" : name;
}
