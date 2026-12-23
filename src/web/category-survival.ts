import type {
  CategoryOrigins,
  OriginHistory,
} from "../analysis/dashboard-contracts";
import { type SurvivalPoint } from "../charts";

const SECONDS_PER_YEAR = 365.25 * 24 * 60 * 60;

export function observedSurvivalCurve(
  histories: OriginHistory,
): SurvivalPoint[] {
  const events = new Map<number, { change: number; censored: number }>();
  let remaining = 0;
  for (const history of Object.values(histories)) {
    if (history.length === 0) continue;
    const [start, initial] = history[0]!;
    remaining += initial;
    let previous = initial;
    for (const [time, count] of history.slice(1)) {
      const age = time - start;
      const event = events.get(age) ?? { change: 0, censored: 0 };
      event.change += count - previous;
      events.set(age, event);
      previous = count;
    }
    const age = history[history.length - 1]![0] - start;
    const event = events.get(age) ?? { change: 0, censored: 0 };
    event.censored += previous;
    events.set(age, event);
  }
  if (remaining <= 0) return [];
  const points: SurvivalPoint[] = [{ years: 0, percent: 100 }];
  let estimate = 100;
  for (const [age, event] of [...events].sort(([a], [b]) => a - b)) {
    estimate *= (remaining + event.change) / remaining;
    remaining += event.change - event.censored;
    const point = { years: age / SECONDS_PER_YEAR, percent: estimate };
    if (age === 0) points[0] = point;
    else points.push(point);
    if (remaining <= 0) break;
  }
  return points;
}

export interface CategoryCurve {
  label: string;
  denominator: number;
  origins: number;
  points: SurvivalPoint[];
}

export function categoryCurves(group: CategoryOrigins): CategoryCurve[] {
  return group.categories.map(({ label, histories }) => {
    const entries = Object.values(histories).filter(
      (history) => history.length > 0,
    );
    return {
      label,
      denominator: entries.reduce((sum, history) => sum + history[0]![1], 0),
      origins: entries.filter((history) => history[0]![1] > 0).length,
      points: observedSurvivalCurve(histories),
    };
  });
}

export function commonAge(
  curves: readonly CategoryCurve[],
): [number, number] | null {
  if (curves.length === 0 || curves.some(({ points }) => points.length < 2))
    return null;
  const start = Math.max(...curves.map(({ points }) => points[0]!.years));
  const end = Math.min(
    ...curves.map(({ points }) => points[points.length - 1]!.years),
  );
  return end > start ? [start, end] : null;
}

export function firstCrossing(points: readonly SurvivalPoint[]): number | null {
  return points.find((point) => point.percent <= 50)?.years ?? null;
}

export function chartMaximum(curves: readonly CategoryCurve[]): number {
  return Math.max(
    100,
    Math.ceil(
      Math.max(
        0,
        ...curves.flatMap((curve) =>
          curve.points.map((point) => point.percent),
        ),
      ) / 25,
    ) * 25,
  );
}

export function curveAt(
  points: readonly SurvivalPoint[],
  years: number,
): number | null {
  return sampleAt(points, years)?.percent ?? null;
}

export function sampleAt(
  points: readonly SurvivalPoint[],
  years: number,
): SurvivalPoint | null {
  if (
    points.length === 0 ||
    years < points[0]!.years ||
    years > points[points.length - 1]!.years
  )
    return null;
  for (let index = points.length - 1; index >= 0; index--) {
    if (points[index]!.years <= years) return points[index]!;
  }
  return null;
}

export function stepPoints(
  points: readonly SurvivalPoint[],
  start: number,
  end: number,
): SurvivalPoint[] {
  const first = sampleAt(points, start);
  const last = sampleAt(points, end);
  if (!first || !last || end < start) return [];
  const result = [{ years: start, percent: first.percent }];
  for (const point of points) {
    if (point.years <= start || point.years > end) continue;
    result.push(
      { years: point.years, percent: result[result.length - 1]!.percent },
      point,
    );
  }
  if (result[result.length - 1]!.years < end)
    result.push({ years: end, percent: last.percent });
  return result;
}
