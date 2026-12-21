import type { Datasets, Series } from "../analysis/datasets";
import {
  chartSeries,
  downsampleCurve,
  sampleIndices,
  survivalCurve,
  type ChartSeries,
} from "./series";
import {
  escapeXml,
  formatDateTick,
  formatPercent,
  formatValue,
  formatYearTick,
  niceTicks,
  parseTimestamp,
  pathFromPoints,
  round2,
  truncateLabel,
} from "./svg";

export { chartSeries, survivalCurve };
export type { ChartSeries, SurvivalPoint } from "./series";

export interface ChartOptions {
  width?: number;
  height?: number;
  normalized?: boolean;
  hidden?: string[];
}

const TITLES: Record<keyof Datasets, string> = {
  authors: "Lines of code by author",
  cohorts: "Lines of code by cohort",
  domains: "Lines of code by email domain",
  dirs: "Lines of code by directory",
  exts: "Lines of code by file extension",
  survival: "% of lines still present in code after n years",
};

const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const INK = "#0f172a";
const BODY_INK = "#334155";
const MUTED_INK = "#64748b";
const GRID = "#e2e8f0";
const AXIS = "#cbd5e1";
const ACCENT = "#087f73";

interface Layout {
  width: number;
  height: number;
  padding: number;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  titleSize: number;
  legendColumns: number;
  legendColumnWidth: number;
  legendHeight: number;
}

export function renderChart(
  data: Datasets,
  key: keyof Datasets,
  options: ChartOptions = {},
): string {
  const width = dimension(options.width, 720, 280, 2400);
  const height = dimension(options.height, 420, 220, 1600);
  const title = TITLES[key] ?? "Chart";
  if (key === "survival") {
    return renderSurvival(data.survival, width, height, title);
  }

  const hidden = new Set(options.hidden ?? []);
  const source = data[key];
  if (source === undefined) return renderEmpty(width, height, title);
  const series = chartSeries(data, key).filter(
    (entry) => !hidden.has(entry.label),
  );
  return renderStacked(
    source,
    series,
    width,
    height,
    title,
    options.normalized === true,
  );
}

function renderStacked(
  source: Series,
  series: readonly ChartSeries[],
  width: number,
  height: number,
  title: string,
  normalized: boolean,
): string {
  const timestamps = source.ts;
  if (series.length === 0 || timestamps.length === 0) {
    return renderEmpty(width, height, title);
  }

  const layout = createLayout(width, height, series.length);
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

  const columns = indices.map((index) => {
    const values = series.map((entry) => entry.values[index] ?? 0);
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!normalized) return { values, total };
    if (total <= 0) return { values: values.map(() => 0), total: 0 };
    return { values: values.map((value) => (value / total) * 100), total: 100 };
  });
  const maximum = normalized
    ? 100
    : columns.reduce((top, column) => Math.max(top, column.total), 0);
  if (!(maximum > 0)) return renderEmpty(width, height, title);

  const ticks = normalized ? [0, 25, 50, 75, 100] : niceTicks(maximum, 4);
  const yMax = ticks[ticks.length - 1]!;
  const yAt = (value: number): number =>
    layout.plotBottom - (value / yMax) * plotHeight;

  const body: string[] = [];
  body.push(background(width, height));
  body.push(titleText(title, layout));
  body.push(yAxisLabels(ticks, yAt, layout, normalized));
  body.push(xAxisLabels(timestamps, times, timed, timeMin, timeMax, layout));

  if (indices.length === 1) {
    const x = xAt(indices[0]!);
    let base = 0;
    const barWidth = Math.min(12, Math.max(4, plotWidth * 0.04));
    for (let layer = 0; layer < series.length; layer++) {
      const value = columns[0]!.values[layer] ?? 0;
      const top = base + value;
      const y = yAt(top);
      const yBase = yAt(base);
      body.push(
        `<rect x="${round2(x - barWidth / 2)}" y="${round2(y)}" width="${round2(barWidth)}" height="${round2(Math.max(0, yBase - y))}" fill="${series[layer]!.color}" fill-opacity="0.88" stroke="#ffffff" stroke-width="0.8"/>`,
      );
      base = top;
    }
  } else {
    let base = indices.map(() => 0);
    for (let layer = 0; layer < series.length; layer++) {
      const tops = base.map(
        (value, position) => value + (columns[position]!.values[layer] ?? 0),
      );
      const upper = tops.map((value, position) => ({
        x: xAt(indices[position]!),
        y: yAt(value),
      }));
      const lower = base
        .map((value, position) => ({
          x: xAt(indices[position]!),
          y: yAt(value),
        }))
        .reverse();
      const path = `${pathFromPoints(upper)} L${round2(lower[0]!.x)} ${round2(lower[0]!.y)} ${pathFromPoints(lower.slice(1)).replace(/^M/, "L")} Z`;
      body.push(
        `<path d="${path}" fill="${series[layer]!.color}" fill-opacity="0.86" stroke="#ffffff" stroke-width="0.8" stroke-linejoin="round"/>`,
      );
      base = tops;
    }
  }

  body.push(legend(series, layout));
  body.push(axisLine(layout));
  return wrapSvg(
    width,
    height,
    title,
    summaryForStacked(title, timestamps, series),
    body,
  );
}

