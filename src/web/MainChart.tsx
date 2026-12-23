/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  chartSeries,
  chartValueMax,
  getTheme,
  renderChart,
  type ChartOptions,
  type SeriesKey,
  type ThemeName,
  type ContributorColorScale,
} from "../charts";
import {
  ChartCursor,
  ChartDot,
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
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

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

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
  /** Where the selected snapshot or the moving playhead sits, 0 to 1 on the time axis. */
  position?: number;
  compare: number;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

/** A chart over snapshot time with a hover readout, snapshot markers and a time strip. */
export function TimeChart(props: TimeChartProps) {
  const [width, measure] = useElementWidth(880);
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
  const valueMax = createMemo(() =>
    chartValueMax(props.data, props.dataKey, options()),
  );
  const markup = createMemo(() =>
    renderChart(props.data, props.dataKey, options()),
  );

  const xAt = (fraction: number) =>
    area().plotLeft + fraction * (area().plotRight - area().plotLeft);
  const yAt = (value: number) => {
    const top = valueMax();
    const plot = area();
    if (top === null || top <= 0) return plot.plotBottom;
    return plot.plotBottom - (value / top) * (plot.plotBottom - plot.plotTop);
  };

  const hover = useChartHover<number>({
    pick: (x) =>
      props.stamps.length === 0
        ? null
        : indexAtFraction(
            props.times,
            clamp01(
              (x - area().plotLeft) /
                Math.max(1, area().plotRight - area().plotLeft),
            ),
          ),
    step: (_current, key) => {
      const next = snapshotForKey(key, props.selected, last());
      if (next === null) return undefined;
      props.onSelect(next);
      return next;
    },
    start: () => (props.stamps.length === 0 ? null : props.selected),
  });

  const readout = createMemo((): ReadoutContent | null => {
    const index = hover.active();
    if (index === null || index > last()) return null;
    const entries = series().map((entry) => ({
      label: shortLabel(props.dataKey, entry.label),
      color: entry.color,
      amount: entry.values[index] ?? 0,
    }));
    const total = entries.reduce((sum, row) => sum + row.amount, 0);
    const normalized = props.normalized === true;
    const rows = entries
      .filter((row) => row.amount > 0)
      .map((row) => ({
        label: row.label,
        color: row.color,
        amount: row.amount,
        value:
          normalized && total > 0
            ? `${((row.amount / total) * 100).toFixed(1)}%`
            : formatCount(row.amount),
      }));
    if (props.dataKey === "cohorts") rows.reverse();
    else rows.sort((left, right) => right.amount - left.amount);
    return {
      title: formatDate(props.stamps[index]),
      rows: [
        ...rows.map(({ label, color, value }) => ({ label, color, value })),
        ...(entries.length > 1 && !normalized
          ? [{ label: "Total", value: formatCount(total), total: true }]
          : []),
      ],
      x: xAt(timeFraction(props.times, index)),
      y: yAt(normalized ? (total > 0 ? 100 : 0) : total),
    };
  });

  const marker = (fraction: number) => ({
    left: `${xAt(fraction)}px`,
    top: `${area().plotTop}px`,
    height: `${area().plotBottom - area().plotTop}px`,
  });

  return (
    <>
      <div
        class="chart-host"
        ref={(element) => {
          measure(element);
          hover.host(element);
        }}
        style={{ height: `${height()}px` }}
        tabindex="0"
        aria-label={`${props.label}. Left and right arrow keys move the selected snapshot.`}
        aria-describedby="chart-selection"
        onPointerMove={hover.handlers.onPointerMove}
        onPointerDown={hover.handlers.onPointerDown}
        onPointerLeave={hover.handlers.onPointerLeave}
        onKeyDown={hover.handlers.onKeyDown}
        onFocusIn={hover.handlers.onFocusIn}
        onFocusOut={hover.handlers.onFocusOut}
        onClick={() => {
          const index = hover.active();
          if (index !== null) props.onSelect(index);
        }}
      >
        <div class="chart-svg" innerHTML={markup()} />
        <Show when={props.compare !== props.selected}>
          <span
            class="marker marker-compare"
            style={marker(timeFraction(props.times, props.compare))}
            aria-hidden="true"
          />
        </Show>
        <span
          class="marker marker-selected"
          style={marker(
            props.position ?? timeFraction(props.times, props.selected),
          )}
          aria-hidden="true"
        />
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
        position={props.position}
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
  position?: number;
  compare: number;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

const STRIP_HEIGHT = 32;

/**
 * Total lines per snapshot with two handles: the comparison and the selected
 * snapshot. Snapshots sit at their time, like on the chart above.
 */
function TimeStrip(props: TimeStripProps) {
  const [trackWidth, measureTrack] = useElementWidth(800);
  const last = () => Math.max(0, props.stamps.length - 1);
  const at = (index: number) => timeFraction(props.times, index) * 100;
  const selectedAt = () => (props.position ?? at(props.selected) / 100) * 100;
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

  const indexAtX = (x: number) =>
    indexAtFraction(props.times, clamp01(x / Math.max(1, trackWidth())));
  const hover = useChartHover<number>({
    pick: (x) => (props.stamps.length === 0 ? null : indexAtX(x)),
  });
  let track: HTMLDivElement | undefined;

  function indexAt(clientX: number): number {
    const rect = track?.getBoundingClientRect();
    if (rect === undefined || rect.width <= 0) return props.selected;
    return indexAtX(clientX - rect.left);
  }

  const readout = createMemo((): ReadoutContent | null => {
    const index = hover.active();
    if (index === null || index > last()) return null;
    return {
      title: formatDate(props.stamps[index]),
      rows: [
        { label: "Lines", value: formatCount(totalLinesAt(props.data, index)) },
      ],
      x: (at(index) / 100) * trackWidth(),
      y: 0,
      placement: "above",
    };
  });

  const handle = (
    kind: "compare" | "selected",
    label: string,
    value: () => number,
    left: () => number,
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
      style={{ left: `${left()}%` }}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible"))
          hover.show(value(), true);
      }}
      onKeyDown={(event) => {
        const next = snapshotForKey(event.key, value(), last());
        if (next === null) return;
        event.preventDefault();
        move(next);
        hover.show(next, true);
      }}
      onPointerDown={(event) => {
        if (last() === 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        hover.show(value());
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
        ref={(element) => {
          track = element;
          measureTrack(element);
          hover.host(element);
        }}
        onPointerMove={hover.handlers.onPointerMove}
        onPointerLeave={hover.handlers.onPointerLeave}
        onKeyDown={hover.handlers.onKeyDown}
        onFocusIn={hover.handlers.onFocusIn}
        onFocusOut={hover.handlers.onFocusOut}
        onPointerDown={(event) => {
          hover.handlers.onPointerDown(event);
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
            width={Math.max(0, (selectedAt() - at(props.compare)) * 10)}
            height="100"
          />
          <path class="strip-area" d={`${path()} L1000 100 L0 100 Z`} />
          <path class="strip-line" d={path()} />
        </svg>
        <Show when={readout()}>
          {(content) => (
            <ChartCursor x={content().x} top={0} bottom={STRIP_HEIGHT} />
          )}
        </Show>
        {handle(
          "compare",
          "Comparison snapshot",
          () => props.compare,
          () => at(props.compare),
          props.onCompare,
        )}
        {handle(
          "selected",
          "Selected snapshot",
          () => props.selected,
          selectedAt,
          props.onSelect,
        )}
        <ChartReadout
          content={readout()}
          width={trackWidth()}
          height={STRIP_HEIGHT}
          announce={hover.fromKeyboard()}
        />
      </div>
    </div>
  );
}
