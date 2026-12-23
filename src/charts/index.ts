import type { Datasets, Series } from "../analysis/datasets";
import {
  chartSeries,
  downsampleCurve,
  sampleIndices,
  survivalCurve,
  type ChartSeries,
  type SurvivalPoint,
} from "./series";
import {
  escapeXml,
  formatDateTick,
  formatMonthYear,
  formatPercent,
  formatValue,
  measureLabel,
  niceTicks,
  parseTimestamp,
  pathFromPoints,
  round2,
  truncateLabel,
} from "./svg";
import { formatDuration, seriesInsight, survivalInsight } from "./insights";
import { getTheme, type Theme, type ThemeName } from "./themes";
import type { ContributorColorScale } from "./contributor-colors";

export { chartSeries, survivalCurve };
export type { ChartSeries, SurvivalPoint } from "./series";
export * from "./themes";
export * from "./insights";
export * from "./contributor-colors";

export interface ChartOptions {
  width?: number;
  height?: number;
  normalized?: boolean;
  hidden?: string[];
  theme?: ThemeName;
  contributorColors?: ContributorColorScale;
  /** Only the plot and its axes, for a host that shows its own title, legend and summary. */
  plotOnly?: boolean;
}

/** Where the plot sits inside a chart, so an overlay can line up with it. */
export interface PlotArea {
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
}

const TITLES: Record<keyof Datasets, string> = {
  authors: "Lines of code by author",
  cohorts: "Lines of code by year added",
  domains: "Lines of code by email domain",
  dirs: "Lines of code by directory",
  exts: "Lines of code by file extension",
  survival: "Share of lines still present after each year",
};

const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const TICK_SIZE = 11;
const FOOTER_SIZE = 12.5;
const LEGEND_ROW = 18;
const LEGEND_GAP = 18;
const LEGEND_DOT = 8;
const SMOOTH_STEP_PX = 3;
const SMOOTH_MIN_SEGMENT_PX = 8;
const MIN_VISIBLE_PX = 0.75;

interface LegendItem {
  label: string;
  fullLabel: string;
  color: string;
  width: number;
}

interface Layout extends PlotArea {
  width: number;
  height: number;
  padding: number;
  titleSize: number;
  legendFontSize: number;
  legendTop: number;
  legendRows: LegendItem[][];
  footerBaseline: number;
}

interface Prepared {
  key: keyof Datasets;
  theme: Theme;
  width: number;
  height: number;
  title: string;
  normalized: boolean;
  plotOnly: boolean;
  anyHidden: boolean;
  source?: Series;
  series: ChartSeries[];
  curve: SurvivalPoint[];
  footer: Footer | null;
  layout: Layout;
}

interface Footer {
  insight: string;
  range: string;
}

export function renderChart(
  data: Datasets,
  key: keyof Datasets,
  options: ChartOptions = {},
): string {
  const chart = prepare(data, key, options);
  if (key === "survival") {
    return chart.curve.length === 0
      ? renderEmpty(chart)
      : renderSurvival(chart);
  }
  if (chart.source === undefined || chart.series.length === 0) {
    return renderEmpty(chart);
  }
  return renderStacked(chart) ?? renderEmpty(chart);
}

/** The plot box `renderChart` uses for the same arguments. */
/**
 * The value at the top of a stacked chart's y axis, so an overlay can place a
 * point on the plotted data. Null when the chart has nothing to plot.
 */
export function chartValueMax(
  data: Datasets,
  key: keyof Datasets,
  options: ChartOptions = {},
): number | null {
  if (key === "survival") return 100;
  const chart = prepare(data, key, options);
  if (chart.source === undefined || chart.source.ts.length === 0) return null;
  const { maximum, yMax } = stackedScale(chart);
  return maximum > 0 ? yMax : null;
}

export function chartPlotArea(
  data: Datasets,
  key: keyof Datasets,
  options: ChartOptions = {},
): PlotArea {
  const { plotLeft, plotRight, plotTop, plotBottom } = prepare(
    data,
    key,
    options,
  ).layout;
  return { plotLeft, plotRight, plotTop, plotBottom };
}

