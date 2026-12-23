/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartSeries,
  getTheme,
  seriesInsight,
  type SeriesKey,
  type ThemeName,
} from "../charts";
import { Card } from "./components";
import { formatCount, formatSigned } from "./data";
import { breakdown, topRows } from "./overview";

interface BreakdownCardProps {
  data: Datasets;
  theme: ThemeName;
  kind: SeriesKey;
  title: string;
  column: string;
  /** Plural noun for the "All …" button, e.g. "authors". */
  noun: string;
  selected: number;
  compare: number;
  latest: boolean;
  compareDate: string;
  /** Rows shown before the card expands, including the merged "more" row. */
  collapsedRows: number;
}

export function BreakdownCard(props: BreakdownCardProps) {
  const [expanded, setExpanded] = createSignal(false);
  const theme = () => getTheme(props.theme);
  const table = createMemo(() =>
    breakdown(props.data, props.kind, theme(), props.selected, props.compare),
  );
  const rows = createMemo(() =>
    expanded()
      ? table().rows
      : topRows(table().rows, props.collapsedRows, theme().chart.other),
  );
  const insight = createMemo(() =>
    seriesInsight(
      props.kind,
      chartSeries(props.data, props.kind, theme()),
      props.selected,
      props.latest ? "current lines" : "lines at this snapshot",
    ),
  );
  const tableId = () => `${props.kind}-table`;
  const canExpand = () => table().rows.length > props.collapsedRows;

  return (
    <Card
      id={props.kind}
      title={props.title}
      footer={
        <>
          <Show when={insight()}>{(text) => <strong>{text()}</strong>}</Show>
          <Show when={canExpand()}>
            <button
              type="button"
              class="link-button"
              aria-expanded={expanded() ? "true" : "false"}
              aria-controls={tableId()}
              onClick={() => setExpanded(!expanded())}
            >
              {expanded()
                ? "Show fewer"
                : `All ${formatCount(table().rows.length)} ${props.noun}`}
            </button>
          </Show>
        </>
      }
    >
      <table class="rank-table" id={tableId()}>
        <caption class="sr-only">
          {props.title}: lines, share and change since {props.compareDate}
        </caption>
        <thead>
          <tr>
            <th scope="col">{props.column}</th>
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
    </Card>
  );
}

function formatShare(percent: number): string {
  if (percent > 0 && percent < 0.1) return "<0.1%";
  return `${percent.toFixed(1)}%`;
}
