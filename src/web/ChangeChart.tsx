/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { MonthlyChanges } from "../analysis/dashboard-contracts";
import type { Datasets } from "../analysis/datasets";
import type { ThemeName } from "../charts";
import {
  completeMonths,
  turnoverIntervals,
  type TurnoverGranularity,
} from "./change-data";
import {
  ChartCursor,
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
import { useElementWidth } from "./components";
import { formatDate } from "./data";
import { formatMonthYear } from "../charts/svg";
import "./change-chart.css";

interface ChangeChartProps {
  data: Datasets;
  monthly: MonthlyChanges | undefined;
  theme: ThemeName;
  cutoff: number;
}

const count = (value: number) => new Intl.NumberFormat("en-US").format(value);
const date = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

export function ChangeChart(props: ChangeChartProps) {
  const [mode, setMode] = createSignal<"growth" | "turnover">("growth");
  const [granularity, setGranularity] =
    createSignal<TurnoverGranularity>("month-end");
  const [range, setRange] = createSignal("24");
  const growth = createMemo(() => completeMonths(props.monthly, props.cutoff));
  const turnover = createMemo(() =>
    turnoverIntervals(props.data, props.cutoff, granularity()),
  );
  const rows = createMemo(() => {
    const all =
      mode() === "growth"
        ? growth().map((row) => ({
            label: row.monthUtc,
            upper: row.addedLines,
            lower: row.deletedLines,
            net:
              row.addedLines === null || row.deletedLines === null
                ? null
                : row.addedLines - row.deletedLines,
            detail: null,
          }))
        : turnover().map((row) => ({
            label:
              granularity() === "snapshot"
                ? date(row.end)
                : date(row.end).slice(0, 7),
            upper: row.percent,
            lower: null,
            net: null,
            detail: row,
          }));
    if (range() === "all" || all.length === 0) return all;
    const lastMonth = all[all.length - 1]!.label.slice(0, 7);
    const [year, month] = lastMonth.split("-").map(Number);
    const earliest = new Date(Date.UTC(year!, month! - Number(range()), 1))
      .toISOString()
      .slice(0, 7);
    return all.filter((row) => row.label.slice(0, 7) >= earliest);
  });
  const limit = createMemo(() =>
    Math.max(
      1,
      ...rows().flatMap((row) => [
        row.upper ?? 0,
        row.lower ?? 0,
        Math.abs(row.net ?? 0),
      ]),
    ),
  );
  const y = (value: number) => 140 - (value / limit()) * 115;
  const [visibleWidth, measure] = useElementWidth(700);
  const width = () => Math.max(visibleWidth(), rows().length * 24);
  const pitch = () => (width() - 60) / Math.max(1, rows().length);
  const x = (index: number) => 50 + index * pitch();
  const netPaths = createMemo(() => {
    const paths: string[] = [];
    let current = "";
    rows().forEach((row, index) => {
      if (row.net === null) {
        if (current) paths.push(current);
        current = "";
        return;
      }
      current += `${current ? " L" : "M"}${x(index) + pitch() / 2} ${y(row.net)}`;
    });
    if (current) paths.push(current);
    return paths;
  });
  let scroller: HTMLDivElement | undefined;
  const scrollLeft = () => scroller?.scrollLeft ?? 0;
  const hover = useChartHover<number>({
    pick: (pointer) => {
      if (rows().length === 0) return null;
      const position = pointer + scrollLeft();
      return Math.max(
        0,
        Math.min(rows().length - 1, Math.floor((position - 50) / pitch())),
      );
    },
    step: (current, key) => {
      const lastRow = rows().length - 1;
      if (lastRow < 0) return undefined;
      const from = current ?? (key === "ArrowLeft" ? lastRow + 1 : -1);
      const moves: Record<string, number> = {
        ArrowRight: from + 1,
        ArrowLeft: from - 1,
        Home: 0,
        End: lastRow,
      };
      if (!(key in moves)) return undefined;
      const next = Math.max(0, Math.min(lastRow, moves[key]!));
      if (scroller !== undefined) {
        const left = x(next);
        if (left < scroller.scrollLeft + 50)
          scroller.scrollLeft = Math.max(0, left - 50);
        else if (left + pitch() > scroller.scrollLeft + visibleWidth())
          scroller.scrollLeft = left + pitch() - visibleWidth();
      }
      return next;
    },
    start: () => (rows().length === 0 ? null : rows().length - 1),
  });
  const active = () => {
    const index = hover.active();
    return index === null || index >= rows().length ? null : index;
  };
  const optional = (value: number | null) =>
    value === null ? "unavailable" : count(value);
  const readout = createMemo((): ReadoutContent | null => {
    const index = active();
    if (index === null) return null;
    const row = rows()[index]!;
    const at = x(index) + pitch() / 2 - scrollLeft();
    const top = Math.min(y(row.upper ?? 0), y(row.net ?? 0));
    const detail = row.detail;
    if (detail === null)
      return {
        title: /^\d{4}-\d{2}$/.test(row.label)
          ? formatMonthYear(Date.parse(`${row.label}-01T00:00:00Z`))
          : row.label,
        rows: [
          {
            label: "Added",
            value: optional(row.upper),
            color: "var(--change-add)",
          },
          {
            label: "Deleted",
            value: optional(row.lower),
            color: "var(--change-delete)",
          },
          {
            label: "Net",
            value: optional(row.net),
            color: "var(--change-net)",
            total: true,
          },
        ],
        x: at,
        y: top,
      };
    return {
      title: `${formatDate(date(detail.start))} to ${formatDate(date(detail.end))}`,
      rows: [
        { label: "Prior lines", value: count(detail.previous) },
        {
          label: "Lost",
          value: `${count(detail.loss)} · ${detail.percent === null ? "unavailable" : `${detail.percent.toFixed(1)}%`}`,
          color: "var(--change-add)",
        },
        { label: "Gained", value: count(detail.gain) },
        { label: "Net", value: count(detail.current - detail.previous) },
        { label: "Current lines", value: count(detail.current) },
        {
          label: "Interval",
          value: `${((detail.end - detail.start) / 86400).toFixed(1)} days`,
          total: true,
        },
      ],
      x: at,
      y: top,
    };
  });
  return (
    <section
      class="change-chart"
      data-change-theme={props.theme}
      aria-label="Repository changes"
    >
      <header class="change-head">
        <h2>
          {mode() === "growth" ? "Growth vs churn" : "Attribution turnover"}
        </h2>
        <div class="change-controls">
          <label class="field">
            View{" "}
            <select
              value={mode()}
              onChange={(event) => {
                setMode(event.currentTarget.value as "growth" | "turnover");
                hover.show(null);
              }}
            >
              <option value="growth">Growth vs churn</option>
              <option value="turnover">Attribution turnover</option>
            </select>
          </label>
          <Show when={mode() === "turnover"}>
            <label class="field">
              Interval{" "}
              <select
                value={granularity()}
                onChange={(event) => {
                  setGranularity(
                    event.currentTarget.value as TurnoverGranularity,
                  );
                  hover.show(null);
                }}
              >
                <option value="month-end">Month-end</option>
                <option value="snapshot">Every snapshot</option>
              </select>
            </label>
          </Show>
          <label class="field">
            Range{" "}
            <select
              value={range()}
              onChange={(event) => {
                setRange(event.currentTarget.value);
                hover.show(null);
              }}
            >
              <option value="12">12 months</option>
              <option value="24">24 months</option>
              <option value="36">36 months</option>
              <option value="all">All history</option>
            </select>
          </label>
        </div>
      </header>
      <p class="change-note">
        {mode() === "growth"
          ? "Monthly first-parent text changes. The selected incomplete month is omitted."
          : `Share of prior lines lost by origin ${granularity() === "month-end" ? "between the last samples in each observed month" : "between consecutive snapshots"}. Attribution changes and moves can affect this estimate; it is not Git churn.`}
      </p>
      <Show
        when={mode() !== "growth" || props.monthly !== undefined}
        fallback={
          <p class="change-empty">
            Run analysis with --churn or --extended to collect monthly Git
            changes.
          </p>
        }
      >
        <Show
          when={rows().length > 0}
          fallback={
            <p class="change-empty">
              {mode() === "growth"
                ? "No complete months are available before the selected date."
                : "At least two complete sampled origin snapshots are needed."}
            </p>
          }
        >
          <div class="change-legend">
            {mode() === "growth"
              ? "Added · Deleted · Net"
              : "Lost by origin (% of prior lines)"}
          </div>
          <div
            class="chart-host change-frame"
            ref={hover.host}
            tabindex="0"
            aria-label="Change chart. Left and right arrow keys read each interval."
            onPointerMove={hover.handlers.onPointerMove}
            onPointerDown={hover.handlers.onPointerDown}
            onPointerLeave={hover.handlers.onPointerLeave}
            onKeyDown={hover.handlers.onKeyDown}
            onFocusIn={hover.handlers.onFocusIn}
            onFocusOut={hover.handlers.onFocusOut}
          >
            <div
              class="change-scroll"
              ref={(element) => {
                scroller = element;
                measure(element);
              }}
              onScroll={() => {
                if (!hover.fromKeyboard()) hover.show(null);
              }}
            >
              <svg
                class="change-plot chart-plot"
                style={{ "min-width": `${width()}px` }}
                viewBox={`0 0 ${width()} 290`}
                aria-hidden="true"
              >
                <line
                  x1="50"
                  x2={width() - 10}
                  y1="140"
                  y2="140"
                  class="change-zero"
                />
                <text x="45" y="29" text-anchor="end">
                  {mode() === "turnover"
                    ? `${limit().toFixed(1)}%`
                    : count(limit())}
                </text>
                <text x="45" y="144" text-anchor="end">
                  0
                </text>
                <For each={rows()}>
                  {(row, index) => (
                    <g>
                      <Show when={row.upper !== null}>
                        <rect
                          x={x(index()) + pitch() * 0.08}
                          y={y(row.upper!)}
                          width={pitch() * 0.84}
                          height={140 - y(row.upper!)}
                          class="change-add"
                        />
                      </Show>
                      <Show when={row.lower !== null}>
                        <rect
                          x={x(index()) + pitch() * 0.08}
                          y="140"
                          width={pitch() * 0.84}
                          height={(row.lower! / limit()) * 115}
                          class="change-delete"
                        />
                      </Show>
                      <Show
                        when={
                          index() %
                            Math.max(1, Math.ceil(rows().length / 8)) ===
                          0
                        }
                      >
                        <text
                          x={x(index()) + pitch() / 2}
                          y="278"
                          text-anchor="middle"
                        >
                          {row.label}
                        </text>
                      </Show>
                      <Show when={active() === index()}>
                        <rect
                          x={x(index())}
                          y="20"
                          width={pitch()}
                          height="240"
                          class="change-active"
                        />
                      </Show>
                    </g>
                  )}
                </For>
                <For each={netPaths()}>
                  {(path) => <path d={path} class="change-net" />}
                </For>
              </svg>
            </div>
            <Show when={readout()}>
              {(content) => (
                <ChartCursor x={content().x} top={20} bottom={260} />
              )}
            </Show>
            <ChartReadout
              content={readout()}
              width={visibleWidth()}
              height={290}
              announce={hover.fromKeyboard()}
            />
          </div>
          <Show when={mode() === "growth" && props.monthly}>
            <p class="change-note">
              {props.monthly!.renamePolicy} {props.monthly!.binaryPolicy}
            </p>
          </Show>
        </Show>
      </Show>
    </section>
  );
}
