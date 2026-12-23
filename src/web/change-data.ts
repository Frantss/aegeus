import type { MonthlyChanges } from "../analysis/dashboard-contracts";
import type { Datasets } from "../analysis/datasets";

export function completeMonths(
  monthly: MonthlyChanges | undefined,
  cutoff: number,
) {
  return (monthly?.months ?? [])
    .filter((row) => {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.monthUtc)) return false;
      const [year, month] = row.monthUtc.split("-").map(Number);
      return Date.UTC(year!, month!, 1) / 1000 <= cutoff;
    })
    .slice()
    .sort((a, b) => a.monthUtc.localeCompare(b.monthUtc));
}

export interface TurnoverInterval {
  start: number;
  end: number;
  previous: number;
  current: number;
  loss: number;
  gain: number;
  percent: number | null;
}

export type TurnoverGranularity = "month-end" | "snapshot";

export function turnoverIntervals(
  data: Datasets,
  cutoff: number,
  granularity: TurnoverGranularity = "month-end",
): TurnoverInterval[] {
  const origins = Object.values(data.survival)
    .map((entries) => {
      const points = new Map(entries);
      return { points, first: Math.min(...entries.map(([time]) => time)) };
    })
    .filter((origin) => origin.points.size > 0);
  if (origins.length === 0) return [];
  const times = [
    ...new Set(
      data.cohorts.ts
        .map(
          (stamp) =>
            Date.parse(stamp.endsWith("Z") ? stamp : `${stamp}Z`) / 1000,
        )
        .filter((time) => Number.isFinite(time) && time <= cutoff),
    ),
  ].sort((a, b) => a - b);
  const months = new Map<string, number>();
  for (const time of times)
    months.set(new Date(time * 1000).toISOString().slice(0, 7), time);
  const selectedTimes =
    granularity === "month-end" ? [...months.values()] : times;
  const snapshots = selectedTimes.map((time) => {
    const values = origins.map(({ points, first }) =>
      time < first ? 0 : points.get(time),
    );
    return { time, values };
  });
  const result: TurnoverInterval[] = [];
  for (let i = 1; i < snapshots.length; i++) {
    const before = snapshots[i - 1]!;
    const after = snapshots[i]!;
    if (
      before.values.some((value) => value === undefined) ||
      after.values.some((value) => value === undefined)
    )
      continue;
    let previous = 0,
      current = 0,
      loss = 0,
      gain = 0;
    for (let j = 0; j < origins.length; j++) {
      const a = before.values[j]!;
      const b = after.values[j]!;
      previous += a;
      current += b;
      loss += Math.max(0, a - b);
      gain += Math.max(0, b - a);
    }
    result.push({
      start: before.time,
      end: after.time,
      previous,
      current,
      loss,
      gain,
      percent: previous > 0 ? (loss / previous) * 100 : null,
    });
  }
  return result;
}
