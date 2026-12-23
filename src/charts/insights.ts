import type { Datasets } from "../analysis/datasets";
import type { SurvivalPoint } from "./series";

export type SeriesKey = Exclude<keyof Datasets, "survival">;

interface InsightSeries {
  readonly label: string;
  readonly values: readonly number[];
}

const SENTENCES: Record<
  SeriesKey,
  (label: string, share: string, scope: string) => string
> = {
  authors: (label, share, scope) => `${label} wrote ${share} of ${scope}.`,
  cohorts: (label, share, scope) => `${label} is ${share} of ${scope}.`,
  domains: (label, share, scope) => `${share} of ${scope} come from ${label}.`,
  dirs: (label, share, scope) => `${label} holds ${share} of ${scope}.`,
  exts: (label, share, scope) => `${label} files are ${share} of ${scope}.`,
};

/**
 * One sentence about the series at one snapshot: the newest cohort with lines
 * at that snapshot, or the largest series otherwise. Cohorts must be ordered oldest first.
 */
export function seriesInsight(
  key: SeriesKey,
  series: readonly InsightSeries[],
  index: number,
  scope = "current lines",
): string | null {
  const values = series.map((entry) => entry.values[index] ?? 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return null;
  let pick = 0;
  if (key === "cohorts") {
    pick = series.length - 1;
    while (
      pick > 0 &&
      (series[pick]!.label === "Other" || !(values[pick]! > 0))
    )
      pick--;
  } else {
    for (let position = 1; position < values.length; position++) {
      if (values[position]! > values[pick]!) pick = position;
    }
  }
  const share = `${Math.round((values[pick]! / total) * 100)}%`;
  return SENTENCES[key](series[pick]!.label, share, scope);
}

/** Years until half of new lines are gone, or null when the curve never gets there. */
export function halfLife(curve: readonly SurvivalPoint[]): number | null {
  return curve.find((point) => point.percent <= 50)?.years ?? null;
}

export function survivalInsight(curve: readonly SurvivalPoint[]): string {
  const half = halfLife(curve);
  if (half !== null) {
    return `Half of new lines are gone within ${formatDuration(half)}.`;
  }
  const last = curve[curve.length - 1];
  if (last === undefined) return "";
  return `${Math.round(last.percent)}% of lines are still present after ${formatDuration(last.years)}.`;
}

export function formatDuration(years: number): string {
  if (years <= 0) return "0 months";
  if (years < 1) {
    const months = Math.max(1, Math.round(years * 12));
    return `${months} ${months === 1 ? "month" : "months"}`;
  }
  const rounded = Math.round(years * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} ${rounded === 1 ? "year" : "years"}`;
}
