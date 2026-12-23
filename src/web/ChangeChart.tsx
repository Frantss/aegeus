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
import { useElementWidth } from "./components";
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
  const [active, setActive] = createSignal<number | null>(null);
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
  const selected = createMemo(() => {
    const index = active();
    return index === null
      ? null
      : (rows()[Math.min(index, rows().length - 1)] ?? null);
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
  function move(event: PointerEvent) {
    const box = event.currentTarget as SVGSVGElement;
    const bounds = box.getBoundingClientRect();
    const position = ((event.clientX - bounds.left) / bounds.width) * width();
    setActive(
      Math.max(
        0,
        Math.min(rows().length - 1, Math.floor((position - 50) / pitch())),
      ),
    );
  }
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
                setActive(null);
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
                  setActive(null);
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
                setActive(null);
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
          <div class="change-scroll" ref={measure}>
            <svg
              class="change-plot chart-plot"
              style={{ "min-width": `${width()}px` }}
              viewBox={`0 0 ${width()} 290`}
              role="application"
              tabindex="0"
              aria-label="Change chart. Use left and right arrows to inspect intervals."
              onPointerMove={move}
              onPointerLeave={() => setActive(null)}
              onPointerDown={move}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  event.preventDefault();
                  setActive(
                    Math.max(
                      0,
                      Math.min(
                        rows().length - 1,
                        (active() ??
                          (event.key === "ArrowRight" ? -1 : rows().length)) +
                          (event.key === "ArrowRight" ? 1 : -1),
                      ),
                    ),
                  );
                } else if (event.key === "Escape") setActive(null);
              }}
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
                        index() % Math.max(1, Math.ceil(rows().length / 8)) ===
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
          <div class="change-readout" aria-live="polite">
            <Show
              when={selected()}
              fallback="Hover, tap, or use the arrow keys to inspect an interval."
            >
              {(row) => (
                <Show
                  when={row().detail}
                  fallback={
                    <span>
                      <strong>{row().label}</strong> · Added{" "}
                      {row().upper === null
                        ? "unavailable"
                        : count(row().upper!)}{" "}
                      · Deleted{" "}
                      {row().lower === null
                        ? "unavailable"
                        : count(row().lower!)}{" "}
                      · Net{" "}
                      {row().net === null ? "unavailable" : count(row().net!)}
                    </span>
                  }
                >
                  {(detail) => (
                    <span>
                      <strong>
                        {date(detail().start)} to {date(detail().end)}
                      </strong>{" "}
                      · Prior {count(detail().previous)} · Lost{" "}
                      {count(detail().loss)} (
                      {detail().percent === null
                        ? "unavailable"
                        : `${detail().percent!.toFixed(1)}%`}
                      ) · Gains {count(detail().gain)} · Net{" "}
                      {count(detail().current - detail().previous)} · Current{" "}
                      {count(detail().current)} ·{" "}
                      {((detail().end - detail().start) / 86400).toFixed(1)}{" "}
                      days
                    </span>
                  )}
                </Show>
              )}
            </Show>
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