function renderSurvival(
  data: Datasets["survival"],
  width: number,
  height: number,
  title: string,
): string {
  const curve = survivalCurve(data);
  if (curve.length === 0) return renderEmpty(width, height, title);

  const legendSeries: ChartSeries[] = [
    { label: "All lines", color: ACCENT, values: [] },
  ];
  const layout = createLayout(width, height, 1);
  const plotWidth = layout.plotRight - layout.plotLeft;
  const plotHeight = layout.plotBottom - layout.plotTop;
  const maxPoints = clamp(Math.round(plotWidth * 2), 400, 4000);
  const points = downsampleCurve(curve, maxPoints);
  const last = curve[curve.length - 1]!;
  const xMax = Math.max(1, Math.ceil(last.years));
  const xAt = (years: number): number =>
    layout.plotLeft + (years / xMax) * plotWidth;
  const yAt = (percent: number): number =>
    layout.plotBottom - (percent / 100) * plotHeight;
  const ticks = [0, 25, 50, 75, 100];

  const body: string[] = [];
  body.push(background(width, height));
  body.push(titleText(title, layout));
  body.push(yAxisLabels(ticks, yAt, layout, true));
  body.push(xAxisLabelsSurvival(xMax, xAt, layout));

  const upper = points.map((point) => ({
    x: xAt(point.years),
    y: yAt(point.percent),
  }));
  if (upper.length === 1) {
    const point = upper[0]!;
    body.push(
      `<circle cx="${round2(point.x)}" cy="${round2(point.y)}" r="3.5" fill="${ACCENT}"/>`,
    );
  } else {
    const lower = [
      ...upper.map((point) => ({ x: point.x, y: layout.plotBottom })),
    ].reverse();
    const path = `${pathFromPoints(upper)} L${round2(lower[0]!.x)} ${round2(lower[0]!.y)} ${pathFromPoints(lower.slice(1)).replace(/^M/, "L")} Z`;
    body.push(
      `<path d="${path}" fill="${ACCENT}" fill-opacity="0.12" stroke="none"/>`,
    );
    body.push(
      `<path d="${pathFromPoints(upper)}" fill="none" stroke="${ACCENT}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
    const start = upper[0]!;
    const end = upper[upper.length - 1]!;
    body.push(
      `<circle cx="${round2(start.x)}" cy="${round2(start.y)}" r="2.6" fill="${ACCENT}"/>`,
      `<circle cx="${round2(end.x)}" cy="${round2(end.y)}" r="2.6" fill="${ACCENT}"/>`,
    );
  }

  body.push(legend(legendSeries, layout));
  body.push(axisLine(layout));
  return wrapSvg(
    width,
    height,
    title,
    `${title}. ${formatPercent(curve[0]!.percent)} at ${formatYearTick(curve[0]!.years)} ${curve[0]!.years === 1 ? "year" : "years"}, ${formatPercent(last.percent)} at ${formatYearTick(last.years)} ${last.years === 1 ? "year" : "years"}.`,
    body,
  );
}

function createLayout(
  width: number,
  height: number,
  seriesCount: number,
): Layout {
  const padding = width < 480 ? 14 : 22;
  const titleSize = width < 480 ? 15 : 17;
  const inner = width - padding * 2;
  const minimumColumn = width < 480 ? 130 : 165;
  const maximumColumns = Math.max(
    1,
    Math.min(4, Math.floor(inner / minimumColumn)),
  );
  const legendColumns =
    seriesCount === 0
      ? 1
      : Math.max(
          1,
          Math.min(
            maximumColumns,
            seriesCount,
            Math.ceil(Math.sqrt(seriesCount)),
          ),
        );
  const rows = seriesCount === 0 ? 0 : Math.ceil(seriesCount / legendColumns);
  const legendHeight = rows === 0 ? 0 : rows * 20 + 6;
  const legendTop = height - padding - legendHeight;
  const plotTop = padding + titleSize + 20;
  const plotBottom = Math.max(plotTop + 60, legendTop - 28);
  return {
    width,
    height,
    padding,
    plotLeft: width < 480 ? 44 : 56,
    plotRight: width - padding,
    plotTop,
    plotBottom,
    titleSize,
    legendColumns,
    legendColumnWidth: inner / legendColumns,
    legendHeight,
  };
}

function background(width: number, height: number): string {
  return `<rect width="${width}" height="${height}" fill="#ffffff"/>`;
}

function titleText(title: string, layout: Layout): string {
  const text = truncateLabel(
    title,
    layout.width - layout.padding * 2,
    layout.titleSize,
  );
  return `<text x="${layout.padding}" y="${layout.padding + layout.titleSize}" fill="${INK}" font-size="${layout.titleSize}" font-weight="600">${escapeXml(text)}</text>`;
}

function yAxisLabels(
  ticks: readonly number[],
  yAt: (value: number) => number,
  layout: Layout,
  percent: boolean,
): string {
  const parts: string[] = [];
  for (const tick of ticks) {
    const y = yAt(tick);
    parts.push(
      `<line x1="${layout.plotLeft}" y1="${round2(y)}" x2="${layout.plotRight}" y2="${round2(y)}" stroke="${tick === 0 ? AXIS : GRID}" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${layout.plotLeft - 8}" y="${round2(y + 3.5)}" fill="${MUTED_INK}" font-size="11" text-anchor="end">${escapeXml(percent ? formatPercent(tick) : formatValue(tick))}</text>`,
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
  layout: Layout,
): string {
  if (timestamps.length === 0) return "";
  const plotWidth = layout.plotRight - layout.plotLeft;
  if (timestamps.length === 1) {
    const span = 0;
    return `<text x="${round2(layout.plotLeft + plotWidth / 2)}" y="${layout.plotBottom + 17}" fill="${MUTED_INK}" font-size="11" text-anchor="middle">${escapeXml(formatDateTick(times[0] ?? Number.NaN, span))}</text>`;
  }
  const count = Math.max(2, Math.min(7, Math.floor(plotWidth / 85)));
  const indices: number[] = [];
  for (let tick = 0; tick < count; tick++) {
    indices.push(Math.round((tick * (timestamps.length - 1)) / (count - 1)));
  }
  const span = timed ? timeMax - timeMin : 0;
  const parts: string[] = [];
  let previous = "";
  for (const index of indices) {
    const label = timed
      ? formatDateTick(times[index] ?? Number.NaN, span)
      : (timestamps[index] ?? "").slice(0, 10);
    if (label === "" || label === previous) continue;
    previous = label;
    const x = timed
      ? layout.plotLeft +
        ((times[index]! - timeMin) / (timeMax - timeMin)) * plotWidth
      : layout.plotLeft + (index / (timestamps.length - 1)) * plotWidth;
    const anchor =
      x < layout.plotLeft + 18
        ? "start"
        : x > layout.plotRight - 18
          ? "end"
          : "middle";
    parts.push(
      `<text x="${round2(x)}" y="${layout.plotBottom + 17}" fill="${MUTED_INK}" font-size="11" text-anchor="${anchor}">${escapeXml(label)}</text>`,
    );
  }
  return parts.join("\n");
}

function xAxisLabelsSurvival(
  xMax: number,
  xAt: (years: number) => number,
  layout: Layout,
): string {
  const parts: string[] = [];
  const step = xMax <= 5 ? 1 : Math.ceil(xMax / 5);
  for (let value = 0; value <= xMax + 1e-9; value += step) {
    const x = xAt(value);
    const anchor =
      value === 0 ? "start" : value >= xMax - 1e-9 ? "end" : "middle";
    parts.push(
      `<text x="${round2(x)}" y="${layout.plotBottom + 17}" fill="${MUTED_INK}" font-size="11" text-anchor="${anchor}">${escapeXml(formatYearTick(value))}</text>`,
    );
  }
  return parts.join("\n");
}

function legend(series: readonly ChartSeries[], layout: Layout): string {
  if (series.length === 0) return "";
  const fontSize = layout.width < 480 ? 10.5 : 11.5;
  const parts: string[] = [];
  const top = layout.height - layout.padding - layout.legendHeight + 6;
  for (let index = 0; index < series.length; index++) {
    const column = index % layout.legendColumns;
    const row = Math.floor(index / layout.legendColumns);
    const x = layout.padding + column * layout.legendColumnWidth;
    const y = top + row * 20;
    const entry = series[index]!;
    const label = truncateLabel(
      entry.label,
      layout.legendColumnWidth - 20,
      fontSize,
    );
    parts.push(
      `<g><title>${escapeXml(entry.label)}</title><rect x="${round2(x)}" y="${round2(y)}" width="10" height="10" rx="2" fill="${entry.color}"/><text x="${round2(x + 15)}" y="${round2(y + 9)}" fill="${BODY_INK}" font-size="${fontSize}">${escapeXml(label)}</text></g>`,
    );
  }
  return parts.join("\n");
}

function axisLine(layout: Layout): string {
  return `<line x1="${layout.plotLeft}" y1="${layout.plotBottom}" x2="${layout.plotRight}" y2="${layout.plotBottom}" stroke="${AXIS}" stroke-width="1"/>`;
}

function renderEmpty(width: number, height: number, title: string): string {
  const layout = createLayout(width, height, 0);
  const body = [
    background(width, height),
    titleText(title, layout),
    `<text x="${round2(width / 2)}" y="${round2((layout.plotTop + height) / 2)}" fill="${MUTED_INK}" font-size="13" text-anchor="middle">No data available</text>`,
  ];
  return wrapSvg(width, height, title, `${title}. No data available.`, body);
}

function summaryForStacked(
  title: string,
  timestamps: readonly string[],
  series: readonly ChartSeries[],
): string {
  const start = timestamps[0] ?? "";
  const end = timestamps[timestamps.length - 1] ?? "";
  const range =
    start === end
      ? start.slice(0, 10)
      : `${start.slice(0, 10)} to ${end.slice(0, 10)}`;
  const labels = series.map((entry) => entry.label).join(", ");
  return `${title}. ${range}. Visible series: ${labels}.`;
}

function wrapSvg(
  width: number,
  height: number,
  title: string,
  description: string,
  body: readonly string[],
): string {
  const id = `theseus-chart-${stableId(`${width}x${height}:${title}:${description}:${body.join("\n")}`)}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="${id}-title ${id}-desc" font-family="${FONT_FAMILY}">`,
    `<title id="${id}-title">${escapeXml(title)}</title>`,
    `<desc id="${id}-desc">${escapeXml(description)}</desc>`,
    ...body,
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
