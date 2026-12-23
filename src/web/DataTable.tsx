/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import { chartSeries, getTheme, type ThemeName } from "../charts";
import {
  buildSeriesTable,
  formatCount,
  formatDate,
  formatPercent,
  formatSigned,
  formatYears,
  seriesLabel,
  sortedSurvivalCurve,
  timelineOf,
  type ChartKey,
} from "./data";

export interface DataTableProps {
  data: Datasets;
  chartKey: ChartKey;
  theme: ThemeName;
  commitIndex: number;
  survivalIndex: number;
  onSelectSurvival: (index: number) => void;
}

const SURVIVAL_PAGE_SIZE = 25;

export function DataTable(props: DataTableProps) {
  const isSurvival = createMemo(() => props.chartKey === "survival");
  const timeline = createMemo(() => timelineOf(props.data));
  const curve = createMemo(() => sortedSurvivalCurve(props.data));
  const selectedDate = createMemo(() =>
    formatDate(timeline()[props.commitIndex]),
  );
  const latestSelected = createMemo(
    () => timeline().length > 0 && props.commitIndex >= timeline().length - 1,
  );
  const table = createMemo(() =>
    isSurvival()
      ? null
      : buildSeriesTable(
          chartSeries(props.data, props.chartKey, getTheme(props.theme)),
          props.commitIndex,
        ),
  );
  const description = createMemo(() => {
    if (isSurvival()) {
      if (curve().length === 0) {
        return "No survival data is available in this report.";
      }
      return "Share of lines still present at each measured point on the survival curve. Select a year to inspect it in the chart.";
    }
    const seriesTable = table();
    if (
      timeline().length === 0 ||
      seriesTable === null ||
      seriesTable.rows.length === 0
    ) {
      return "No series data is available for this chart in this report.";
    }
    if (latestSelected()) {
      return `Series at the latest snapshot (${selectedDate()}), sorted by line count. The latest snapshot is selected, so change is zero.`;
    }
    return `Series at the selected snapshot (${selectedDate()}), sorted by line count, with change to the latest snapshot.`;
  });

  const [survivalPage, setSurvivalPage] = createSignal(0);
  let survivalTableWrap: HTMLDivElement | undefined;
  let pageInput: HTMLInputElement | undefined;
  const pageCount = createMemo(() =>
    Math.max(1, Math.ceil(curve().length / SURVIVAL_PAGE_SIZE)),
  );
  const pageIndex = createMemo(() =>
    Math.min(Math.max(survivalPage(), 0), pageCount() - 1),
  );
  const pageRows = createMemo(() => {
    const start = pageIndex() * SURVIVAL_PAGE_SIZE;
    return curve()
      .slice(start, start + SURVIVAL_PAGE_SIZE)
      .map((point, offset) => ({ point, index: start + offset }));
  });
  const paginated = createMemo(() => curve().length > SURVIVAL_PAGE_SIZE);
  const curveNote = createMemo(() => {
    const total = curve().length;
    if (total <= SURVIVAL_PAGE_SIZE) {
      return `${formatCount(total)} measured ${total === 1 ? "point" : "points"} on the survival curve.`;
    }
    const start = pageIndex() * SURVIVAL_PAGE_SIZE + 1;
    const end = Math.min(total, (pageIndex() + 1) * SURVIVAL_PAGE_SIZE);
    return `Showing ${formatCount(start)} to ${formatCount(end)} of ${formatCount(total)} measured points on the survival curve.`;
  });

  function goToPage(page: number) {
    const last = pageCount() - 1;
    const clamped = Number.isFinite(page)
      ? Math.min(Math.max(Math.round(page), 0), last)
      : 0;
    setSurvivalPage(clamped);
    if (survivalTableWrap !== undefined) survivalTableWrap.scrollTop = 0;
  }

  function commitPageInput() {
    if (pageInput === undefined) return;
    const requested = Math.round(Number(pageInput.value)) - 1;
    const target = Number.isFinite(requested)
      ? Math.min(Math.max(requested, 0), pageCount() - 1)
      : pageIndex();
    goToPage(target);
    pageInput.value = String(target + 1);
  }

  return (
    <section class="table-section" aria-labelledby="data-table-title">
      <div class="section-head">
        <h2 id="data-table-title">Data table</h2>
        <p>{description()}</p>
      </div>
      <Show
        when={isSurvival()}
        fallback={
          <Show
            when={table()}
            fallback={
              <p class="table-empty">No rows to show for this chart.</p>
            }
          >
            {(seriesTable) => (
              <Show
                when={seriesTable().rows.length > 0}
                fallback={
                  <p class="table-empty">No rows to show for this chart.</p>
                }
              >
                <div
                  class="table-wrap"
                  tabindex="0"
                  role="region"
                  aria-label="Series data table"
                >
                  <table class="series-table">
                    <caption class="sr-only">
                      Line counts by series at the selected snapshot and at the
                      latest snapshot.
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Series</th>
                        <th scope="col" class="num">
                          At snapshot
                        </th>
                        <th scope="col" class="num">
                          Share
                        </th>
                        <th scope="col" class="num">
                          At latest
                        </th>
                        <th scope="col" class="num">
                          Change
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={seriesTable().rows}>
                        {(row) => (
                          <tr>
                            <th scope="row">
                              <span class="series-cell">
                                <span
                                  class="swatch"
                                  style={{
                                    "background-color": row.color,
                                    "border-color": row.color,
                                  }}
                                  aria-hidden="true"
                                />
                                <span
                                  class="series-label"
                                  title={seriesLabel(props.chartKey, row.label)}
                                >
                                  {seriesLabel(props.chartKey, row.label)}
                                </span>
                              </span>
                            </th>
                            <td class="num">{formatCount(row.value)}</td>
                            <td class="num">{formatPercent(row.share)}</td>
                            <td class="num">{formatCount(row.latest)}</td>
                            <td class="num">{formatSigned(row.change)}</td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                    <tfoot>
                      <tr>
                        <th scope="row">All series</th>
                        <td class="num">
                          {formatCount(seriesTable().totalValue)}
                        </td>
                        <td class="num">
                          {formatPercent(
                            seriesTable().totalValue > 0 ? 100 : 0,
                          )}
                        </td>
                        <td class="num">
                          {formatCount(seriesTable().totalLatest)}
                        </td>
                        <td class="num">
                          {formatSigned(seriesTable().totalChange)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </Show>
            )}
          </Show>
        }
      >
        <Show
          when={curve().length > 0}
          fallback={<p class="table-empty">No rows to show for this chart.</p>}
        >
          <p class="table-note">{curveNote()}</p>
          <div
            class="table-wrap"
            tabindex="0"
            role="region"
            aria-label="Survival data table"
            ref={(element) => {
              survivalTableWrap = element;
            }}
          >
            <table class="survival-table">
              <caption class="sr-only">
                Survival curve: years after a line is committed, and the share
                of lines still present.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Years after commit</th>
                  <th scope="col" class="num">
                    Lines still present
                  </th>
                </tr>
              </thead>
              <tbody>
                <For each={pageRows()}>
                  {(row) => (
                    <tr
                      class={
                        row.index === props.survivalIndex
                          ? "row-selected"
                          : undefined
                      }
                    >
                      <th scope="row">
                        <button
                          type="button"
                          class="link-button"
                          aria-pressed={
                            row.index === props.survivalIndex ? "true" : "false"
                          }
                          onClick={() => props.onSelectSurvival(row.index)}
                        >
                          {formatYears(row.point.years)}
                          <Show when={row.index === props.survivalIndex}>
                            <span class="sr-only"> (selected)</span>
                          </Show>
                        </button>
                      </th>
                      <td class="num">{formatPercent(row.point.percent)}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={paginated()}>
            <nav class="pager" aria-label="Survival table pages">
              <div class="pager-buttons">
                <button
                  type="button"
                  class="pager-button"
                  aria-label="First page"
                  disabled={pageIndex() === 0}
                  onClick={() => goToPage(0)}
                >
                  First
                </button>
                <button
                  type="button"
                  class="pager-button"
                  aria-label="Previous page"
                  disabled={pageIndex() === 0}
                  onClick={() => goToPage(pageIndex() - 1)}
                >
                  Previous
                </button>
                <button
                  type="button"
                  class="pager-button"
                  aria-label="Next page"
                  disabled={pageIndex() >= pageCount() - 1}
                  onClick={() => goToPage(pageIndex() + 1)}
                >
                  Next
                </button>
                <button
                  type="button"
                  class="pager-button"
                  aria-label="Last page"
                  disabled={pageIndex() >= pageCount() - 1}
                  onClick={() => goToPage(pageCount() - 1)}
                >
                  Last
                </button>
              </div>
              <p class="pager-status" role="status" aria-live="polite">
                Page {formatCount(pageIndex() + 1)} of{" "}
                {formatCount(pageCount())}
              </p>
              <form
                class="pager-jump"
                onSubmit={(event) => {
                  event.preventDefault();
                  commitPageInput();
                }}
              >
                <label for="survival-page-input">Go to page</label>
                <input
                  id="survival-page-input"
                  class="page-input"
                  type="number"
                  inputmode="numeric"
                  min="1"
                  max={pageCount()}
                  step="1"
                  value={String(pageIndex() + 1)}
                  ref={(element) => {
                    pageInput = element;
                  }}
                  onChange={commitPageInput}
                />
                <button type="submit" class="pager-button">
                  Go
                </button>
              </form>
            </nav>
          </Show>
        </Show>
      </Show>
    </section>
  );
}
