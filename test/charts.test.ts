import { expect, test } from "vite-plus/test";
import type { Datasets, Series } from "../src/analysis/datasets";
import {
  chartPlotArea,
  chartSeries,
  getTheme,
  renderChart,
  survivalCurve,
  THEME_NAMES,
} from "../src/charts";

const SECONDS_PER_YEAR = 365.25 * 24 * 60 * 60;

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

function stacked(labels: string[], rows: number[][], ts: string[]): Series {
  return { labels, y: rows, ts };
}

const TS = ["2020-01-01T00:00:00", "2021-01-01T00:00:00"];

test("renders a self-contained SVG for empty datasets", () => {
  const svg = renderChart(makeDatasets(), "authors");
  expect(svg.startsWith("<svg xmlns=")).toBe(true);
  expect(svg).toContain('width="720"');
  expect(svg).toContain('height="420"');
  expect(svg).toContain('viewBox="0 0 720 420"');
  expect(svg).toContain(`fill="${getTheme().chart.surface}"`);
  expect(svg).toContain('role="img"');
  expect(svg).toContain("No data available");
  expect(svg.endsWith("</svg>")).toBe(true);
});

test("reproduces the original survival estimator", () => {
  const curve = survivalCurve({
    a: [
      [0, 10],
      [SECONDS_PER_YEAR, 5],
      [2 * SECONDS_PER_YEAR, 2],
    ],
    b: [
      [0, 10],
      [SECONDS_PER_YEAR, 10],
    ],
  });
  expect(curve).toEqual([
    { years: 1, percent: 100 },
    { years: 2, percent: 25 },
  ]);
});

test("stops the survival curve below five percent", () => {
  const curve = survivalCurve({
    a: [
      [0, 100],
      [SECONDS_PER_YEAR, 1],
    ],
  });
  expect(curve).toEqual([{ years: 1, percent: 100 }]);
});

test("ignores empty survival histories and zero totals", () => {
  expect(survivalCurve({})).toEqual([]);
  expect(survivalCurve({ a: [] })).toEqual([]);
  expect(survivalCurve({ a: [[0, 0]] })).toEqual([]);
});

test("caches survival curves on the stable survival object", () => {
  const survival: Datasets["survival"] = {
    a: [
      [0, 4],
      [SECONDS_PER_YEAR, 2],
    ],
  };
  expect(survivalCurve(survival)).toBe(survivalCurve(survival));
});

test("caps stacked series with top shares and Other", () => {
  const labels = Array.from(
    { length: 20 },
    (_, index) => `Author ${index + 1}`,
  );
  const rows = labels.map((_, index) => [20 - index, 20 - index]);
  const data = makeDatasets({ authors: stacked(labels, rows, TS) });

  const series = chartSeries(data, "authors");
  expect(series).toHaveLength(9);
  expect(series[0]!.label).toBe("Author 1");
  expect(series[7]!.label).toBe("Author 8");
  expect(series[8]!.label).toBe("Other");
  expect(new Set(series.map((entry) => entry.color)).size).toBe(9);
  expect(series[8]!.values).toEqual([78, 78]);
  expect(chartSeries(data, "authors")).toBe(series);
  expect(chartSeries(data, "survival")).toEqual([]);
});

test("keeps colors stable when a label is hidden", () => {
  const data = makeDatasets({
    authors: stacked(
      ["Alice", "Bob", "Cara"],
      [
        [9, 9],
        [6, 6],
        [3, 3],
      ],
      TS,
    ),
  });
  const full = chartSeries(data, "authors");
  const svg = renderChart(data, "authors", { hidden: ["Alice"] });

  expect(svg).not.toContain("Alice");
  expect(svg).toContain("Bob");
  expect(svg).toContain("Cara");
  expect(svg).toContain(full[1]!.color);
  expect(svg).toContain(full[2]!.color);
});

test("filters hidden labels before normalizing", () => {
  const data = makeDatasets({
    authors: stacked(
      ["Alice", "Bob"],
      [
        [3, 3],
        [1, 1],
      ],
      TS,
    ),
  });
  const svg = renderChart(data, "authors", {
    hidden: ["Alice"],
    normalized: true,
  });

  const area = chartPlotArea(data, "authors", {
    hidden: ["Alice"],
    normalized: true,
  });
  expect(svg).toContain("Visible series: Bob.");
  expect(svg).toContain("100%");
  expect(svg).toContain(
    `M${area.plotLeft} ${area.plotTop} L${area.plotRight} ${area.plotTop}`,
  );
  expect(svg).toContain("Bob wrote 100% of the lines shown.");
  expect(svg).not.toContain("Alice");
});

