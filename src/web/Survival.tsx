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
import { useElementWidth } from "./components";
import { halfLife, sortedCurve, survivalAt } from "./overview";

export function SurvivalPanel(props: { data: Datasets; theme: ThemeName }) {
  const [width, measure] = useElementWidth(760);
  const height = () => 220;
  const curve = createMemo(() => sortedCurve(props.data));
  const options = createMemo((): ChartOptions => ({
    width: width(),
    height: height(),
    theme: props.theme,
    plotOnly: true,
  }));
  const markup = createMemo(() =>
    renderChart(props.data, "survival", options()),
  );
  const half = createMemo(() => halfLife(curve()));
  const halfPoint = createMemo(() => {
    const years = half();
    if (years === null) return null;
    const plot = chartPlotArea(props.data, "survival", options());
    const x =
      plot.plotLeft +
      (years / survivalYearsAxis(curve())) * (plot.plotRight - plot.plotLeft);
    const y = (plot.plotTop + plot.plotBottom) / 2;
    return {
      left: `${(x / width()) * 100}%`,
      top: `${(y / height()) * 100}%`,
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

  return (
    <Show
      when={curve().length > 0}
      fallback={<p class="card-empty">This report has no survival data.</p>}
    >
      <div class="survival-body">
        <div
          class="survival-plot"
          ref={measure}
          style={{ height: `${height()}px` }}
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
                <span
                  class="half-label"
                  style={{ left: point().left, top: point().top }}
                  aria-hidden="true"
                >
                  {point().label}
                </span>
              </>
            )}
          </Show>
        </div>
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
      </div>
    </Show>
  );
}