function prepare(
  data: Datasets,
  key: keyof Datasets,
  options: ChartOptions,
): Prepared {
  const theme = getTheme(options.theme);
  const width = dimension(options.width, 720, 280, 2400);
  const height = dimension(options.height, 420, 220, 1600);
  const title = TITLES[key] ?? "Chart";
  const hidden = new Set(options.hidden ?? []);
  const normalized = options.normalized === true && key !== "survival";
  const plotOnly = options.plotOnly === true;

  if (key === "survival") {
    const curve = survivalCurve(data.survival);
    const footer =
      curve.length === 0 || plotOnly
        ? null
        : { insight: survivalInsight(curve), range: "" };
    return {
      key,
      theme,
      width,
      height,
      title,
      normalized,
      plotOnly,
      anyHidden: false,
      series: [],
      curve,
      footer,
      layout: createLayout(width, height, [], footer !== null, plotOnly),
    };
  }

  const source = data[key];
  const allSeries = chartSeries(data, key, theme, options.contributorColors);
  const series = allSeries.filter((entry) => !hidden.has(entry.label));
  const anyHidden = series.length < allSeries.length;
  const footer =
    source === undefined || series.length === 0 || plotOnly
      ? null
      : stackedFooter(key, source, series, anyHidden);
  return {
    key,
    theme,
    width,
    height,
    title,
    normalized,
    plotOnly,
    anyHidden,
    source,
    series,
    curve: [],
    footer,
    layout: createLayout(
      width,
      height,
      plotOnly ? [] : series,
      footer !== null,
      plotOnly,
    ),
  };
}

/** The stacked chart's sampled columns and scales, shared by the renderer and overlays. */
function stackedScale(chart: Prepared) {
  const { layout, series, normalized } = chart;
  const timestamps = chart.source!.ts;
  const plotWidth = layout.plotRight - layout.plotLeft;
  const plotHeight = layout.plotBottom - layout.plotTop;
  const maxPoints = clamp(Math.round(plotWidth * 2), 240, 4000);
  const indices = sampleIndices(timestamps.length, maxPoints);
  const times = timestamps.map(parseTimestamp);
  const timed =
    timestamps.length > 1 &&
    times.every((time) => Number.isFinite(time)) &&
    times[timestamps.length - 1]! > times[0]!;
  const timeMin = times[0] ?? 0;
  const timeMax = times[times.length - 1] ?? 0;
  const xAt = (index: number): number => {
    if (timed) {
      return (
        layout.plotLeft +
        ((times[index]! - timeMin) / (timeMax - timeMin)) * plotWidth
      );
    }
    if (timestamps.length === 1) return layout.plotLeft + plotWidth / 2;
    return layout.plotLeft + (index / (timestamps.length - 1)) * plotWidth;
  };

  const sampled = smoothColumns(
    indices.map(xAt),
    series.map((entry) => indices.map((index) => entry.values[index] ?? 0)),
  );
  const columns = sampled.xs.map((_, position) => {
    const values = sampled.layers.map((layer) => layer[position]!);
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!normalized) return { values, total };
    if (total <= 0) return { values: values.map(() => 0), total: 0 };
    return { values: values.map((value) => (value / total) * 100), total: 100 };
  });
  const maximum = normalized
    ? 100
    : columns.reduce((top, column) => Math.max(top, column.total), 0);

  const ticks = normalized ? [0, 25, 50, 75, 100] : niceTicks(maximum, 4);
  const yMax = ticks[ticks.length - 1]!;
  const yAt = (value: number): number =>
    layout.plotBottom - (value / yMax) * plotHeight;
  return {
    plotWidth,
    times,
    timed,
    timeMin,
    timeMax,
    sampled,
    columns,
    ticks,
    yMax,
    yAt,
    maximum,
  };
}

