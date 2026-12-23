/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  chartSeries,
  getTheme,
  renderChart,
  seriesInsight,
  type ChartOptions,
  type SeriesKey,
  type ThemeName,
} from "../charts";
import { Card, useElementWidth } from "./components";
import { formatCount, formatDate } from "./data";
import {
  indexAtFraction,
  sampleSeries,
  shortLabel,
  timeFraction,
  totalLinesAt,
} from "./overview";

export interface ChartMode {
  key: SeriesKey;
  label: string;
  subtitle: string;
}

export const CHART_MODES: readonly ChartMode[] = [
  {
    key: "cohorts",
    label: "By age",
    subtitle: "By the year each line was added",
  },
  {
    key: "authors",
    label: "By author",
    subtitle: "By the author who last changed each line",
  },
  { key: "dirs", label: "By directory", subtitle: "By top-level directory" },
  { key: "exts", label: "By extension", subtitle: "By file extension" },
];

interface MainChartProps {
  data: Datasets;
  theme: ThemeName;
  stamps: readonly string[];
  times: readonly (number | null)[];
  mode: SeriesKey;
  selected: number;
  compare: number;
  onMode: (key: SeriesKey) => void;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

export function MainChart(props: MainChartProps) {
  const [width, measure] = useElementWidth(880);
  const [hover, setHover] = createSignal<number | null>(null);
  const last = () => props.stamps.length - 1;
  const height = () => (width() < 480 ? 260 : width() < 720 ? 300 : 340);
  const options = createMemo((): ChartOptions => ({
    width: width(),
    height: height(),
    theme: props.theme,
    plotOnly: true,
  }));
  const series = createMemo(() =>
    chartSeries(props.data, props.mode, getTheme(props.theme)),
  );
  const area = createMemo(() =>
    chartPlotArea(props.data, props.mode, options()),
  );
  const markup = createMemo(() =>
    renderChart(props.data, props.mode, options()),
  );
  const mode = () =>
    CHART_MODES.find((entry) => entry.key === props.mode) ?? CHART_MODES[0]!;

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
    const rows = series()
      .map((entry) => ({
        label: shortLabel(props.mode, entry.label),
        color: entry.color,
        value: entry.values[index] ?? 0,
      }))
      .filter((row) => row.value > 0);
    if (props.mode === "cohorts") rows.reverse();
    else rows.sort((left, right) => right.value - left.value);
    return {
      date: formatDate(props.stamps[index]),
      rows,
      total: totalLinesAt(props.data, index),
      left: xPercent(index),
    };
  });

  const insight = createMemo(() =>
    seriesInsight(
      props.mode,
      series(),
      props.selected,
      props.selected === last() ? "current lines" : "lines at this snapshot",
    ),
  );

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
    <Card
      id="growth"
      title="Lines of code over time"
      subtitle={mode().subtitle}
      actions={
        <div class="seg" role="group" aria-label="Group lines">
          <For each={CHART_MODES}>
            {(entry) => (
              <button
                type="button"
                class="seg-button"
                aria-pressed={entry.key === props.mode ? "true" : "false"}
                onClick={() => {
                  setHover(null);
                  props.onMode(entry.key);
                }}
              >
                {entry.label}
              </button>
            )}
          </For>
        </div>
      }
      footer={
        <Show when={insight()}>{(text) => <strong>{text()}</strong>}</Show>
      }
    >
      <div
        class="chart-host"
        ref={measure}
        style={{ height: `${height()}px` }}
        tabindex="0"
        aria-label="Lines of code over time. Left and right arrow keys move the selected snapshot."
        aria-describedby="growth-selection"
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
                      <span class="readout-value">
                        {formatCount(row.value)}
                      </span>
                    </p>
                  )}
                </For>
                <p class="readout-row readout-total">
                  <span class="readout-label">Total</span>
                  <span class="readout-value">{formatCount(box().total)}</span>
                </p>
              </div>
            </>
          )}
        </Show>
      </div>
      <ul class="legend-row" aria-label="Series">
        <For each={series()}>
          {(entry) => (
            <li class="legend-chip">
              <span class="swatch" style={{ background: entry.color }} />
              {shortLabel(props.mode, entry.label)}
            </li>
          )}
        </For>
      </ul>
      <TimeStrip
        data={props.data}
        stamps={props.stamps}
        selected={props.selected}
        compare={props.compare}
        onSelect={props.onSelect}
        onCompare={props.onCompare}
      />
    </Card>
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
      <p class="sr-only" id="growth-selection" aria-live="polite">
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
