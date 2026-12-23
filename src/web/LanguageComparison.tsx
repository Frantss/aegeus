/** @jsxImportSource @solidjs/web */
import { createMemo, createSignal, For, Show } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import { getTheme, type ThemeName } from "../charts";
import { formatCount, formatDate } from "./data";
import {
  indexAtFraction,
  snapshotForKey,
  snapshotTimes,
  timeFraction,
} from "./overview";
import { extensionChoices, pairValues } from "./comparison-data";
import {
  ChartCursor,
  ChartDot,
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
import { useElementWidth } from "./components";
import "./comparison.css";

export function LanguageComparison(props: {
  data: Datasets;
  theme: ThemeName;
  selected: number;
  /** Where the selected snapshot or the moving playhead sits, 0 to 1 on the time axis. */
  position?: number;
}) {
  const [width, measure] = useElementWidth(880);
  const plotRight = () => Math.max(100, width() - 16);
  const choices = createMemo(() => extensionChoices(props.data.exts));
  const [first, setFirst] = createSignal<string | null>(null);
  const [second, setSecond] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<"share" | "lines">("share");
  const a = () =>
    choices().find((choice) => choice.name === first()) ?? choices()[0];
  const b = () =>
    choices().find(
      (choice) => choice.name === second() && choice.name !== a()?.name,
    ) ?? choices().find((choice) => choice.name !== a()?.name);
  const times = createMemo(() => snapshotTimes(props.data.exts.ts));
  const index = () =>
    Math.max(0, Math.min(props.data.exts.ts.length - 1, props.selected));
  const values = (i: number) =>
    pairValues(props.data.exts, a()?.indexes ?? [], b()?.indexes ?? [], i);
  const maximum = createMemo(() =>
    Math.max(
      1,
      ...props.data.exts.ts.map((_, i) => {
        const v = values(i);
        return v.first + v.second;
      }),
    ),
  );
  const points = (which: "first" | "second") =>
    props.data.exts.ts.map((_, i) => {
      const v = values(i);
      const amount =
        mode() === "share"
          ? which === "first"
            ? v.firstShare
            : v.secondShare
          : (v[which] / maximum()) * 100;
      return amount === null
        ? null
        : {
            x: 50 + timeFraction(times(), i) * (plotRight() - 50),
            y: 210 - amount * 1.8,
          };
    });
  const segments = (which: "first" | "second") => {
    const result: string[] = [];
    let segment: string[] = [];
    for (const point of points(which)) {
      if (point === null) {
        if (segment.length) result.push(segment.join(" "));
        segment = [];
      } else segment.push(`${point.x},${point.y}`);
    }
    if (segment.length) result.push(segment.join(" "));
    return result;
  };
  const color = (i: number) => getTheme(props.theme).chart.categorical[i]!;
  const last = () => props.data.exts.ts.length - 1;
  const xAt = (fraction: number) => 50 + fraction * (plotRight() - 50);
  const playheadX = () => xAt(props.position ?? timeFraction(times(), index()));
  const hover = useChartHover<number>({
    pick: (x) =>
      last() < 0
        ? null
        : indexAtFraction(
            times(),
            Math.min(1, Math.max(0, (x - 50) / Math.max(1, plotRight() - 50))),
          ),
    step: (current, key) =>
      snapshotForKey(key, current ?? index(), last()) ?? undefined,
    start: () => (last() < 0 ? null : index()),
  });
  const share = (value: number | null) =>
    value === null ? "unavailable" : `${value.toFixed(1)}%`;
  const readout = createMemo((): ReadoutContent | null => {
    const at = hover.active();
    if (at === null || at > last()) return null;
    const v = values(at);
    const firstPoint = points("first")[at];
    const secondPoint = points("second")[at];
    const lines = (amount: number, percent: number | null) =>
      mode() === "share"
        ? `${formatCount(amount)} lines · ${share(percent)}`
        : `${formatCount(amount)} lines`;
    return {
      title: formatDate(props.data.exts.ts[at]),
      rows: [
        {
          label: a()?.name || "No extension",
          value: lines(v.first, v.firstShare),
          color: color(0),
        },
        {
          label: b()?.name || "No extension",
          value: lines(v.second, v.secondShare),
          color: color(1),
        },
      ],
      x: xAt(timeFraction(times(), at)),
      y: Math.min(firstPoint?.y ?? 210, secondPoint?.y ?? 210),
    };
  });
  const dots = () => {
    const at = hover.active();
    if (at === null) return [];
    return (["first", "second"] as const).flatMap((which, position) => {
      const point = points(which)[at];
      return point ? [{ ...point, color: color(position) }] : [];
    });
  };
  return (
    <section
      class="language-comparison"
      aria-label="Extension comparison"
      ref={measure}
    >
      <div class="comparison-heading">
        <h2>Extension comparison</h2>
        <label class="field">
          Measurement{" "}
          <select
            value={mode()}
            onChange={(event) =>
              setMode(event.currentTarget.value as "share" | "lines")
            }
          >
            <option value="share">Share of pair</option>
            <option value="lines">Lines</option>
          </select>
        </label>
      </div>
      <Show
        when={a() && b() && props.data.exts.ts.length > 0}
        fallback={
          <p>
            At least two extension categories and one snapshot are needed for
            comparison.
          </p>
        }
      >
        <div class="comparison-selects">
          <For each={[0, 1]}>
            {(position) => (
              <label class="field">
                <span style={{ color: color(position) }}>●</span>{" "}
                {position === 0 ? "First family" : "Second family"}{" "}
                <select
                  value={position === 0 ? a()?.name : b()?.name}
                  onChange={(event) =>
                    position === 0
                      ? setFirst(event.currentTarget.value)
                      : setSecond(event.currentTarget.value)
                  }
                >
                  <For each={choices()}>
                    {(choice) => (
                      <option
                        value={choice.name}
                        disabled={
                          choice.name ===
                          (position === 0 ? b()?.name : a()?.name)
                        }
                      >
                        {choice.name || "No extension"}
                      </option>
                    )}
                  </For>
                </select>
              </label>
            )}
          </For>
        </div>
        <p class="comparison-unit">
          {mode() === "share"
            ? "Share of the two selected families; unavailable when both have zero lines."
            : "Lines in each selected family."}
        </p>
        <div
          class="chart-host comparison-host"
          ref={hover.host}
          tabindex="0"
          aria-label="Extension comparison chart. Left and right arrow keys read each snapshot."
          onPointerMove={hover.handlers.onPointerMove}
          onPointerDown={hover.handlers.onPointerDown}
          onPointerLeave={hover.handlers.onPointerLeave}
          onKeyDown={hover.handlers.onKeyDown}
          onFocusIn={hover.handlers.onFocusIn}
          onFocusOut={hover.handlers.onFocusOut}
        >
          <svg
            class="comparison-chart chart-plot"
            viewBox={`0 0 ${width()} 240`}
            role="img"
            aria-label="Selected extension families over sampled history"
          >
            <For each={[0, 25, 50, 75, 100]}>
              {(tick) => (
                <g>
                  <line
                    x1="50"
                    x2={plotRight()}
                    y1={210 - tick * 1.8}
                    y2={210 - tick * 1.8}
                    stroke={getTheme(props.theme).chart.grid}
                  />
                  <text x="44" y={214 - tick * 1.8} text-anchor="end">
                    {mode() === "share"
                      ? `${tick}%`
                      : formatCount((maximum() * tick) / 100)}
                  </text>
                </g>
              )}
            </For>
            <For each={["first", "second"] as const}>
              {(which, position) => (
                <For each={segments(which)}>
                  {(segment) => (
                    <polyline
                      points={segment}
                      fill="none"
                      stroke={color(position())}
                      stroke-width="2"
                      vector-effect="non-scaling-stroke"
                    />
                  )}
                </For>
              )}
            </For>
            <line
              x1={playheadX()}
              x2={playheadX()}
              y1="30"
              y2="210"
              stroke={getTheme(props.theme).chart.mutedInk}
              stroke-width="1"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <Show when={readout()}>
            {(content) => <ChartCursor x={content().x} top={30} bottom={210} />}
          </Show>
          <For each={dots()}>
            {(dot) => <ChartDot x={dot.x} y={dot.y} color={dot.color} />}
          </For>
          <ChartReadout
            content={readout()}
            width={width()}
            height={240}
            announce={hover.fromKeyboard()}
          />
        </div>
        <div class="comparison-readout" aria-live="polite">
          <strong>{formatDate(props.data.exts.ts[index()])}</strong>
          <span>
            {a()?.name || "No extension"}: {formatCount(values(index()).first)}{" "}
            lines
            {mode() === "share"
              ? ` (${values(index()).firstShare === null ? "unavailable" : `${values(index()).firstShare!.toFixed(2)}%`})`
              : ""}
          </span>
          <span>
            {b()?.name || "No extension"}: {formatCount(values(index()).second)}{" "}
            lines
            {mode() === "share"
              ? ` (${values(index()).secondShare === null ? "unavailable" : `${values(index()).secondShare!.toFixed(2)}%`})`
              : ""}
          </span>
        </div>
      </Show>
    </section>
  );
}