function renderStacked(chart: Prepared): string | null {
  const { series, normalized } = chart;
  const timestamps = chart.source!.ts;
  if (timestamps.length === 0) return null;

  const {
    plotWidth,
    times,
    timed,
    timeMin,
    timeMax,
    sampled,
    columns,
    ticks,
    yAt,
    maximum,
  } = stackedScale(chart);
  if (!(maximum > 0)) return null;

  const body: string[] = [
    background(chart),
    titleText(chart),
    yAxis(ticks, yAt, chart, normalized),
    xAxisLabels(timestamps, times, timed, timeMin, timeMax, chart),
  ];

  const style = layerStyle(chart);
  const fills: string[] = [];
  const strokes: string[] = [];
  if (sampled.xs.length === 1) {
    const x = sampled.xs[0]!;
    const barWidth = Math.min(14, Math.max(5, plotWidth * 0.04));
    let base = 0;
    for (let layer = 0; layer < series.length; layer++) {
      const top = base + (columns[0]!.values[layer] ?? 0);
      const y = yAt(top);
      const color = series[layer]!.color;
      fills.push(
        `<rect x="${round2(x - barWidth / 2)}" y="${round2(y)}" width="${round2(barWidth)}" height="${round2(Math.max(0, yAt(base) - y))}" fill="${color}" fill-opacity="${style.fillOpacity}"/>`,
      );
      strokes.push(
        `<line x1="${round2(x - barWidth / 2)}" y1="${round2(y)}" x2="${round2(x + barWidth / 2)}" y2="${round2(y)}" stroke="${style.stroke ?? color}" stroke-width="${style.strokeWidth}"/>`,
      );
      base = top;
    }
  } else {
    let base = sampled.xs.map(() => 0);
    for (let layer = 0; layer < series.length; layer++) {
      const tops = base.map(
        (value, position) => value + (columns[position]!.values[layer] ?? 0),
      );
      const upper = tops.map((value, position) => ({
        x: sampled.xs[position]!,
        y: yAt(value),
      }));
      const lower = base
        .map((value, position) => ({ x: sampled.xs[position]!, y: yAt(value) }))
        .reverse();
      const color = series[layer]!.color;
      fills.push(
        `<path d="${pathFromPoints(upper)} ${pathFromPoints(lower).replace(/^M/, "L")} Z" fill="${color}" fill-opacity="${style.fillOpacity}"/>`,
      );
      const edge = visibleRuns(upper, lower.slice().reverse())
        .map((run) => pathFromPoints(run))
        .join(" ");
      if (edge !== "") {
        strokes.push(
          `<path d="${edge}" fill="none" stroke="${style.stroke ?? color}" stroke-width="${style.strokeWidth}" stroke-linejoin="round" stroke-linecap="round"/>`,
        );
      }
      base = tops;
    }
  }
  body.push(...fills, ...strokes, legend(chart), footerText(chart));
  return wrapSvg(chart, summaryForStacked(chart, timestamps), body);
}

/**
 * Categorical layers are tints with a line in their own color. Cohorts are an
 * ordered ramp, so they read better as solid bands split by thin gaps.
 */
function layerStyle(chart: Prepared): {
  fillOpacity: number;
  stroke?: string;
  strokeWidth: number;
} {
  if (chart.key === "cohorts") {
    return {
      fillOpacity: 0.92,
      stroke: chart.theme.chart.surface,
      strokeWidth: 1,
    };
  }
  return { fillOpacity: chart.theme.chart.areaOpacity, strokeWidth: 1.5 };
}

