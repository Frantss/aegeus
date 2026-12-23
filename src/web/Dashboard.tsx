/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  formatDuration,
  getTheme,
  type SeriesKey,
  type ThemeName,
} from "../charts";
import { formatMonthYear } from "../charts/svg";
import { BreakdownCard } from "./Breakdown";
import { KpiCard, MenuButton, Sparkline } from "./components";
import { formatCount, formatDate, timelineOf } from "./data";
import { exportChartPng } from "./exportPng";
import { MainChart } from "./MainChart";
import {
  activeAuthorsAt,
  cohortMix,
  COMPARE_PERIODS,
  compareIndexFor,
  DEFAULT_COMPARE_PERIOD,
  halfLife,
  periodInHistory,
  recentShare,
  repositoryName,
  sampleSeries,
  snapshotTimes,
  sortedCurve,
  totalLinesAt,
  type ComparePeriod,
} from "./overview";
import { SurvivalCard } from "./Survival";

interface DashboardProps {
  data: Datasets;
  repository: string;
  revision: string;
  theme: ThemeName;
  alert: string | null;
}

export function Dashboard(props: DashboardProps) {
  const stamps = createMemo(() => timelineOf(props.data));
  const times = createMemo(() => snapshotTimes(stamps()));
  const last = () => stamps().length - 1;

  const [selectedCursor, setSelectedCursor] = createSignal<number | "latest">(
    "latest",
  );
  const [period, setPeriod] = createSignal<ComparePeriod | null>(
    DEFAULT_COMPARE_PERIOD,
  );
  const [compareCursor, setCompareCursor] = createSignal(0);
  const [mode, setMode] = createSignal<SeriesKey>("cohorts");
  const [exportStatus, setExportStatus] = createSignal("");

  const selected = createMemo(() => {
    const cursor = selectedCursor();
    return cursor === "latest" ? last() : Math.min(cursor, last());
  });
  const compare = createMemo(() => {
    const chosen = period();
    const index =
      chosen === null
        ? compareCursor()
        : compareIndexFor(times(), selected(), chosen);
    return Math.max(0, Math.min(index, selected()));
  });

  function select(index: number) {
    const next = Math.max(0, Math.min(index, last()));
    if (period() === null && compareCursor() > next) setCompareCursor(next);
    setSelectedCursor(next === last() ? "latest" : next);
  }

  function chooseCompare(index: number) {
    setPeriod(null);
    setCompareCursor(Math.max(0, Math.min(index, selected())));
  }

  const compareDate = () => formatDate(stamps()[compare()]);
  const compareLabel = () => {
    const chosen = period();
    if (chosen === null) return `Compared with ${compareDate()}`;
    if (!periodInHistory(times(), selected(), chosen))
      return "Compared with the first snapshot";
    return `Compared with ${chosen.label}`;
  };

  const lines = createMemo(() => totalLinesAt(props.data, selected()));
  const linesBefore = createMemo(() => totalLinesAt(props.data, compare()));
  const authors = createMemo(() => activeAuthorsAt(props.data, selected()));
  const authorsBefore = createMemo(() =>
    activeAuthorsAt(props.data, compare()),
  );
  const recent = createMemo(() =>
    recentShare(props.data, selected(), times()[selected()] ?? null),
  );
  const mix = createMemo(() =>
    cohortMix(props.data, selected(), getTheme(props.theme)).filter(
      (cohort) => cohort.value > 0,
    ),
  );
  const curve = createMemo(() => sortedCurve(props.data));
  const half = createMemo(() => halfLife(curve()));
  const compared = () => compare() !== selected();

  const linesNote = () => {
    if (!compared()) return `At ${formatDate(stamps()[selected()])}`;
    const before = linesBefore();
    if (before <= 0) return `Since ${compareDate()}`;
    const percent = Math.round(((lines() - before) / before) * 100);
    if (percent === 0) return `About the same as ${compareDate()}`;
    return `${percent > 0 ? "Up" : "Down"} ${Math.abs(percent)}% since ${compareDate()}`;
  };

  const range = () => {
    const first = times()[0];
    const end = times()[last()];
    if (
      first === null ||
      first === undefined ||
      end === null ||
      end === undefined
    )
      return "";
    const start = formatMonthYear(first);
    const finish = formatMonthYear(end);
    return start === finish ? finish : `${start} to ${finish}`;
  };

  async function exportPng(key: SeriesKey | "survival") {
    setExportStatus("Rendering PNG…");
    try {
      const filename = await exportChartPng({
        data: props.data,
        key,
        theme: props.theme,
      });
      setExportStatus(`Saved ${filename}`);
    } catch (error) {
      const message =
        error instanceof Error && error.message !== ""
          ? error.message
          : "Try again.";
      setExportStatus(`PNG export failed: ${message}`);
    }
  }

  return (
    <main id="main-content" class="shell dash" tabindex="-1">
      <Show when={props.alert}>
        {(alert) => (
          <p class="notice notice-error" role="alert">
            {alert()}
          </p>
        )}
      </Show>
      <header class="dash-head">
        <div class="dash-titles">
          <h1 class="dash-title" title={props.repository}>
            {repositoryName(props.repository)}
          </h1>
          <p class="dash-meta">
            <code>{props.revision === "" ? "unknown" : props.revision}</code>
            <span aria-hidden="true"> · </span>
            {formatCount(stamps().length)}{" "}
            {stamps().length === 1 ? "snapshot" : "snapshots"}
            <Show when={range() !== ""}>
              <span aria-hidden="true"> · </span>
              {range()}
            </Show>
          </p>
        </div>
        <Show when={stamps().length > 0}>
          <div class="dash-actions">
            <MenuButton
              id="compare-menu"
              label={compareLabel()}
              items={COMPARE_PERIODS.map((choice) => ({
                label: `Compare with ${choice.label}`,
                selected: period()?.key === choice.key,
                onSelect: () => setPeriod(choice),
              }))}
            />
            <MenuButton
              id="export-menu"
              label="Export"
              items={[
                {
                  label: "Lines of code chart (PNG)",
                  onSelect: () => void exportPng(mode()),
                },
                {
                  label: "Survival chart (PNG)",
                  onSelect: () => void exportPng("survival"),
                },
              ]}
            />
          </div>
        </Show>
      </header>
      <p class="export-status" role="status" aria-live="polite">
        {exportStatus()}
      </p>

      <Show
        when={stamps().length > 0}
        fallback={
          <p class="card-empty">
            This report has no snapshots. Analyze a repository with at least one
            commit.
          </p>
        }
      >
        <section class="kpis" aria-label="Summary">
          <KpiCard
            label="Lines of code"
            value={formatCount(lines())}
            change={compared() ? lines() - linesBefore() : null}
            note={linesNote()}
          >
            <Sparkline
              values={sampleSeries(stamps().length, (index) =>
                totalLinesAt(props.data, index),
              )}
            />
          </KpiCard>
          <KpiCard
            label="Active authors"
            value={formatCount(authors())}
            change={compared() ? authors() - authorsBefore() : null}
            note={`Of ${formatCount(props.data.authors.labels.length)} who ever contributed`}
          >
            <Sparkline
              area={false}
              values={sampleSeries(stamps().length, (index) =>
                activeAuthorsAt(props.data, index),
              )}
            />
          </KpiCard>
          <KpiCard
            label={
              recent() === null
                ? "Written recently"
                : `Written in ${recent()!.year}`
            }
            value={
              recent() === null
                ? "No data"
                : `${Math.round(recent()!.percent)}%`
            }
            note={
              recent() === null
                ? "No dated lines at this snapshot"
                : `Of ${selected() === last() ? "current lines" : "lines at this snapshot"} were added in ${recent()!.year}`
            }
          >
            <Show when={mix().length > 0}>
              <div class="mix-bar">
                <For each={mix()}>
                  {(cohort) => (
                    <span
                      style={{
                        flex: `${cohort.value}`,
                        background: cohort.color,
                      }}
                    />
                  )}
                </For>
              </div>
              <p class="mix-ends">
                <span>{mix()[0]!.label}</span>
                <Show when={mix().length > 1}>
                  <span>{mix()[mix().length - 1]!.label}</span>
                </Show>
              </p>
            </Show>
          </KpiCard>
          <KpiCard
            label="Code half-life"
            value={
              half() !== null
                ? formatDuration(half()!)
                : curve().length > 0
                  ? `Over ${formatDuration(curve()[curve().length - 1]!.years)}`
                  : "No data"
            }
            note={
              curve().length > 0
                ? "Time until half of new lines are gone"
                : "No survival data in this report"
            }
          >
            <Sparkline
              values={sampleSeries(
                curve().length,
                (index) => curve()[index]!.percent,
              )}
            />
          </KpiCard>
        </section>

        <MainChart
          data={props.data}
          theme={props.theme}
          stamps={stamps()}
          times={times()}
          mode={mode()}
          selected={selected()}
          compare={compare()}
          onMode={setMode}
          onSelect={select}
          onCompare={chooseCompare}
        />

        <div class="breakdowns">
          <For
            each={
              [
                ["authors", "Authors", "Author", "authors", 5],
                ["dirs", "Directories", "Directory", "directories", 5],
                ["exts", "Extensions", "Extension", "extensions", 5],
                ["domains", "Email domains", "Domain", "domains", 4],
              ] as const
            }
          >
            {([kind, title, column, noun, collapsedRows]) => (
              <BreakdownCard
                data={props.data}
                theme={props.theme}
                kind={kind}
                title={title}
                column={column}
                noun={noun}
                collapsedRows={collapsedRows}
                selected={selected()}
                compare={compare()}
                latest={selected() === last()}
                compareDate={compareDate()}
              />
            )}
          </For>
        </div>

        <SurvivalCard data={props.data} theme={props.theme} />
      </Show>

      <footer class="report-footer">
        <p>
          Line counts come from git blame at each snapshot: a line belongs to
          the commit that last changed it. The age view groups lines by the year
          of that commit. Survival is the share of lines from each commit still
          present after a number of years. Timestamps are UTC.
        </p>
      </footer>
    </main>
  );
}
