/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  formatDuration,
  renderChart,
  survivalInsight,
  survivalYearsAxis,
  type ChartOptions,
  type ThemeName,
} from "../charts";
import { Card, useElementWidth } from "./components";
import { halfLife, sortedCurve, survivalAt } from "./overview";

export function SurvivalCard(props: { data: Datasets; theme: ThemeName }) {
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
      ["Still present after 1 year", 1],
      ["After 3 years", 3],
    ] as const) {
      const percent = survivalAt(curve(), years);
      if (percent !== null) {
        rows.push({ label, value: `${Math.round(percent)}%` });
      }
    }
    return rows;
  });

  return (
    <Card
      id="survival"
      title="How long does code last?"
      subtitle="Share of lines still present after each year"
      footer={
        <Show when={curve().length > 0}>
          <strong>{survivalInsight(curve())}</strong>
        </Show>
      }
    >
      <Show
        when={curve().length > 0}
        fallback={
          <p class="card-empty">
            This report has no survival data. Aegeus records survival for lines
            from analyzed commits.
          </p>
        }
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
            <div class="survival-stat survival-stat-lead">
              <dt>Half-life</dt>
              <dd>
                {half() === null
                  ? `Over ${formatDuration(curve()[curve().length - 1]?.years ?? 0)}`
                  : formatDuration(half()!)}
              </dd>
            </div>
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
    </Card>
  );
}
