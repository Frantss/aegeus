/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  chartSeries,
  getTheme,
  renderChart,
  type ChartOptions,
  type SeriesKey,
  type ThemeName,
} from "../charts";
import { useElementWidth } from "./components";
import { formatCount, formatDate } from "./data";
import {
  indexAtFraction,
  sampleSeries,
  shortLabel,
  timeFraction,
  totalLinesAt,
} from "./overview";

interface TimeChartProps {
  /** What the chart draws. */
  data: Datasets;
  dataKey: SeriesKey;
  /** Stack shares instead of counts. */
  normalized?: boolean;
  /** The report's own data, for the total-lines strip under the chart. */
  source: Datasets;
  theme: ThemeName;
  label: string;
  stamps: readonly string[];
  times: readonly (number | null)[];
  selected: number;
  compare: number;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

/** A chart over snapshot time with a hover readout, snapshot markers and a time strip. */
export function TimeChart(props: TimeChartProps) {
  const [width, measure] = useElementWidth(880);
  const [hover, setHover] = createSignal<number | null>(null);
  const last = () => props.stamps.length - 1;
  const height = () => (width() < 480 ? 260 : width() < 720 ? 300 : 340);
  const options = createMemo((): ChartOptions => ({
    width: width(),
    height: height(),
    theme: props.theme,
    normalized: props.normalized === true,
    plotOnly: true,
  }));
  const series = createMemo(() =>
    chartSeries(props.data, props.dataKey, getTheme(props.theme)),
  );
  const area = createMemo(() =>
    chartPlotArea(props.data, props.dataKey, options()),
  );
  const markup = createMemo(() =>
    renderChart(props.data, props.dataKey, options()),
  );

  const xPercent = (index: number) => {
    const plot = area();
    const x =
      plot.plotLeft +
      timeFraction(props.times, index) * (plot.plotRight - plot.plotLeft);
    return (x / width()) * 100;
  };
  const markerBox = () => ({
    top: `${(area().plotTop / height()) * 100}%`,
    bottom: `${((height() - area().plotBottom) / height()) * 100}%`,
  });

  const readout = createMemo(() => {
    const index = hover();
    if (index === null) return null;
    const entries = series().map((entry) => ({
      label: shortLabel(props.dataKey, entry.label),
      color: entry.color,
      value: entry.values[index] ?? 0,
    }));
    const total = entries.reduce((sum, row) => sum + row.value, 0);
    const rows = entries
      .filter((row) => row.value > 0)
      .map((row) => ({
        ...row,
        text:
          props.normalized === true && total > 0
            ? `${Math.round((row.value / total) * 100)}%`
            : formatCount(row.value),
      }));
    if (props.dataKey === "cohorts") rows.reverse();
    else rows.sort((left, right) => right.value - left.value);
    return {
      date: formatDate(props.stamps[index]),
      rows,
      total: entries.length > 1 && props.normalized !== true ? total : null,
      left: xPercent(index),
    };
  });

  function indexAt(clientX: number, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    const scale = rect.width > 0 ? width() / rect.width : 1;
    const x = (clientX - rect.left) * scale;
    const plot = area();
    const fraction =
      (x - plot.plotLeft) / Math.max(1, plot.plotRight - plot.plotLeft);
    return indexAtFraction(props.times, Math.min(1, Math.max(0, fraction)));
  }

  function onKeyDown(event: KeyboardEvent) {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
    };
    let next: number;
    if (event.key in steps) next = props.selected + steps[event.key]!;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last();
    else return;
    event.preventDefault();
    setHover(null);
    props.onSelect(Math.min(last(), Math.max(0, next)));
  }

