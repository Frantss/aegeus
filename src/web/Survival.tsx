/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  formatDuration,
  renderChart,
  survivalYearsAxis,
  type ChartOptions,
  type ThemeName,
} from "../charts";
import {
  ChartCursor,
  ChartDot,
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
import { useElementWidth } from "./components";
import { chartHeight } from "./MainChart";
import {
  halfLife,
  sortedCurve,
  survivalAt,
  survivalPercentAt,
} from "./overview";

const MONTH = 1 / 12;

/** The survival curve with a readout that follows the pointer or the arrow keys. */
export function SurvivalPanel(props: { data: Datasets; theme: ThemeName }) {
  const [width, measure] = useElementWidth(880);
  const height = () => chartHeight(width());
  const curve = createMemo(() => sortedCurve(props.data));
  const lastYears = () => curve()[curve().length - 1]?.years ?? 0;
  const options = createMemo((): ChartOptions => ({
    width: width(),
    height: height(),
    theme: props.theme,
    plotOnly: true,
  }));
  const markup = createMemo(() =>
    renderChart(props.data, "survival", options()),
  );
  const area = createMemo(() =>
    chartPlotArea(props.data, "survival", options()),
  );

  /** Where a duration and a share sit on the chart, in percent of its box. */
  const position = (years: number, percent: number) => {
    const plot = area();
    const x =
      plot.plotLeft +
      (years / survivalYearsAxis(curve())) * (plot.plotRight - plot.plotLeft);
    const y =
      plot.plotBottom - (percent / 100) * (plot.plotBottom - plot.plotTop);
    return {
      left: `${(x / width()) * 100}%`,
      top: `${(y / height()) * 100}%`,
      px: x,
      py: y,
    };
  };

  const half = createMemo(() => halfLife(curve()));
  const halfPoint = createMemo(() => {
    const years = half();
    if (years === null) return null;
    return {
      ...position(years, 50),
      label: `Half gone at ${formatDuration(years)}`,
    };
  });

  const stats = createMemo(() => {
    const rows: { label: string; value: string }[] = [];
    for (const [label, years] of [
      ["Left after 1 year", 1],
      ["Left after 3 years", 3],
    ] as const) {
      const percent = survivalAt(curve(), years);
      if (percent !== null) {
        rows.push({ label, value: `${Math.round(percent)}%` });
      }
    }
    return rows;
  });

  const clampYears = (years: number) =>
    Math.min(lastYears(), Math.max(0, years));
  const hover = useChartHover<number>({
    pick: (x) => {
      const plot = area();
      const fraction =
        (x - plot.plotLeft) / Math.max(1, plot.plotRight - plot.plotLeft);
      return clampYears(fraction * survivalYearsAxis(curve()));
    },
    step: (current, key) => {
      const now = current ?? half() ?? 0;
      const moves: Record<string, number> = {
        ArrowRight: now + MONTH,
        ArrowUp: now + MONTH,
        ArrowLeft: now - MONTH,
        ArrowDown: now - MONTH,
        PageUp: now + 1,
        PageDown: now - 1,
        Home: 0,
        End: lastYears(),
      };
      return key in moves ? clampYears(moves[key]!) : undefined;
    },
    start: () => half() ?? 0,
  });

  const readout = createMemo((): ReadoutContent | null => {
    const years = hover.active();
    if (years === null) return null;
    const percent = survivalPercentAt(curve(), years);
    if (percent === null) return null;
    const point = position(years, percent);
    return {
      title:
        years < MONTH / 2 ? "When added" : `After ${formatDuration(years)}`,
      rows: [{ label: "Still present", value: `${percent.toFixed(1)}%` }],
      x: point.px,
      y: point.py,
    };
  });

  return (
    <Show
      when={curve().length > 0}
      fallback={<p class="card-empty">This report has no survival data.</p>}
    >
      <div
        class="chart-host"
        ref={(element) => {
          measure(element);
          hover.host(element);
        }}
        style={{ height: `${height()}px` }}
        tabindex="0"
        aria-label="Share of lines still present after each year. Left and right arrow keys move by a month."
        onPointerMove={hover.handlers.onPointerMove}
        onPointerDown={hover.handlers.onPointerDown}
        onPointerLeave={hover.handlers.onPointerLeave}
        onKeyDown={hover.handlers.onKeyDown}
        onFocusIn={hover.handlers.onFocusIn}
        onFocusOut={hover.handlers.onFocusOut}
      >
        <div class="chart-svg" innerHTML={markup()} />
        <Show when={halfPoint()}>
          {(point) => (
            <>
              <span
                class="half-dot"
                style={{ left: point().left, top: point().top }}
                aria-hidden="true"
              />
              <Show when={readout() === null}>
                <span
                  class="half-label"
                  style={{ left: point().left, top: point().top }}
                  aria-hidden="true"
                >
                  {point().label}
                </span>
              </Show>
            </>
          )}
        </Show>
        <Show when={readout()}>
          {(content) => (
            <>
              <ChartCursor
                x={content().x}
                top={area().plotTop}
                bottom={area().plotBottom}
              />
              <ChartDot x={content().x} y={content().y} />
            </>
          )}
        </Show>
        <ChartReadout
          content={readout()}
          width={width()}
          height={height()}
          announce={hover.fromKeyboard()}
        />
      </div>
      <Show when={stats().length > 0}>
        <dl class="survival-stats">
          <For each={stats()}>
            {(stat) => (
              <div class="survival-stat">
                <dt>{stat.label}</dt>
                <dd>{stat.value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
    </Show>
  );
}
