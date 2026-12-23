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
  type ContributorColorScale,
} from "../charts";
import { useElementWidth } from "./components";
import { formatCount, formatDate } from "./data";
import {
  indexAtFraction,
  shortLabel,
  snapshotForKey,
  timeFraction,
  totalLinesAt,
} from "./overview";

/** Chart height for a host width, shared so every overview chart is the same size. */
export function chartHeight(width: number): number {
  return width < 480 ? 260 : width < 720 ? 300 : 340;
}

interface TimeChartProps {
  /** What the chart draws. */
  data: Datasets;
  dataKey: SeriesKey;
  /** Stack shares instead of counts. */
  normalized?: boolean;
  /** The report's own data, for the total-lines strip under the chart. */
  source: Datasets;
  theme: ThemeName;
  contributorColors?: ContributorColorScale;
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
  const height = () => chartHeight(width());
  const options = createMemo((): ChartOptions => ({
    width: width(),
    height: height(),
    theme: props.theme,
    contributorColors: props.contributorColors,
    normalized: props.normalized === true,
    plotOnly: true,
  }));
  const series = createMemo(() =>
    chartSeries(
      props.data,
      props.dataKey,
      getTheme(props.theme),
      props.contributorColors,
    ),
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
    const next = snapshotForKey(event.key, props.selected, last());
    if (next === null) return;
    event.preventDefault();
    setHover(null);
    props.onSelect(next);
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
        times={props.times}
        inset={{
          left: (area().plotLeft / width()) * 100,
          right: ((width() - area().plotRight) / width()) * 100,
        }}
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
  times: readonly (number | null)[];
  /** Horizontal space left of and right of the chart's plot, in percent, so the strip lines up with it. */
  inset: { left: number; right: number };
  selected: number;
  compare: number;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

/**
 * Total lines per snapshot with two handles: the comparison and the selected
 * snapshot. Snapshots sit at their time, like on the chart above.
 */
function TimeStrip(props: TimeStripProps) {
  let track: HTMLDivElement | undefined;
  const last = () => Math.max(0, props.stamps.length - 1);
  const at = (index: number) => timeFraction(props.times, index) * 100;
  const path = createMemo(() => {
    const count = props.stamps.length;
    if (count === 0) return "";
    const step = Math.max(1, Math.ceil(count / 240));
    const indexes: number[] = [];
    for (let index = 0; index < count; index += step) indexes.push(index);
    if (indexes[indexes.length - 1] !== count - 1) indexes.push(count - 1);
    const values = indexes.map((index) => totalLinesAt(props.data, index));
    const maximum = Math.max(1, ...values);
    return indexes
      .map(
        (index, position) =>
          `${position === 0 ? "M" : "L"}${(at(index) * 10).toFixed(1)} ${(100 - (values[position]! / maximum) * 92).toFixed(1)}`,
      )
      .join(" ");
  });

  function indexAt(clientX: number): number {
    const rect = track?.getBoundingClientRect();
    if (rect === undefined || rect.width <= 0) return props.selected;
    const fraction = (clientX - rect.left) / rect.width;
    return indexAtFraction(props.times, Math.min(1, Math.max(0, fraction)));
  }

  const handle = (
    kind: "compare" | "selected",
    label: string,
    value: () => number,
    move: (index: number) => void,
  ) => (
    <div
      class={`strip-handle strip-handle-${kind}`}
      role="slider"
      tabindex={last() === 0 ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last()}
      aria-valuenow={value()}
      aria-valuetext={formatDate(props.stamps[value()])}
      aria-disabled={last() === 0 ? "true" : undefined}
      style={{ left: `${at(value())}%` }}
      onKeyDown={(event) => {
        const next = snapshotForKey(event.key, value(), last());
        if (next === null) return;
        event.preventDefault();
        move(next);
      }}
      onPointerDown={(event) => {
        if (last() === 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          move(indexAt(event.clientX));
      }}
    />
  );

  return (
    <div
      class="strip"
      style={{
        "padding-left": `${props.inset.left}%`,
        "padding-right": `${props.inset.right}%`,
      }}
    >
      <p class="sr-only" id="chart-selection" aria-live="polite">
        Selected {formatDate(props.stamps[props.selected])}, compared with{" "}
        {formatDate(props.stamps[props.compare])}.
      </p>
      <div
        class="strip-track"
        ref={(element) => (track = element)}
        onPointerDown={(event) => {
          if (last() > 0) props.onSelect(indexAt(event.clientX));
        }}
      >
        <svg
          class="strip-plot"
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <rect
            class="strip-band"
            x={at(props.compare) * 10}
            y="0"
            width={Math.max(0, (at(props.selected) - at(props.compare)) * 10)}
            height="100"
          />
          <path class="strip-area" d={`${path()} L1000 100 L0 100 Z`} />
          <path class="strip-line" d={path()} />
        </svg>
        {handle(
          "compare",
          "Comparison snapshot",
          () => props.compare,
          props.onCompare,
        )}
        {handle(
          "selected",
          "Selected snapshot",
          () => props.selected,
          props.onSelect,
        )}
      </div>
    </div>
  );
}