/** Pieces of a layer's top edge where the layer is thick enough to see. */
function visibleRuns(
  upper: readonly { x: number; y: number }[],
  lower: readonly { x: number; y: number }[],
): { x: number; y: number }[][] {
  const runs: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] = [];
  for (let index = 0; index < upper.length; index++) {
    if (lower[index]!.y - upper[index]!.y >= MIN_VISIBLE_PX) {
      run.push(upper[index]!);
    } else if (run.length > 0) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

function renderSurvival(chart: Prepared): string {
  const { layout, theme, curve } = chart;
  const accent = theme.chart.accent;
  const plotWidth = layout.plotRight - layout.plotLeft;
  const plotHeight = layout.plotBottom - layout.plotTop;
  const maxPoints = clamp(Math.round(plotWidth * 2), 400, 4000);
  const points = downsampleCurve(curve, maxPoints);
  const last = curve[curve.length - 1]!;
  const xMax = survivalYearsAxis(curve);
  const xAt = (years: number): number =>
    layout.plotLeft + (years / xMax) * plotWidth;
  const yAt = (percent: number): number =>
    layout.plotBottom - (percent / 100) * plotHeight;

  const body: string[] = [
    background(chart),
    titleText(chart),
    yAxis([0, 25, 50, 75, 100], yAt, chart, true),
    xAxisLabelsSurvival(xMax, xAt, chart),
  ];

  const upper = points.map((point) => ({
    x: xAt(point.years),
    y: yAt(point.percent),
  }));
  const end = upper[upper.length - 1]!;
  if (upper.length > 1) {
    const gradientId = `aegeus-fill-${stableId(`${chart.width}x${chart.height}:${theme.name}:${pathFromPoints(upper)}`)}`;
    body.push(
      `<defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${accent}" stop-opacity="0.32"/><stop offset="1" stop-color="${accent}" stop-opacity="0.02"/></linearGradient></defs>`,
      `<path d="${pathFromPoints(upper)} L${round2(end.x)} ${layout.plotBottom} L${round2(upper[0]!.x)} ${layout.plotBottom} Z" fill="url(#${gradientId})"/>`,
      `<path d="${pathFromPoints(upper)}" fill="none" stroke="${accent}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
  }
  body.push(
    `<circle cx="${round2(end.x)}" cy="${round2(end.y)}" r="3.5" fill="${accent}" stroke="${theme.chart.surface}" stroke-width="1.5"/>`,
    footerText(chart),
  );
  const first = curve[0]!;
  return wrapSvg(
    chart,
    `${chart.title}. ${formatPercent(first.percent)} at ${formatDuration(first.years)}, ${formatPercent(last.percent)} at ${formatDuration(last.years)}. ${chart.footer?.insight ?? ""}`.trim(),
    body,
  );
}

function renderEmpty(chart: Prepared): string {
  const { layout, theme, width, height } = chart;
  const body = [
    background(chart),
    titleText(chart),
    `<text x="${round2(width / 2)}" y="${round2((layout.plotTop + height) / 2)}" fill="${theme.chart.mutedInk}" font-size="13" text-anchor="middle">No data available</text>`,
  ];
  return wrapSvg(chart, `${chart.title}. No data available.`, body);
}

/**
 * Densifies sparse histories with monotone cubic interpolation of each layer's
 * values. Interpolating values, not stacked edges, keeps layers from crossing:
 * a monotone curve between two non-negative points stays non-negative.
 */
function smoothColumns(
  xs: readonly number[],
  layers: readonly (readonly number[])[],
): { xs: number[]; layers: number[][] } {
  const plain = { xs: [...xs], layers: layers.map((layer) => [...layer]) };
  if (xs.length < 3) return plain;
  for (let index = 1; index < xs.length; index++) {
    if (!(xs[index]! - xs[index - 1]! >= SMOOTH_MIN_SEGMENT_PX)) return plain;
  }
  const steps = xs
    .slice(1)
    .map((x, index) => Math.ceil((x - xs[index]!) / SMOOTH_STEP_PX));
  const denseXs: number[] = [];
  for (let segment = 0; segment < xs.length - 1; segment++) {
    for (let step = 0; step < steps[segment]!; step++) {
      denseXs.push(
        xs[segment]! +
          ((xs[segment + 1]! - xs[segment]!) * step) / steps[segment]!,
      );
    }
  }
  denseXs.push(xs[xs.length - 1]!);
  const denseLayers = layers.map((values) => {
    const tangents = monotoneTangents(xs, values);
    const dense: number[] = [];
    for (let segment = 0; segment < xs.length - 1; segment++) {
      const span = xs[segment + 1]! - xs[segment]!;
      for (let step = 0; step < steps[segment]!; step++) {
        const t = step / steps[segment]!;
        const t2 = t * t;
        const t3 = t2 * t;
        const value =
          (2 * t3 - 3 * t2 + 1) * values[segment]! +
          (t3 - 2 * t2 + t) * span * tangents[segment]! +
          (-2 * t3 + 3 * t2) * values[segment + 1]! +
          (t3 - t2) * span * tangents[segment + 1]!;
        dense.push(Math.max(0, value));
      }
    }
    dense.push(values[values.length - 1]!);
    return dense;
  });
  return { xs: denseXs, layers: denseLayers };
}

/** Fritsch–Carlson tangents: the curve never overshoots its data points. */
function monotoneTangents(
  xs: readonly number[],
  ys: readonly number[],
): number[] {
  const count = xs.length;
  const slopes: number[] = [];
  for (let index = 0; index < count - 1; index++) {
    slopes.push((ys[index + 1]! - ys[index]!) / (xs[index + 1]! - xs[index]!));
  }
  const tangents = new Array<number>(count);
  tangents[0] = slopes[0]!;
  tangents[count - 1] = slopes[count - 2]!;
  for (let index = 1; index < count - 1; index++) {
    const before = slopes[index - 1]!;
    const after = slopes[index]!;
    tangents[index] = before * after <= 0 ? 0 : (before + after) / 2;
  }
  for (let index = 0; index < count - 1; index++) {
    const slope = slopes[index]!;
    if (slope === 0) {
      tangents[index] = 0;
      tangents[index + 1] = 0;
      continue;
    }
    const a = tangents[index]! / slope;
    const b = tangents[index + 1]! / slope;
    const magnitude = a * a + b * b;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      tangents[index] = scale * a * slope;
      tangents[index + 1] = scale * b * slope;
    }
  }
  return tangents;
}

function createLayout(
  width: number,
  height: number,
  series: readonly ChartSeries[],
  hasFooter: boolean,
  plotOnly: boolean,
): Layout {
  const compact = width < 480;
  const padding = compact ? 16 : 24;
  const titleSize = compact ? 14 : 16;
  const legendFontSize = compact ? 10.5 : 11.5;
  const inner = width - padding * 2;

  const legendRows: LegendItem[][] = [];
  let row: LegendItem[] = [];
  let rowWidth = 0;
  for (const entry of series) {
    const label = truncateLabel(entry.label, inner * 0.6, legendFontSize);
    const itemWidth = LEGEND_DOT + 6 + measureLabel(label, legendFontSize);
    if (row.length > 0 && rowWidth + LEGEND_GAP + itemWidth > inner) {
      legendRows.push(row);
      row = [];
      rowWidth = 0;
    }
    rowWidth += (row.length > 0 ? LEGEND_GAP : 0) + itemWidth;
    row.push({
      label,
      fullLabel: entry.label,
      color: entry.color,
      width: itemWidth,
    });
  }
  if (row.length > 0) legendRows.push(row);

  const footerBaseline = height - padding;
  const footerSpace = hasFooter ? FOOTER_SIZE + 14 : 0;
  const legendHeight = legendRows.length * LEGEND_ROW;
  const legendTop = height - padding - footerSpace - legendHeight;
  const plotTop = plotOnly ? 10 : padding + titleSize + 22;
  const plotBottom = plotOnly
    ? Math.max(plotTop + 60, height - 26)
    : Math.max(plotTop + 60, legendTop - (legendRows.length > 0 ? 34 : 26));
  return {
    width,
    height,
    padding,
    titleSize,
    legendFontSize,
    legendTop,
    legendRows,
    footerBaseline,
    plotLeft: compact ? 42 : 52,
    plotRight: width - padding,
    plotTop,
    plotBottom,
  };
}

function background(chart: Prepared): string {
  return `<rect width="${chart.width}" height="${chart.height}" fill="${chart.theme.chart.surface}"/>`;
}

function titleText(chart: Prepared): string {
  if (chart.plotOnly) return "";
  const { layout, theme } = chart;
  const text = truncateLabel(
    chart.title,
    layout.width - layout.padding * 2,
    layout.titleSize,
  );
  return `<text x="${layout.padding}" y="${layout.padding + layout.titleSize}" fill="${theme.chart.ink}" font-size="${layout.titleSize}" font-weight="600">${escapeXml(text)}</text>`;
}

function yAxis(
  ticks: readonly number[],
  yAt: (value: number) => number,
  chart: Prepared,
  percent: boolean,
): string {
  const { layout, theme } = chart;
  const parts: string[] = [];
  for (const tick of ticks) {
    const y = round2(yAt(tick));
    const dash = tick === 0 ? "" : ' stroke-dasharray="3 4"';
    parts.push(
      `<line x1="${layout.plotLeft}" y1="${y}" x2="${layout.plotRight}" y2="${y}" stroke="${theme.chart.grid}" stroke-width="1"${dash}/>`,
      `<text x="${layout.plotLeft - 10}" y="${round2(y + 3.5)}" fill="${theme.chart.mutedInk}" font-size="${TICK_SIZE}" text-anchor="end">${escapeXml(percent ? formatPercent(tick) : formatValue(tick))}</text>`,
    );
  }
  return parts.join("\n");
}

function xAxisLabels(
  timestamps: readonly string[],
  times: readonly number[],
  timed: boolean,
  timeMin: number,
  timeMax: number,
  chart: Prepared,
): string {
  const { layout } = chart;
  const plotWidth = layout.plotRight - layout.plotLeft;
  if (timestamps.length === 1) {
    return tickLabel(
      layout.plotLeft + plotWidth / 2,
      formatDateTick(times[0] ?? Number.NaN, 0),
      "middle",
      chart,
    );
  }
  const count = Math.max(2, Math.min(7, Math.floor(plotWidth / 85)));
  const span = timed ? timeMax - timeMin : 0;
  const parts: string[] = [];
  let previous = "";
  for (let tick = 0; tick < count; tick++) {
    const index = Math.round((tick * (timestamps.length - 1)) / (count - 1));
    const label = timed
      ? formatDateTick(times[index] ?? Number.NaN, span)
      : (timestamps[index] ?? "").slice(0, 10);
    if (label === "" || label === previous) continue;
    previous = label;
    const x = timed
      ? layout.plotLeft +
        ((times[index]! - timeMin) / (timeMax - timeMin)) * plotWidth
      : layout.plotLeft + (index / (timestamps.length - 1)) * plotWidth;
    parts.push(tickLabel(x, label, edgeAnchor(x, layout), chart));
  }
  return parts.join("\n");
}

function xAxisLabelsSurvival(
  xMax: number,
  xAt: (years: number) => number,
  chart: Prepared,
): string {
  const parts: string[] = [];
  const step = xMax <= 6 ? 1 : Math.ceil(xMax / 6);
  for (let value = 0; value <= xMax + 1e-9; value += step) {
    const x = xAt(value);
    parts.push(tickLabel(x, `${value}y`, edgeAnchor(x, chart.layout), chart));
  }
  return parts.join("\n");
}

function tickLabel(
  x: number,
  label: string,
  anchor: string,
  chart: Prepared,
): string {
  return `<text x="${round2(x)}" y="${chart.layout.plotBottom + 20}" fill="${chart.theme.chart.mutedInk}" font-size="${TICK_SIZE}" text-anchor="${anchor}">${escapeXml(label)}</text>`;
}

function edgeAnchor(x: number, layout: Layout): string {
  if (x < layout.plotLeft + 18) return "start";
  if (x > layout.plotRight - 18) return "end";
  return "middle";
}

function legend(chart: Prepared): string {
  const { layout, theme } = chart;
  const parts: string[] = [];
  layout.legendRows.forEach((row, rowIndex) => {
    const rowWidth =
      row.reduce((sum, item) => sum + item.width, 0) +
      LEGEND_GAP * (row.length - 1);
    let x = (layout.width - rowWidth) / 2;
    const y = layout.legendTop + rowIndex * LEGEND_ROW + LEGEND_ROW / 2;
    for (const item of row) {
      parts.push(
        `<g><title>${escapeXml(item.fullLabel)}</title><circle cx="${round2(x + LEGEND_DOT / 2)}" cy="${round2(y)}" r="${LEGEND_DOT / 2}" fill="${item.color}"/><text x="${round2(x + LEGEND_DOT + 6)}" y="${round2(y + layout.legendFontSize * 0.36)}" fill="${theme.chart.bodyInk}" font-size="${layout.legendFontSize}">${escapeXml(item.label)}</text></g>`,
      );
      x += item.width + LEGEND_GAP;
    }
  });
  return parts.join("\n");
}

function footerText(chart: Prepared): string {
  const { layout, theme, footer } = chart;
  if (footer === null) return "";
  const available = layout.width - layout.padding * 2;
  const range = footer.range === "" ? "" : `  ·  ${footer.range}`;
  const insight = truncateLabel(
    footer.insight,
    available - measureLabel(range, FOOTER_SIZE),
    FOOTER_SIZE,
  );
  const rangeSpan =
    range === ""
      ? ""
      : `<tspan fill="${theme.chart.mutedInk}" font-weight="400">${escapeXml(range)}</tspan>`;
  return `<text x="${layout.padding}" y="${layout.footerBaseline}" fill="${theme.chart.bodyInk}" font-size="${FOOTER_SIZE}" font-weight="500" xml:space="preserve">${escapeXml(insight)}${rangeSpan}</text>`;
}

/** One sentence about the latest snapshot: the newest cohort, or the largest series otherwise. */
function stackedFooter(
  key: keyof Datasets,
  source: Series,
  series: readonly ChartSeries[],
  anyHidden: boolean,
): Footer | null {
  const last = source.ts.length - 1;
  if (last < 0 || key === "survival") return null;
  const insight = seriesInsight(
    key,
    series,
    last,
    anyHidden ? "the lines shown" : "current lines",
  );
  if (insight === null) return null;
  const first = parseTimestamp(source.ts[0] ?? "");
  const end = parseTimestamp(source.ts[last] ?? "");
  const range =
    Number.isFinite(first) && Number.isFinite(end)
      ? formatMonthYear(first) === formatMonthYear(end)
        ? formatMonthYear(end)
        : `${formatMonthYear(first)} to ${formatMonthYear(end)}`
      : "";
  return { insight, range };
}

function summaryForStacked(
  chart: Prepared,
  timestamps: readonly string[],
): string {
  const start = timestamps[0] ?? "";
  const end = timestamps[timestamps.length - 1] ?? "";
  const range =
    start === end
      ? start.slice(0, 10)
      : `${start.slice(0, 10)} to ${end.slice(0, 10)}`;
  const labels = chart.series.map((entry) => entry.label).join(", ");
  const insight = chart.footer === null ? "" : ` ${chart.footer.insight}`;
  return `${chart.title}. ${range}. Visible series: ${labels}.${insight}`;
}

function wrapSvg(
  chart: Prepared,
  description: string,
  body: readonly string[],
): string {
  const { width, height, title } = chart;
  const id = `aegeus-chart-${stableId(`${width}x${height}:${title}:${description}:${body.join("\n")}`)}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${id}-title ${id}-desc" font-family="${FONT_FAMILY}">`,
    `<title id="${id}-title">${escapeXml(title)}</title>`,
    `<desc id="${id}-desc">${escapeXml(description)}</desc>`,
    ...body.filter((part) => part !== ""),
    "</svg>",
  ].join("\n");
}

function stableId(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function dimension(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return clamp(Math.round(value), minimum, maximum);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/** The last year on the survival chart's x axis. */
export function survivalYearsAxis(curve: readonly SurvivalPoint[]): number {
  return Math.max(1, Math.ceil(curve[curve.length - 1]?.years ?? 0));
}
