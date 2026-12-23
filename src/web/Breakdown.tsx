/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartSeries,
  getTheme,
  seriesInsight,
  type SeriesKey,
  type ThemeName,
  type ContributorColorScale,
} from "../charts";
import {
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
import { formatCount, formatDate } from "./data";
import { breakdown } from "./overview";
import { shareChange } from "./comparison-data";
import "./comparison.css";

export interface BreakdownTab {
  kind: SeriesKey;
  title: string;
  column: string;
  /** Plural noun for the "All …" button, e.g. "authors". */
  noun: string;
  /** Rows shown before the card expands, including the merged "more" row. */
  collapsedRows: number;
}

interface RowReading {
  label: string;
  x: number;
  y: number;
}

interface BreakdownCardProps {
  id: string;
  /** What the card holds, for screen readers, e.g. "Authors and email domains". */
  name: string;
  tabs: readonly BreakdownTab[];
  data: Datasets;
  theme: ThemeName;
  selected: number;
  compare: number;
  latest: boolean;
  compareDate: string;
  contributorColors?: ContributorColorScale;
}

/** Ranked tables behind text tabs; one tab shows at a time. */
export function BreakdownCard(props: BreakdownCardProps) {
  const [active, setActive] = createSignal(0);
  const [expanded, setExpanded] = createSignal(false);
  const [sort, setSort] = createSignal<"change" | "magnitude">("change");
  let rowsHost: HTMLDivElement | undefined;
  const [hostSize, setHostSize] = createSignal({ width: 0, height: 0 });

  /** The reading for a row button: its label and the end of its bar, in host pixels. */
  function readingFor(button: Element): RowReading | null {
    if (rowsHost === undefined) return null;
    const label = button.getAttribute("data-label");
    const bar = button.querySelector(".share-shift-bar") ?? button;
    if (label === null) return null;
    const host = rowsHost.getBoundingClientRect();
    const box = bar.getBoundingClientRect();
    const row = button.getBoundingClientRect();
    setHostSize({ width: host.width, height: host.height });
    const negative = bar.getAttribute("data-negative") === "true";
    return {
      label,
      x: (negative ? box.left : box.right) - host.left,
      y: row.top + row.height / 2 - host.top,
    };
  }
  const hover = useChartHover<RowReading>({
    pick: (_x, y) => {
      if (rowsHost === undefined) return null;
      const buttons = rowsHost.querySelectorAll(".share-shift-row");
      const host = rowsHost.getBoundingClientRect();
      for (const button of buttons) {
        const box = button.getBoundingClientRect();
        if (y >= box.top - host.top && y < box.bottom - host.top)
          return readingFor(button);
      }
      return null;
    },
  });
  const buttons: HTMLButtonElement[] = [];
  const tab = () => props.tabs[active()] ?? props.tabs[0]!;
  const theme = () => getTheme(props.theme);
  const table = createMemo(() =>
    breakdown(
      props.data,
      tab().kind,
      theme(),
      props.selected,
      props.compare,
      props.contributorColors,
    ),
  );
  const sortedRows = createMemo(() =>
    [...table().rows].sort((a, b) => {
      const av =
        shareChange(a.value, a.before, table().total, table().totalBefore) ?? 0;
      const bv =
        shareChange(b.value, b.before, table().total, table().totalBefore) ?? 0;
      return (
        (sort() === "magnitude" ? Math.abs(bv) - Math.abs(av) : bv - av) ||
        a.label.localeCompare(b.label)
      );
    }),
  );
  const rows = createMemo(() =>
    expanded() ? sortedRows() : sortedRows().slice(0, tab().collapsedRows),
  );
  const limit = createMemo(() =>
    Math.max(
      5,
      Math.ceil(
        Math.max(
          0,
          ...sortedRows().map((row) =>
            Math.abs(
              shareChange(
                row.value,
                row.before,
                table().total,
                table().totalBefore,
              ) ?? 0,
            ),
          ),
        ) / 5,
      ) * 5,
    ),
  );
  const insight = createMemo(() =>
    seriesInsight(
      tab().kind,
      chartSeries(props.data, tab().kind, theme(), props.contributorColors),
      props.selected,
      props.latest ? "current lines" : "lines at this snapshot",
    ),
  );
  const panelId = () => `${props.id}-panel`;
  const tabId = (position: number) => `${props.id}-tab-${position}`;
  const canExpand = () => table().rows.length > tab().collapsedRows;

  function choose(position: number) {
    setActive(position);
    setExpanded(false);
  }

  function onTabKeyDown(event: KeyboardEvent, position: number) {
    const count = props.tabs.length;
    let next: number;
    if (event.key === "ArrowRight") next = (position + 1) % count;
    else if (event.key === "ArrowLeft") next = (position - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else return;
    event.preventDefault();
    choose(next);
    buttons[next]?.focus();
  }

  const shareOf = (value: number, total: number) =>
    total > 0 ? `${((value / total) * 100).toFixed(2)}%` : "Unavailable";
  const readout = createMemo((): ReadoutContent | null => {
    const reading = hover.active();
    if (reading === null) return null;
    const row = rows().find((entry) => entry.label === reading.label);
    if (row === undefined) return null;
    const delta = shareChange(
      row.value,
      row.before,
      table().total,
      table().totalBefore,
    );
    return {
      title: row.label,
      rows: [
        {
          label: props.compareDate,
          value: `${shareOf(row.before, table().totalBefore)} · ${formatCount(row.before)} lines`,
        },
        {
          label: formatDate(props.data[tab().kind].ts[props.selected]),
          value: `${shareOf(row.value, table().total)} · ${formatCount(row.value)} lines`,
        },
        {
          label: "Change",
          value:
            delta === null
              ? "Unavailable"
              : `${delta > 0 ? "+" : ""}${delta.toFixed(2)} pp`,
          total: true,
        },
      ],
      x: reading.x,
      y: reading.y,
    };
  });

  return (
    <section class="card" aria-labelledby={`${props.id}-name`}>
      <h2 class="sr-only" id={`${props.id}-name`}>
        {props.name}
      </h2>
      <div class="text-tabs" role="tablist" aria-label={props.name}>
        <For each={props.tabs}>
          {(entry, position) => (
            <button
              type="button"
              role="tab"
              class="text-tab"
              id={tabId(position())}
              ref={(element) => (buttons[position()] = element)}
              aria-selected={active() === position() ? "true" : "false"}
              aria-controls={panelId()}
              tabindex={active() === position() ? 0 : -1}
              onClick={() => choose(position())}
              onKeyDown={(event) => onTabKeyDown(event, position())}
            >
              {entry.title}
            </button>
          )}
        </For>
      </div>
      <div
        class="card-body"
        id={panelId()}
        role="tabpanel"
        aria-labelledby={tabId(active())}
      >
        <div class="share-shift-heading">
          <span>Share change since {props.compareDate}</span>
          <label class="field">
            Sort{" "}
            <select
              aria-label="Sort share change"
              value={sort()}
              onChange={(event) =>
                setSort(event.currentTarget.value as "change" | "magnitude")
              }
            >
              <option value="change">Change</option>
              <option value="magnitude">Magnitude</option>
            </select>
          </label>
        </div>
        <div
          class="share-shift-rows"
          ref={(element) => {
            rowsHost = element;
            hover.host(element);
          }}
          onPointerMove={hover.handlers.onPointerMove}
          onPointerDown={hover.handlers.onPointerDown}
          onPointerLeave={hover.handlers.onPointerLeave}
          onKeyDown={hover.handlers.onKeyDown}
          onFocusIn={hover.handlers.onFocusIn}
          onFocusOut={hover.handlers.onFocusOut}
        >
          <For each={rows()}>
            {(row) => {
              const delta = () =>
                shareChange(
                  row.value,
                  row.before,
                  table().total,
                  table().totalBefore,
                );
              const beforeShare = () =>
                table().totalBefore > 0
                  ? `${((row.before / table().totalBefore) * 100).toFixed(2)}%`
                  : "Unavailable";
              const afterShare = () =>
                table().total > 0
                  ? `${((row.value / table().total) * 100).toFixed(2)}%`
                  : "Unavailable";
              const description = () =>
                `${row.label}. ${props.compareDate}: ${beforeShare()}, ${formatCount(row.before)} lines. ${formatDate(props.data[tab().kind].ts[props.selected])}: ${afterShare()}, ${formatCount(row.value)} lines.`;
              return (
                <button
                  type="button"
                  class="share-shift-row"
                  data-label={row.label}
                  aria-label={description()}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(":focus-visible"))
                      hover.show(readingFor(event.currentTarget), true);
                  }}
                >
                  <span class="share-shift-name" title={row.label}>
                    {row.label}
                  </span>
                  <span class="share-shift-plot" aria-hidden="true">
                    <span
                      class="share-shift-bar"
                      data-negative={(delta() ?? 0) < 0 ? "true" : "false"}
                      style={{
                        left: `${50 + (Math.min(0, delta() ?? 0) / limit()) * 50}%`,
                        width: `${(Math.abs(delta() ?? 0) / limit()) * 50}%`,
                        background:
                          (delta() ?? 0) < 0
                            ? "var(--danger)"
                            : "var(--accent)",
                      }}
                    />
                  </span>
                  <span class="share-shift-value">
                    {delta() === null
                      ? "N/A"
                      : `${delta()! > 0 ? "+" : ""}${delta()!.toFixed(1)} pp`}
                  </span>
                </button>
              );
            }}
          </For>
          <Show when={rows().length === 0}>
            <p>No lines in these snapshots.</p>
          </Show>
          <ChartReadout
            content={readout()}
            width={hostSize().width}
            height={hostSize().height}
            announce={false}
          />
        </div>
      </div>
      <footer class="card-foot">
        <Show when={insight()}>{(text) => <strong>{text()}</strong>}</Show>
        <Show when={canExpand()}>
          <button
            type="button"
            class="link-button"
            aria-expanded={expanded() ? "true" : "false"}
            aria-controls={panelId()}
            onClick={() => setExpanded(!expanded())}
          >
            {expanded()
              ? "Show fewer"
              : `All ${formatCount(table().rows.length)} ${tab().noun}`}
          </button>
        </Show>
      </footer>
    </section>
  );
}
