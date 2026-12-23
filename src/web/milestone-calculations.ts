import type { Release } from "../analysis/dashboard-contracts";
import { timeFraction } from "./overview";

export function selectedSnapshotFraction(
  times: readonly (number | null)[],
  selected: number | undefined,
): number | null {
  if (
    selected === undefined ||
    !Number.isInteger(selected) ||
    selected < 0 ||
    selected >= times.length
  )
    return null;
  return timeFraction(times, selected);
}

export interface Milestone {
  threshold: number;
  index: number;
  time: number;
  total: number;
}
export interface MappedRelease {
  release: Release;
  time: number;
  index: number;
}

export function milestones(
  times: readonly (number | null)[],
  totals: readonly number[],
): Milestone[] {
  const maximum = Math.max(0, ...totals);
  if (!(maximum > 0)) return [];
  const magnitude = 10 ** Math.floor(Math.log10(maximum / 5));
  const step =
    [1, 2, 5, 10].map((n) => n * magnitude).find((n) => maximum / n <= 6) ??
    maximum;
  const result: Milestone[] = [];
  for (let threshold = step; threshold <= maximum; threshold += step) {
    const index = totals.findIndex(
      (value, i) => value >= threshold && times[i] != null,
    );
    if (index >= 0)
      result.push({
        threshold,
        index,
        time: times[index]!,
        total: totals[index]!,
      });
  }
  return result;
}

export function mapReleases(
  releases: readonly Release[],
  times: readonly (number | null)[],
): MappedRelease[] {
  if (!releases.length || !times.length) return [];
  return releases.flatMap((release) => {
    const time = Date.parse(release.tagTimeUtc ?? release.commitTimeUtc);
    if (!Number.isFinite(time)) return [];
    let index = -1,
      distance = Infinity;
    times.forEach((sample, i) => {
      if (sample !== null && Math.abs(sample - time) < distance) {
        distance = Math.abs(sample - time);
        index = i;
      }
    });
    return index < 0 ? [] : [{ release, time, index }];
  });
}
