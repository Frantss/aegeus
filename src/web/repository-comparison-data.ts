import type {
  RepositoryAlignment,
  RepositoryReport,
} from "../analysis/dashboard-contracts";

export type ComparisonMetric = "lines" | "authors";
export interface ComparisonSample {
  date: string;
  time: number;
  x: number;
  value: number;
  index: number;
}
export interface ComparisonSeries {
  report: RepositoryReport;
  samples: ComparisonSample[];
  peak: number | null;
}
export const GAP_DAYS = 90;
const DAY = 86400000;

export function comparisonSampleKey(
  repositoryId: string,
  metric: ComparisonMetric,
  sample: ComparisonSample,
): string {
  return JSON.stringify([repositoryId, metric, sample.index, sample.time]);
}

export function findComparisonSample(
  series: readonly ComparisonSeries[],
  metric: ComparisonMetric,
  key: string | null,
): { entry: ComparisonSeries; sample: ComparisonSample } | null {
  if (key === null) return null;
  for (const entry of series)
    for (const sample of entry.samples)
      if (comparisonSampleKey(entry.report.id, metric, sample) === key)
        return { entry, sample };
  return null;
}

export function comparisonSeries(
  report: RepositoryReport,
  metric: ComparisonMetric,
  alignment: RepositoryAlignment,
): ComparisonSeries {
  const series = metric === "lines" ? report.data.exts : report.data.authors;
  if (!series || series.labels.length !== series.y.length)
    return { report, samples: [], peak: null };
  const samples = series.ts
    .flatMap((date, index) => {
      const time = Date.parse(
        /(?:Z|[+-]\d\d:\d\d)$/.test(date) ? date : `${date}Z`,
      );
      const values = series.y.map((row) => row[index]);
      if (
        !Number.isFinite(time) ||
        values.some(
          (value) =>
            value === undefined || !Number.isFinite(value) || value < 0,
        )
      )
        return [];
      return [
        {
          date,
          time,
          x: time,
          index,
          value:
            metric === "lines"
              ? values.reduce((sum, value) => sum + value, 0)
              : values.filter((value) => value > 0).length,
        },
      ];
    })
    .sort((a, b) => a.time - b.time);
  const first = samples[0]?.time;
  if (alignment === "elapsed" && first !== undefined)
    for (const sample of samples) sample.x = (sample.time - first) / DAY;
  return {
    report,
    samples,
    peak: samples.length
      ? Math.max(...samples.map((sample) => sample.value))
      : null,
  };
}

export function segments(
  samples: readonly ComparisonSample[],
): ComparisonSample[][] {
  const result: ComparisonSample[][] = [];
  for (const sample of samples) {
    const last = result[result.length - 1];
    if (
      !last ||
      sample.time - last[last.length - 1]!.time > GAP_DAYS * DAY ||
      Math.abs(sample.index - last[last.length - 1]!.index) !== 1
    )
      result.push([sample]);
    else last.push(sample);
  }
  return result;
}

export function selectionDifferences(
  reports: readonly RepositoryReport[],
): string[] {
  const first = reports[0]?.selection;
  if (!first) return [];
  const fields = [
    "intervalSeconds",
    "include",
    "exclude",
    "allFiles",
    "ignoreWhitespace",
    "shallow",
  ] as const;
  return fields.filter((field) =>
    reports.some(
      (report) =>
        JSON.stringify(report.selection[field]) !==
        JSON.stringify(first[field]),
    ),
  );
}
