/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  formatDuration,
  renderChart,
  survivalYearsAxis,
  type ChartOptions,
  type ThemeName,
} from "../charts";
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
  const [cursor, setCursor] = createSignal<number | null>(null);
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
      x: (x / width()) * 100,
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

  const readout = createMemo(() => {
    const years = cursor();
    if (years === null) return null;
    const percent = survivalPercentAt(curve(), years);
    if (percent === null) return null;
    const plot = area();
    return {
      ...position(years, percent),
      markerTop: `${(plot.plotTop / height()) * 100}%`,
      markerBottom: `${((height() - plot.plotBottom) / height()) * 100}%`,
      after:
        years < MONTH / 2 ? "When added" : `After ${formatDuration(years)}`,
      percent: `${Math.round(percent)}%`,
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

  function yearsAt(clientX: number, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    const scale = rect.width > 0 ? width() / rect.width : 1;
    const plot = area();
    const fraction =
      ((clientX - rect.left) * scale - plot.plotLeft) /
      Math.max(1, plot.plotRight - plot.plotLeft);
    const years = fraction * survivalYearsAxis(curve());
    return Math.min(lastYears(), Math.max(0, years));
  }

  function onKeyDown(event: KeyboardEvent) {
    const current = cursor() ?? half() ?? 0;
    let next: number;
    if (event.key === "ArrowRight" || event.key === "ArrowUp")
      next = current + MONTH;
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown")
      next = current - MONTH;
    else if (event.key === "PageUp") next = current + 1;
    else if (event.key === "PageDown") next = current - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = lastYears();
    else if (event.key === "Escape") {
      setCursor(null);
      return;
    } else return;
    event.preventDefault();
    setCursor(Math.min(lastYears(), Math.max(0, next)));
  }

  return (
    <Show
      when={curve().length > 0}
      fallback={<p class="card-empty">This report has no survival data.</p>}
    >
      <div
        class="chart-host"
        ref={measure}
        style={{ height: `${height()}px` }}
        tabindex="0"
        aria-label="Share of lines still present after each year. Left and right arrow keys move by a month."
        aria-describedby="survival-reading"
        onPointerMove={(event) =>
          setCursor(yearsAt(event.clientX, event.currentTarget))
        }
        onPointerLeave={() => setCursor(null)}
        onFocus={() => setCursor(cursor() ?? half() ?? 0)}
        onBlur={() => setCursor(null)}
        onKeyDown={onKeyDown}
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
          {(box) => (
            <>
              <span
                class="marker marker-hover"
                style={{
                  left: box().left,
                  top: box().markerTop,
                  bottom: box().markerBottom,
                }}
                aria-hidden="true"
              />
              <span
                class="cursor-dot"
                style={{ left: box().left, top: box().top }}
                aria-hidden="true"
              />
              <div
                class="readout"
                data-side={box().x > 50 ? "left" : "right"}
                style={{ left: box().left, top: box().markerTop }}
                aria-hidden="true"
              >
                <p class="readout-date">{box().after}</p>
                <p class="readout-row">
                  <span class="readout-label">Still present</span>
                  <span class="readout-value">{box().percent}</span>
                </p>
              </div>
            </>
          )}
        </Show>
      </div>
      <p class="sr-only" id="survival-reading" aria-live="polite">
        {readout() === null
          ? ""
          : `${readout()!.after}, ${readout()!.percent} of lines are still present.`}
      </p>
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
