import { expect, test } from "vite-plus/test";
import type { Datasets, Series } from "../src/analysis/datasets";
import { getTheme } from "../src/charts";
import {
  ACTIVE_AUTHORS_LABEL,
  activeAuthorsAt,
  activeAuthorsHistory,
  percentChange,
  breakdown,
  COMPARE_PERIODS,
  compareIndexFor,
  indexAtFraction,
  periodInHistory,
  recentShare,
  repositoryName,
  sampleSeries,
  shortLabel,
  snapshotForKey,
  snapshotTimes,
  survivalAt,
  survivalPercentAt,
  timeFraction,
  topRows,
  totalLinesAt,
  type ComparePeriod,
} from "../src/web/overview";

const theme = getTheme("light");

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

function period(key: string): ComparePeriod {
  const found = COMPARE_PERIODS.find((entry) => entry.key === key);
  if (found === undefined) throw new Error(`No period ${key}`);
  return found;
}

const STAMPS = [
  "2023-01-01T00:00:00",
  "2024-01-01T00:00:00",
  "2024-10-01T00:00:00",
  "2025-01-01T00:00:00",
];
const TIMES = snapshotTimes(STAMPS);

const DATA = makeDatasets({
  authors: {
    labels: ["ada", "grace", "linus"],
    y: [
      [10, 20, 30, 40],
      [0, 5, 0, 0],
      [0, 0, 10, 20],
    ],
    ts: STAMPS,
  },
  cohorts: {
    labels: ["Code added in 2023", "Code added in 2024", "Code added in 2025"],
    y: [
      [10, 10, 8, 6],
      [0, 15, 32, 34],
      [0, 0, 0, 20],
    ],
    ts: STAMPS,
  },
});

test("snapshotTimes parses timestamps as UTC and keeps bad ones as null", () => {
  expect(snapshotTimes(["2024-01-01T00:00:00", "nope"])).toEqual([
    Date.UTC(2024, 0, 1),
    null,
  ]);
});

test("compareIndexFor finds the last snapshot at or before the period start", () => {
  expect(compareIndexFor(TIMES, 3, period("1y"))).toBe(1);
  expect(compareIndexFor(TIMES, 3, period("3m"))).toBe(2);
  expect(compareIndexFor(TIMES, 3, period("start"))).toBe(0);
  expect(compareIndexFor(TIMES, 2, period("1y"))).toBe(0);
});

test("compareIndexFor falls back to the first snapshot for short histories", () => {
  expect(compareIndexFor(TIMES, 3, period("2y"))).toBe(0);
  expect(compareIndexFor(TIMES.slice(0, 1), 0, period("1y"))).toBe(0);
  expect(compareIndexFor([null, null], 1, period("1y"))).toBe(0);
});

test("periodInHistory tells whether the history covers the period", () => {
  expect(periodInHistory(TIMES, 3, period("1y"))).toBe(true);
  expect(periodInHistory(TIMES, 3, period("2y"))).toBe(true);
  expect(periodInHistory(TIMES, 1, period("2y"))).toBe(false);
  expect(periodInHistory(TIMES, 0, period("3m"))).toBe(false);
  expect(periodInHistory(TIMES, 0, period("start"))).toBe(true);
  expect(periodInHistory([null, null], 1, period("1y"))).toBe(false);
});

test("compareIndexFor never returns a snapshot after the selected one", () => {
  for (const choice of COMPARE_PERIODS) {
    for (let selected = 0; selected < TIMES.length; selected++) {
      expect(compareIndexFor(TIMES, selected, choice)).toBeLessThanOrEqual(
        selected,
      );
    }
  }
});

test("timeFraction places snapshots by time and indexAtFraction inverts it", () => {
  expect(timeFraction(TIMES, 0)).toBe(0);
  expect(timeFraction(TIMES, 3)).toBe(1);
  expect(timeFraction(TIMES, 1)).toBeCloseTo(365 / 731, 5);
  expect(timeFraction(TIMES.slice(0, 1), 0)).toBe(0.5);
  expect(timeFraction([null, null, null], 1)).toBe(0.5);
  for (let index = 0; index < TIMES.length; index++) {
    expect(indexAtFraction(TIMES, timeFraction(TIMES, index))).toBe(index);
  }
});

test("totals and active authors at a snapshot", () => {
  expect(totalLinesAt(DATA, 1)).toBe(25);
  expect(totalLinesAt(DATA, 3)).toBe(60);
  expect(activeAuthorsAt(DATA, 0)).toBe(1);
  expect(activeAuthorsAt(DATA, 1)).toBe(2);
  expect(activeAuthorsAt(DATA, 3)).toBe(2);
  expect(totalLinesAt(makeDatasets(), 0)).toBe(0);
  expect(activeAuthorsAt(makeDatasets(), 0)).toBe(0);
});

test("sampleSeries spreads points across the whole history", () => {
  expect(sampleSeries(0, (index) => index)).toEqual([]);
  expect(sampleSeries(1, (index) => index)).toEqual([0]);
  expect(sampleSeries(3, (index) => index, 48)).toEqual([0, 1, 2]);
  const sampled = sampleSeries(100, (index) => index, 5);
  expect(sampled).toHaveLength(5);
  expect(sampled[0]).toBe(0);
  expect(sampled[4]).toBe(99);
});

