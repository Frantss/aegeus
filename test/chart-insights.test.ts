import { expect, test } from "vite-plus/test";
import type { Datasets, Series } from "../src/analysis/datasets";
import {
  chartPlotArea,
  formatDuration,
  halfLife,
  renderChart,
  seriesInsight,
  survivalInsight,
  survivalYearsAxis,
} from "../src/charts";

function emptySeries(): Series {
  return { y: [], ts: [], labels: [] };
}

function makeDatasets(overrides: Partial<Datasets> = {}): Datasets {
  return {
    authors: emptySeries(),
    cohorts: emptySeries(),
    domains: emptySeries(),
    dirs: emptySeries(),
    exts: emptySeries(),
    survival: {},
    ...overrides,
  };
}

const TS = ["2020-01-01T00:00:00", "2021-01-01T00:00:00"];

test("seriesInsight names the largest series at the snapshot", () => {
  const series = [
    { label: "ada", values: [10, 30] },
    { label: "grace", values: [20, 10] },
  ];
  expect(seriesInsight("authors", series, 0)).toBe(
    "grace wrote 67% of current lines.",
  );
  expect(seriesInsight("authors", series, 1, "lines at this snapshot")).toBe(
    "ada wrote 75% of lines at this snapshot.",
  );
});

test("seriesInsight names the newest cohort, skipping Other", () => {
  const series = [
    { label: "Code added in 2020", values: [80] },
    { label: "Code added in 2021", values: [20] },
    { label: "Other", values: [0] },
  ];
  expect(seriesInsight("cohorts", series, 0)).toBe(
    "Code added in 2021 is 20% of current lines.",
  );
});

test("seriesInsight skips cohorts that have no lines yet at the snapshot", () => {
  const series = [
    { label: "Code added in 2020", values: [60, 50] },
    { label: "Code added in 2021", values: [40, 30] },
    { label: "Code added in 2022", values: [0, 20] },
  ];
  expect(seriesInsight("cohorts", series, 0, "lines at this snapshot")).toBe(
    "Code added in 2021 is 40% of lines at this snapshot.",
  );
  expect(seriesInsight("cohorts", series, 1)).toBe(
    "Code added in 2022 is 20% of current lines.",
  );
});

test("seriesInsight returns null when the snapshot is empty", () => {
  expect(seriesInsight("dirs", [{ label: "src/", values: [0] }], 0)).toBeNull();
  expect(seriesInsight("dirs", [], 0)).toBeNull();
});

test("halfLife and survivalInsight describe the curve", () => {
  const falling = [
    { years: 0, percent: 100 },
    { years: 0.5, percent: 60 },
    { years: 0.75, percent: 45 },
  ];
  expect(halfLife(falling)).toBe(0.75);
  expect(survivalInsight(falling)).toBe(
    "Half of new lines are gone within 9 months.",
  );

  const lasting = [
    { years: 0, percent: 100 },
    { years: 2, percent: 70.4 },
  ];
  expect(halfLife(lasting)).toBeNull();
  expect(survivalInsight(lasting)).toBe(
    "70% of lines are still present after 2 years.",
  );
  expect(survivalInsight([])).toBe("");
});

test("formatDuration uses months below a year and years above", () => {
  expect(formatDuration(0)).toBe("0 months");
  expect(formatDuration(0.01)).toBe("1 month");
  expect(formatDuration(0.83)).toBe("10 months");
  expect(formatDuration(1)).toBe("1 year");
  expect(formatDuration(2.26)).toBe("2.3 years");
});

test("survivalYearsAxis rounds the last point up to a whole year", () => {
  expect(survivalYearsAxis([])).toBe(1);
  expect(survivalYearsAxis([{ years: 5.2, percent: 20 }])).toBe(6);
});

test("plotOnly drops the title, legend and footer and widens the plot", () => {
  const data = makeDatasets({
    authors: {
      labels: ["ada-lovelace", "grace-hopper"],
      y: [
        [10, 20],
        [5, 30],
      ],
      ts: TS,
    },
  });
  const options = { width: 640, height: 300 };
  const full = renderChart(data, "authors", options);
  const plot = renderChart(data, "authors", { ...options, plotOnly: true });

  expect(full).toContain(">ada-lovelace</text>");
  expect(plot).not.toContain(">ada-lovelace</text>");
  expect(plot).not.toContain("grace-hopper wrote");
  expect(plot).toContain('width="640"');

  const fullArea = chartPlotArea(data, "authors", options);
  const plotArea = chartPlotArea(data, "authors", {
    ...options,
    plotOnly: true,
  });
  expect(plotArea.plotTop).toBe(10);
  expect(plotArea.plotBottom).toBe(274);
  expect(plotArea.plotTop).toBeLessThan(fullArea.plotTop);
  expect(plotArea.plotBottom).toBeGreaterThan(fullArea.plotBottom);
});