  return (
    <>
      <div
        class="chart-host"
        ref={measure}
        style={{ height: `${height()}px` }}
        tabindex="0"
        aria-label={`${props.label}. Left and right arrow keys move the selected snapshot.`}
        aria-describedby="chart-selection"
        onPointerMove={(event) =>
          setHover(indexAt(event.clientX, event.currentTarget))
        }
        onPointerLeave={() => setHover(null)}
        onClick={(event) => {
          setHover(null);
          props.onSelect(indexAt(event.clientX, event.currentTarget));
        }}
        onKeyDown={onKeyDown}
      >
        <div class="chart-svg" innerHTML={markup()} />
        <Show when={props.compare !== props.selected}>
          <span
            class="marker marker-compare"
            style={{ left: `${xPercent(props.compare)}%`, ...markerBox() }}
            aria-hidden="true"
          />
        </Show>
        <span
          class="marker marker-selected"
          style={{ left: `${xPercent(props.selected)}%`, ...markerBox() }}
          aria-hidden="true"
        />
        <Show when={readout()}>
          {(box) => (
            <>
              <span
                class="marker marker-hover"
                style={{ left: `${box().left}%`, ...markerBox() }}
                aria-hidden="true"
              />
              <div
                class="readout"
                data-side={box().left > 50 ? "left" : "right"}
                style={{ left: `${box().left}%`, top: markerBox().top }}
                aria-hidden="true"
              >
                <p class="readout-date">{box().date}</p>
                <For each={box().rows}>
                  {(row) => (
                    <p class="readout-row">
                      <span class="swatch" style={{ background: row.color }} />
                      <span class="readout-label">{row.label}</span>
                      <span class="readout-value">{row.text}</span>
                    </p>
                  )}
                </For>
                <Show when={box().total}>
                  {(total) => (
                    <p class="readout-row readout-total">
                      <span class="readout-label">Total</span>
                      <span class="readout-value">{formatCount(total())}</span>
                    </p>
                  )}
                </Show>
              </div>
            </>
          )}
        </Show>
      </div>
      <Show when={series().length > 1}>
        <ul class="legend-row" aria-label="Series">
          <For each={series()}>
            {(entry) => (
              <li class="legend-chip">
                <span class="swatch" style={{ background: entry.color }} />
                {shortLabel(props.dataKey, entry.label)}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <TimeStrip
        data={props.source}
        stamps={props.stamps}
        selected={props.selected}
        compare={props.compare}
        onSelect={props.onSelect}
        onCompare={props.onCompare}
      />
    </>
  );
}

interface TimeStripProps {
  data: Datasets;
  stamps: readonly string[];
  selected: number;
  compare: number;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

/** Total lines per snapshot with two handles: the comparison and the selected snapshot. */
function TimeStrip(props: TimeStripProps) {
  const last = () => Math.max(0, props.stamps.length - 1);
  const path = createMemo(() => {
    const values = sampleSeries(
      props.stamps.length,
      (index) => totalLinesAt(props.data, index),
      120,
    );
    const maximum = Math.max(1, ...values);
    return values
      .map(
        (value, index) =>
          `${index === 0 ? "M" : "L"}${values.length === 1 ? 500 : ((index * 1000) / (values.length - 1)).toFixed(1)} ${(100 - (value / maximum) * 92).toFixed(1)}`,
      )
      .join(" ");
  });
  const percent = (index: number) =>
    last() === 0 ? 100 : (index / last()) * 100;

  return (
    <div class="strip">
      <p class="sr-only" id="chart-selection" aria-live="polite">
        Selected {formatDate(props.stamps[props.selected])}, compared with{" "}
        {formatDate(props.stamps[props.compare])}.
      </p>
      <div class="strip-track">
        <svg
          class="strip-plot"
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <rect
            class="strip-band"
            x={percent(props.compare) * 10}
            y="0"
            width={Math.max(
              0,
              (percent(props.selected) - percent(props.compare)) * 10,
            )}
            height="100"
          />
          <path class="strip-area" d={`${path()} L1000 100 L0 100 Z`} />
          <path class="strip-line" d={path()} />
        </svg>
        <input
          class="strip-range strip-range-compare"
          type="range"
          min="0"
          max={last()}
          step="1"
          value={props.compare}
          aria-label="Comparison snapshot"
          aria-valuetext={formatDate(props.stamps[props.compare])}
          disabled={last() === 0}
          onInput={(event) =>
            props.onCompare(Number(event.currentTarget.value))
          }
        />
        <input
          class="strip-range strip-range-selected"
          type="range"
          min="0"
          max={last()}
          step="1"
          value={props.selected}
          aria-label="Selected snapshot"
          aria-valuetext={formatDate(props.stamps[props.selected])}
          disabled={last() === 0}
          onInput={(event) => props.onSelect(Number(event.currentTarget.value))}
        />
      </div>
    </div>
  );
}
