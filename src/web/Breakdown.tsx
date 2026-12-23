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
import { formatCount, formatSigned } from "./data";
import { breakdown, topRows } from "./overview";

export interface BreakdownTab {
  kind: SeriesKey;
  title: string;
  column: string;
  /** Plural noun for the "All …" button, e.g. "authors". */
  noun: string;
  /** Rows shown before the card expands, including the merged "more" row. */
  collapsedRows: number;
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
  const rows = createMemo(() =>
    expanded()
      ? table().rows
      : topRows(table().rows, tab().collapsedRows, theme().chart.other),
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
        <table class="rank-table">
          <caption class="sr-only">
            {tab().title}: lines, share and change since {props.compareDate}
          </caption>
          <thead>
            <tr>
              <th scope="col">{tab().column}</th>
              <th scope="col" class="num">
                Lines
              </th>
              <th scope="col" class="num col-share">
                Share
              </th>
              <th scope="col" class="num" title={`Since ${props.compareDate}`}>
                Change
              </th>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(row) => (
                <tr>
                  <th
                    scope="row"
                    class="rank-name"
                    style={{ "--share": `${Math.min(100, row.share)}%` }}
                  >
                    <span class="swatch" style={{ background: row.color }} />
                    <span class="rank-label" title={row.label}>
                      {row.label}
                    </span>
                  </th>
                  <td class="num">{formatCount(row.value)}</td>
                  <td class="num quiet col-share">{formatShare(row.share)}</td>
                  <td class="num quiet">
                    {formatSigned(row.value - row.before)}
                  </td>
                </tr>
              )}
            </For>
          </tbody>
          <Show when={expanded()}>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td class="num">{formatCount(table().total)}</td>
                <td class="num quiet col-share">100%</td>
                <td class="num quiet">
                  {formatSigned(table().total - table().totalBefore)}
                </td>
              </tr>
            </tfoot>
          </Show>
        </table>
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

function formatShare(percent: number): string {
  if (percent > 0 && percent < 0.1) return "<0.1%";
  return `${percent.toFixed(1)}%`;
}