test("produces deterministic ids and markup for the same input", () => {
  const data = makeDatasets({
    authors: stacked(
      ["Alice", "Bob"],
      [
        [2, 3],
        [1, 1],
      ],
      TS,
    ),
  });
  const first = renderChart(data, "authors");
  const second = renderChart(data, "authors");
  expect(first).toBe(second);
  expect(first).toMatch(
    /aria-labelledby="aegeus-chart-[a-z0-9]+-title aegeus-chart-[a-z0-9]+-desc"/,
  );
});

test("merges excess series into an existing Other label", () => {
  const labels = [
    ...Array.from({ length: 8 }, (_, index) => `Author ${index + 1}`),
    "Other",
    "Extra 1",
    "Extra 2",
  ];
  const rows = labels.map((_, index) => [20 - index, 20 - index]);
  const series = chartSeries(
    makeDatasets({ authors: stacked(labels, rows, TS) }),
    "authors",
  );

  expect(series).toHaveLength(9);
  expect(series.filter((entry) => entry.label === "Other")).toHaveLength(1);
  expect(series[8]!.label).toBe("Other");
  expect(series[8]!.values).toEqual([12 + 11 + 10, 12 + 11 + 10]);
});

test("escapes XML and preserves non-ascii labels", () => {
  const label = '<Ann & "Co"> 開発者 😀';
  const data = makeDatasets({
    authors: stacked([label], [[7, 8]], TS),
  });
  const svg = renderChart(data, "authors");

  expect(svg).toContain("&lt;Ann &amp; &quot;Co&quot;&gt; 開発者 😀");
  expect(svg).not.toContain("<Ann");
  expect(svg).toContain("開発者");
  expect(svg).toContain("😀");
  expect(svg).not.toContain("NaN");
  expect(svg).not.toContain("undefined");
});

test("renders a single timestamp without invalid geometry", () => {
  const data = makeDatasets({
    dirs: stacked(["src/"], [[5]], ["2020-05-01T00:00:00"]),
  });
  const svg = renderChart(data, "dirs", { width: 360, height: 300 });

  expect(svg).toContain('width="360"');
  expect(svg).toContain("<rect");
  expect(svg).toContain("May 1");
  expect(svg).not.toContain("NaN");
});

test("fits small widths and truncates long labels", () => {
  const label = "a-very-long-directory-name/".repeat(8);
  const data = makeDatasets({
    dirs: stacked([label], [[1, 2]], TS),
  });
  const svg = renderChart(data, "dirs", { width: 320, height: 360 });

  expect(svg).toContain('width="320"');
  expect(svg).toContain("…");
  expect(svg).toContain("<title>");
  expect(svg).not.toContain("NaN");
});

test("renders normalized percentages and percentage ticks", () => {
  const data = makeDatasets({
    exts: stacked(
      [".ts", ".js"],
      [
        [3, 1],
        [1, 3],
      ],
      TS,
    ),
  });
  const svg = renderChart(data, "exts", { normalized: true });

  expect(svg).toContain("100%");
  expect(svg).toContain("75%");
  expect(svg).toContain("50%");
  expect(svg).not.toContain("NaN");
});

test("renders all hidden labels as an empty chart", () => {
  const data = makeDatasets({
    authors: stacked(["Alice"], [[4, 4]], TS),
  });
  const svg = renderChart(data, "authors", { hidden: ["Alice"] });
  expect(svg).toContain("No data available");
});

test("downsamples a large survival curve after computing it", () => {
  const history: [number, number][] = [];
  const samples = 20_000;
  for (let index = 0; index < samples; index++) {
    history.push([index * 3600, Math.max(1, samples - index)]);
  }
  const survival = { a: history };
  const curve = survivalCurve(survival);
  expect(curve).toHaveLength(samples - 1);

  const data = makeDatasets({ survival });
  const svg = renderChart(data, "survival");
  const line = svg.match(
    new RegExp(
      `<path d="([^"]+)" fill="none" stroke="${getTheme().chart.accent}"`,
    ),
  );
  expect(line).not.toBeNull();
  const points = line![1]!.split("L").length;
  expect(points).toBeLessThanOrEqual(2600);
  expect(points).toBeGreaterThan(100);
  expect(svg.length).toBeLessThan(120_000);
  expect(svg).not.toContain("NaN");
});

