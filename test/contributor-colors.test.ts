import { expect, test } from "vite-plus/test";
import type { Datasets, Series } from "../src/analysis/datasets";
import {
  chartSeries,
  createContributorColorScale,
  getTheme,
  renderChart,
} from "../src/charts";
import { breakdown } from "../src/web/overview";

const empty = (): Series => ({ labels: [], ts: [], y: [] });
function data(labels: string[], rows: number[][]): Datasets {
  return {
    authors: { labels, y: rows, ts: ["2024-01-01", "2025-01-01"] },
    cohorts: empty(),
    domains: empty(),
    dirs: empty(),
    exts: empty(),
    survival: {},
  };
}

test("contributor colors follow identity rather than rank, order, or filtering", () => {
  for (const theme of [getTheme("light"), getTheme("dark")]) {
    const names = Array.from({ length: 24 }, (_, i) => `Contributor ${i}`);
    const aliases = [{ name: "Contributor 1", aliases: ["Former name"] }];
    const color = createContributorColorScale(names, theme, aliases);
    const reversed = createContributorColorScale(
      [...names].reverse(),
      theme,
      aliases,
    );
    expect(new Set(names.map(color)).size).toBe(24);
    expect(names.map(color)).toEqual(names.map(reversed));
    expect(color("Former name")).toBe(color("Contributor 1"));
    expect(color("OTHER")).toBe(theme.chart.other);
    expect(color("Unknown")).toBe(theme.chart.other);
    expect(color("Unknown (123)")).toBe(theme.chart.other);
    const first = data(names.slice(0, 3), [
      [9, 9],
      [6, 6],
      [3, 3],
    ]);
    const second = data(names.slice(0, 3), [
      [1, 1],
      [3, 3],
      [9, 9],
    ]);
    const colors = (input: Datasets) =>
      Object.fromEntries(
        chartSeries(input, "authors", theme, color).map((x) => [
          x.label,
          x.color,
        ]),
      );
    expect(colors(first)).toEqual(colors(second));
    const svg = renderChart(first, "authors", {
      theme: theme.name,
      contributorColors: color,
      hidden: [names[0]!],
    });
    expect(svg).toContain(color(names[1]!));
    expect(svg).toContain(color(names[2]!));
    expect(
      breakdown(first, "authors", theme, 1, 0, color).rows.find(
        (r) => r.label === names[1],
      )?.color,
    ).toBe(color(names[1]!));
  }
});

test("author aliases share colors in SVG and breakdown without changing other dimensions", () => {
  const theme = getTheme();
  const aliases = [{ name: "Canonical", aliases: ["Old name"] }];
  const input = data(
    ["Old name", "Canonical", "Someone else"],
    [
      [5, 5],
      [3, 3],
      [2, 2],
    ],
  );
  input.dirs = {
    labels: ["a", "b"],
    ts: input.authors.ts,
    y: [
      [10, 10],
      [5, 5],
    ],
  };
  const scale = createContributorColorScale(
    input.authors.labels,
    theme,
    aliases,
  );
  const before = JSON.stringify(input);
  const series = chartSeries(input, "authors", theme, scale);
  expect(series[0]!.color).toBe(series[1]!.color);
  expect(renderChart(input, "authors", { contributorColors: scale })).toContain(
    scale("Canonical"),
  );
  expect(breakdown(input, "authors", theme, 1, 0, scale).rows[0]!.color).toBe(
    scale("Canonical"),
  );
  expect(chartSeries(input, "dirs", theme, scale)).toEqual(
    chartSeries(input, "dirs", theme),
  );
  expect(renderChart(input, "dirs", { contributorColors: scale })).toBe(
    renderChart(input, "dirs"),
  );
  const normalized = renderChart(input, "authors", {
    contributorColors: scale,
    normalized: true,
  });
  expect(normalized).toContain(scale("Canonical"));
  expect(JSON.stringify(input)).toBe(before);
});

test("snapshot ranking and search do not change contributor colors", () => {
  const theme = getTheme();
  const input = data(
    ["Alice", "Bob", "Cara"],
    [
      [10, 1],
      [1, 10],
      [3, 3],
    ],
  );
  const scale = createContributorColorScale(input.authors.labels, theme);
  const earlier = breakdown(input, "authors", theme, 0, 0, scale).rows;
  const later = breakdown(input, "authors", theme, 1, 0, scale).rows;
  expect(earlier[0]!.label).toBe("Alice");
  expect(later[0]!.label).toBe("Bob");
  for (const row of earlier) {
    expect(
      later.find((candidate) => candidate.label === row.label)?.color,
    ).toBe(row.color);
  }
  const modules = [
    { name: "Checkout", contributors: ["Alice", "Bob"] },
    { name: "Calendar", contributors: ["Bob", "Cara"] },
  ];
  const before = modules.flatMap((module) =>
    module.contributors.map((name) => [name, scale(name)]),
  );
  const after = modules.filter((module) => module.name.includes("Calendar"))[0]!
    .contributors;
  expect(after.map((name) => [name, scale(name)])).toEqual(before.slice(2));
});

test("malformed optional aliases cannot break a historical report", () => {
  const theme = getTheme();
  const scale = createContributorColorScale(["Alice"], theme, [
    null,
    { name: "Alice", aliases: 4 },
  ] as unknown as []);
  expect(scale("Alice")).toBe(theme.chart.categorical[0]);
});

test("large contributor sets get distinct deterministic colors in both themes", () => {
  const names = Array.from({ length: 512 }, (_, index) => `Author ${index}`);
  const luminance = (color: string) => {
    const values = [1, 3, 5]
      .map((offset) => parseInt(color.slice(offset, offset + 2), 16) / 255)
      .map((channel) =>
        channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4,
      );
    return 0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!;
  };
  for (const theme of [getTheme("light"), getTheme("dark")]) {
    const scale = createContributorColorScale(names, theme);
    const reversed = createContributorColorScale([...names].reverse(), theme);
    expect(new Set(names.map(scale)).size).toBe(names.length);
    expect(names.map(scale)).toEqual(names.map(reversed));
    const surface = luminance(theme.chart.surface);
    for (const name of names) {
      const color = luminance(scale(name));
      const contrast =
        (Math.max(color, surface) + 0.05) / (Math.min(color, surface) + 0.05);
      expect(contrast).toBeGreaterThanOrEqual(3);
    }
  }
});
