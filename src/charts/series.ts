import type { Datasets } from "../analysis/datasets";

export interface ChartSeries {
  label: string;
  color: string;
  values: number[];
}

export interface SurvivalPoint {
  years: number;
  percent: number;
}

const PALETTE = [
  "#087f73",
  "#0072b2",
  "#d55e00",
  "#cc79a7",
  "#e69f00",
  "#56b4e9",
  "#6a3d9a",
  "#4b5563",
  "#8c6d31",
  "#b15928",
] as const;

const OTHER_COLOR = "#64748b";
const OTHER_LABEL = "Other";
const MAX_VISIBLE_SERIES = 8;
const SECONDS_PER_YEAR = 365.25 * 24 * 60 * 60;

const seriesCache = new WeakMap<Datasets, Map<string, ChartSeries[]>>();
const curveCache = new WeakMap<object, SurvivalPoint[]>();

function colorForRank(rank: number): string {
  const base = PALETTE[rank % PALETTE.length]!;
  const cycle = Math.floor(rank / PALETTE.length);
  return cycle === 0 ? base : darken(base, Math.min(0.42, 0.13 * cycle));
}

export function chartSeries(
  data: Datasets,
  key: keyof Datasets,
): ChartSeries[] {
  if (key === "survival") return [];

  let cachedByKey = seriesCache.get(data);
  if (cachedByKey === undefined) {
    cachedByKey = new Map();
    seriesCache.set(data, cachedByKey);
  }
  const cached = cachedByKey.get(key);
  if (cached !== undefined) return cached;

  const series = data[key];
  if (series === undefined || !Array.isArray(series.ts)) {
    cachedByKey.set(key, []);
    return [];
  }

  const length = series.ts.length;
  const entries = series.labels.map((label, index) => {
    const values = padValues(series.y[index] ?? [], length);
    return { label, values, total: sum(values) };
  });
  entries.sort(
    (left, right) =>
      right.total - left.total || compareLabels(left.label, right.label),
  );

  const visible = entries
    .filter((entry) => entry.total > 0)
    .slice(0, MAX_VISIBLE_SERIES);
  const rest = entries
    .filter((entry) => entry.total > 0)
    .slice(MAX_VISIBLE_SERIES);
  const result: ChartSeries[] = visible.map((entry, rank) => ({
    label: entry.label,
    color: entry.label === OTHER_LABEL ? OTHER_COLOR : colorForRank(rank),
    values: entry.values,
  }));
  if (rest.length > 0) {
    const other = result.find((entry) => entry.label === OTHER_LABEL);
    if (other === undefined) {
      result.push({
        label: OTHER_LABEL,
        color: OTHER_COLOR,
        values: sumColumns(
          rest.map((entry) => entry.values),
          length,
        ),
      });
    } else {
      other.values = sumColumns(
        [other.values, ...rest.map((entry) => entry.values)],
        length,
      );
    }
  }

  cachedByKey.set(key, result);
  return result;
}

export function survivalCurve(data: Datasets["survival"]): SurvivalPoint[] {
  const cached = curveCache.get(data);
  if (cached !== undefined) return cached;

  const deltas = new Map<number, [number, number]>();
  let total = 0;
  for (const history of Object.values(data)) {
    if (history.length === 0) continue;
    const [start, original] = history[0]!;
    total += original;
    let last = original;
    for (let index = 1; index < history.length; index++) {
      const [time, count] = history[index]!;
      addDelta(deltas, time - start, count - last, 0);
      last = count;
    }
    const [end] = history[history.length - 1]!;
    addDelta(deltas, end - start, -last, -original);
  }

  const points: SurvivalPoint[] = [];
  if (total <= 0) {
    curveCache.set(data, points);
    return points;
  }

  let probability = 1;
  const times = [...deltas.keys()].sort((left, right) => left - right);
  for (const time of times) {
    const [deltaK, deltaN] = deltas.get(time)!;
    points.push({
      years: time / SECONDS_PER_YEAR,
      percent: 100 * probability,
    });
    probability *= 1 + deltaK / total;
    total += deltaN;
    if (total <= 0 || probability < 0.05) break;
  }

  curveCache.set(data, points);
  return points;
}

export function downsampleCurve(
  points: readonly SurvivalPoint[],
  maxPoints: number,
): SurvivalPoint[] {
  if (points.length <= maxPoints || maxPoints < 4) return [...points];

  const first = points[0]!;
  const last = points[points.length - 1]!;
  const interior = points.slice(1, -1);
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const result: SurvivalPoint[] = [first];
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = Math.floor((bucket * interior.length) / buckets);
    const end = Math.floor(((bucket + 1) * interior.length) / buckets);
    if (end <= start) continue;
    let low = start;
    let high = start;
    for (let index = start + 1; index < end; index++) {
      if (interior[index]!.percent < interior[low]!.percent) low = index;
      if (interior[index]!.percent > interior[high]!.percent) high = index;
    }
    if (low <= high) {
      result.push(interior[low]!, interior[high]!);
    } else {
      result.push(interior[high]!, interior[low]!);
    }
  }
  result.push(last);
  return result;
}

export function sampleIndices(length: number, maxPoints: number): number[] {
  if (length <= maxPoints) {
    return Array.from({ length }, (_, index) => index);
  }
  const indices: number[] = [];
  const step = (length - 1) / (maxPoints - 1);
  for (let point = 0; point < maxPoints; point++) {
    indices.push(Math.round(point * step));
  }
  return indices;
}

function addDelta(
  deltas: Map<number, [number, number]>,
  time: number,
  deltaK: number,
  deltaN: number,
) {
  const current = deltas.get(time);
  if (current === undefined) deltas.set(time, [deltaK, deltaN]);
  else {
    current[0] += deltaK;
    current[1] += deltaN;
  }
}

function padValues(values: readonly number[], length: number): number[] {
  const result = new Array<number>(length);
  for (let index = 0; index < length; index++) {
    const value = values[index];
    result[index] = Number.isFinite(value) ? Math.max(0, value!) : 0;
  }
  return result;
}

function sum(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function sumColumns(
  columns: readonly (readonly number[])[],
  length: number,
): number[] {
  const result = new Array<number>(length).fill(0);
  for (const column of columns) {
    for (let index = 0; index < length; index++) {
      result[index]! += column[index] ?? 0;
    }
  }
  return result;
}

function compareLabels(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const difference = a[index]!.codePointAt(0)! - b[index]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

function darken(hex: string, amount: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const factor = 1 - amount;
  const red = Math.round(((value >> 16) & 0xff) * factor);
  const green = Math.round(((value >> 8) & 0xff) * factor);
  const blue = Math.round((value & 0xff) * factor);
  return `#${((red << 16) | (green << 8) | blue).toString(16).padStart(6, "0")}`;
}