test("recentShare uses the cohort of the snapshot's year", () => {
  expect(recentShare(DATA, 3, TIMES[3]!)).toEqual({
    year: 2025,
    percent: (20 / 60) * 100,
  });
  expect(recentShare(DATA, 2, TIMES[2]!)?.percent).toBeCloseTo(80, 5);
  expect(recentShare(DATA, 3, null)).toBeNull();
  expect(recentShare(makeDatasets(), 0, TIMES[0]!)).toBeNull();
});

test("survivalAt reads the first point at or after a duration", () => {
  const curve = [
    { years: 0, percent: 100 },
    { years: 1, percent: 47 },
    { years: 3, percent: 25 },
  ];
  expect(survivalAt(curve, 1)).toBe(47);
  expect(survivalAt(curve, 2)).toBe(25);
  expect(survivalAt(curve, 5)).toBeNull();
});

test("breakdown sorts by the selected snapshot and compares with another", () => {
  const table = breakdown(DATA, "authors", theme, 3, 1);
  expect(table.rows.map((row) => row.label)).toEqual(["ada", "linus", "grace"]);
  expect(table.total).toBe(60);
  expect(table.totalBefore).toBe(25);
  expect(table.rows[0]).toMatchObject({ value: 40, before: 20 });
  expect(table.rows[0]!.share).toBeCloseTo((40 / 60) * 100, 5);
  expect(table.rows[2]).toMatchObject({ value: 0, before: 5, share: 0 });
});

test("breakdown shortens cohort labels", () => {
  const table = breakdown(DATA, "cohorts", theme, 3, 3);
  expect(table.rows.map((row) => row.label)).toEqual(["2024", "2025", "2023"]);
});

test("breakdown handles empty data", () => {
  expect(breakdown(makeDatasets(), "dirs", theme, 0, 0)).toEqual({
    rows: [],
    total: 0,
    totalBefore: 0,
  });
});

test("topRows merges the tail into one row and drops empty rows", () => {
  const rows = ["a", "b", "c", "d", "e"].map((label, position) => ({
    label,
    color: "#000",
    value: 50 - position * 10,
    before: 1,
    share: 20,
  }));
  const empty = { label: "z", color: "#000", value: 0, before: 0, share: 0 };
  expect(topRows([...rows.slice(0, 3), empty], 4, "#999")).toHaveLength(3);
  const merged = topRows([...rows, empty], 3, "#999");
  expect(merged.map((row) => row.label)).toEqual(["a", "b", "3 more"]);
  expect(merged[2]).toEqual({
    label: "3 more",
    color: "#999",
    value: 30 + 20 + 10,
    before: 3,
    share: 60,
  });
});

test("shortLabel and repositoryName", () => {
  expect(shortLabel("cohorts", "Code added in 2024")).toBe("2024");
  expect(shortLabel("exts", "")).toBe("No extension");
  expect(shortLabel("dirs", "")).toBe("Unnamed");
  expect(shortLabel("authors", "ada")).toBe("ada");
  expect(repositoryName("/home/me/projects/shop/")).toBe("shop");
  expect(repositoryName("C:\\work\\app")).toBe("app");
  expect(repositoryName("/")).toBe("Unnamed repository");
});

test("activeAuthorsHistory counts authors with lines at each snapshot", () => {
  const history = activeAuthorsHistory(DATA);
  expect(history.authors).toEqual({
    labels: [ACTIVE_AUTHORS_LABEL],
    y: [[1, 2, 2, 2]],
    ts: STAMPS,
  });
  expect(history.cohorts.labels).toEqual([]);
  expect(activeAuthorsHistory(makeDatasets()).authors.y).toEqual([[]]);
});

test("percentChange is relative to the earlier value", () => {
  expect(percentChange(150, 100)).toBe(50);
  expect(percentChange(75, 100)).toBe(-25);
  expect(percentChange(5, 0)).toBeNull();
});

test("snapshotForKey steps, jumps and stays inside the history", () => {
  expect(snapshotForKey("ArrowRight", 3, 99)).toBe(4);
  expect(snapshotForKey("ArrowDown", 3, 99)).toBe(2);
  expect(snapshotForKey("PageUp", 3, 99)).toBe(13);
  expect(snapshotForKey("PageDown", 3, 99)).toBe(0);
  expect(snapshotForKey("Home", 50, 99)).toBe(0);
  expect(snapshotForKey("End", 3, 99)).toBe(99);
  expect(snapshotForKey("ArrowRight", 99, 99)).toBe(99);
  expect(snapshotForKey("PageUp", 0, 3)).toBe(1);
  expect(snapshotForKey("Enter", 3, 99)).toBeNull();
});

test("survivalPercentAt interpolates between curve points", () => {
  const curve = [
    { years: 0, percent: 100 },
    { years: 1, percent: 50 },
    { years: 3, percent: 30 },
  ];
  expect(survivalPercentAt(curve, 0)).toBe(100);
  expect(survivalPercentAt(curve, 0.5)).toBe(75);
  expect(survivalPercentAt(curve, 2)).toBe(40);
  expect(survivalPercentAt(curve, 3)).toBe(30);
  expect(survivalPercentAt(curve, 3.5)).toBeNull();
  expect(survivalPercentAt(curve, -1)).toBeNull();
  expect(survivalPercentAt([], 1)).toBeNull();
});