test("renders survival curves and their summary", () => {
  const survival: Datasets["survival"] = {
    a: [
      [0, 10],
      [SECONDS_PER_YEAR, 4],
      [2 * SECONDS_PER_YEAR, 1],
    ],
  };
  const svg = renderChart(makeDatasets({ survival }), "survival", {
    width: 480,
    height: 320,
  });

  expect(svg).toContain("still present");
  expect(svg).toContain("Half of new lines are gone within 2 years.");
  expect(svg).toContain(">1y<");
  expect(svg).toContain("100%");
  expect(svg).not.toContain("NaN");
});

test("applies each theme's surface and text colors", () => {
  const data = makeDatasets({
    authors: stacked(["Alice"], [[1, 2]], TS),
  });
  for (const name of THEME_NAMES) {
    const theme = getTheme(name);
    const svg = renderChart(data, "authors", { theme: name });
    expect(svg).toContain(`fill="${theme.chart.surface}"`);
    expect(svg).toContain(`fill="${theme.chart.ink}"`);
    expect(svg).toContain(theme.chart.categorical[0]!);
  }
});

test("orders cohorts oldest first along the theme's cohort ramp", () => {
  const data = makeDatasets({
    cohorts: stacked(
      ["2022", "2020", "2021"],
      [
        [1, 9],
        [5, 1],
        [3, 3],
      ],
      TS,
    ),
  });
  for (const name of THEME_NAMES) {
    const theme = getTheme(name);
    const series = chartSeries(data, "cohorts", theme);
    expect(series.map((entry) => entry.label)).toEqual([
      "2020",
      "2021",
      "2022",
    ]);
    expect(series[0]!.color).toBe(theme.chart.cohortRamp[0]);
    expect(series[2]!.color).toBe(theme.chart.cohortRamp[1]);
  }
  expect(renderChart(data, "cohorts")).toContain(
    "2022 is 69% of current lines.",
  );
});

test("names the largest series at the latest snapshot in the footer", () => {
  const data = makeDatasets({
    exts: stacked(
      [".ts", ".js"],
      [
        [1, 3],
        [5, 1],
      ],
      TS,
    ),
  });
  const svg = renderChart(data, "exts");
  expect(svg).toContain(".ts files are 75% of current lines.");
  expect(svg).toContain("Jan 2020 to Jan 2021");
});

test("smooths sparse histories without crossing layers or going negative", () => {
  const ts = [
    "2020-01-01T00:00:00",
    "2020-04-01T00:00:00",
    "2020-07-01T00:00:00",
    "2020-10-01T00:00:00",
  ];
  const data = makeDatasets({
    authors: stacked(
      ["Alice", "Bob"],
      [
        [0, 10, 0, 10],
        [5, 0, 5, 0],
      ],
      ts,
    ),
  });
  const svg = renderChart(data, "authors");
  const area = chartPlotArea(data, "authors");
  const edges = [...svg.matchAll(/<path d="(M[^"]*)" fill="none"/g)].map(
    (match) =>
      match[1]!
        .split(/ (?=[ML])/)
        .map((command) => command.slice(1).split(" ").map(Number)),
  );
  expect(edges.length).toBeGreaterThan(0);
  const points = edges.flat();
  expect(points.length).toBeGreaterThan(ts.length * 2);
  for (const [, y] of points) {
    expect(y!).toBeLessThanOrEqual(area.plotBottom + 1e-6);
    expect(y!).toBeGreaterThanOrEqual(area.plotTop - 1e-6);
  }
});

test("reports the plot area that renderChart draws into", () => {
  const data = makeDatasets({
    authors: stacked(["Alice"], [[2, 2]], TS),
  });
  const area = chartPlotArea(data, "authors", { width: 600, height: 360 });
  const svg = renderChart(data, "authors", { width: 600, height: 360 });
  expect(svg).toContain(`M${area.plotLeft} `);
  expect(svg).toContain(` L${area.plotRight} `);
  expect(area.plotBottom).toBeGreaterThan(area.plotTop);
});
