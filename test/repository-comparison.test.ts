import { describe, expect, test } from "vite-plus/test";
import type { RepositoryReport } from "../src/analysis/dashboard-contracts";
import {
  comparisonSeries,
  comparisonSampleKey,
  findComparisonSample,
  segments,
  selectionDifferences,
} from "../src/web/repository-comparison-data";

function report(
  id: string,
  dates: string[],
  rows: number[][],
): RepositoryReport {
  const series = {
    ts: dates,
    y: rows,
    labels: rows.map((_, index) => `${index}`),
  };
  return {
    id,
    label: id,
    selection: {
      ref: "main",
      intervalSeconds: 1,
      include: [],
      exclude: [],
      allFiles: false,
      ignoreWhitespace: false,
      shallow: false,
    },
    data: {
      exts: series,
      authors: series,
      dirs: series,
      cohorts: series,
      domains: series,
      survival: {},
    },
  };
}

describe("repository comparison", () => {
  test("identifies duplicate timestamps by repository, metric and original sample index", () => {
    const a = report("a:1", ["2020-01-01", "2020-01-01"], [[3, 7]]);
    const b = report("a", ["2023-01-01", "2023-01-01"], [[9, 11]]);
    const series = [a, b].map((r) => comparisonSeries(r, "lines", "calendar"));
    const first = series[0]!.samples[0]!;
    const second = series[0]!.samples[1]!;
    const key = comparisonSampleKey(a.id, "lines", second);
    expect(key).not.toBe(comparisonSampleKey(a.id, "lines", first));
    expect(findComparisonSample(series, "lines", key)?.sample.value).toBe(7);
    expect(findComparisonSample(series.slice(1), "lines", key)).toBeNull();
    expect(findComparisonSample(series, "authors", key)).toBeNull();
    const changed = report(a.id, ["2020-01-01", "2020-02-01"], [[3, 7]]);
    expect(
      findComparisonSample(
        [comparisonSeries(changed, "lines", "calendar")],
        "lines",
        key,
      ),
    ).toBeNull();
    const shortened = report(a.id, ["2020-01-01"], [[3]]);
    expect(
      findComparisonSample(
        [comparisonSeries(shortened, "lines", "calendar")],
        "lines",
        key,
      ),
    ).toBeNull();
    expect(
      findComparisonSample(
        [comparisonSeries(a, "lines", "elapsed")],
        "lines",
        key,
      )?.sample.value,
    ).toBe(7);
  });
  test("aligns independently and preserves actual dates", () => {
    const a = report(
      "a",
      ["2020-01-01T00:00:00", "2020-01-11T00:00:00"],
      [[1, 2]],
    );
    const b = report(
      "b",
      ["2023-01-01T00:00:00", "2023-01-06T00:00:00"],
      [[4, 5]],
    );
    expect(
      comparisonSeries(a, "lines", "elapsed").samples.map((s) => s.x),
    ).toEqual([0, 10]);
    expect(
      comparisonSeries(b, "lines", "elapsed").samples.map((s) => s.x),
    ).toEqual([0, 5]);
    expect(comparisonSeries(a, "lines", "calendar").samples[0]?.time).toBe(
      Date.parse("2020-01-01T00:00:00Z"),
    );
    expect(comparisonSeries(b, "lines", "calendar").samples[0]?.date).toBe(
      "2023-01-01T00:00:00",
    );
  });
  test("uses observed per-repository peaks and leaves large gaps", () => {
    const a = report(
      "a",
      ["2020-01-01", "2020-01-03", "2020-05-01"],
      [
        [0, 8, 2],
        [0, 2, 1],
      ],
    );
    const result = comparisonSeries(a, "lines", "calendar");
    expect(result.peak).toBe(10);
    expect(segments(result.samples).map((segment) => segment.length)).toEqual([
      2, 1,
    ]);
    expect(
      comparisonSeries(a, "authors", "elapsed").samples.map((s) => s.value),
    ).toEqual([0, 2, 2]);
    expect(
      comparisonSeries(
        report("zero", ["2020-01-01"], [[0]]),
        "lines",
        "elapsed",
      ).peak,
    ).toBe(0);
    expect(
      comparisonSeries(report("empty", [], []), "lines", "elapsed").peak,
    ).toBeNull();
  });
  test("does not invent missing values and flags option differences", () => {
    const a = report("a", ["2020-01-01", "2020-01-02"], [[1]]);
    expect(comparisonSeries(a, "lines", "calendar").samples).toHaveLength(1);
    const b = {
      ...a,
      selection: { ...a.selection, shallow: true, ignoreWhitespace: true },
    };
    expect(selectionDifferences([a, b])).toEqual([
      "ignoreWhitespace",
      "shallow",
    ]);
  });
});
