/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import type { SeriesKey, ThemeName, ThemePreference } from "../charts";
import { createContributorColorScale, getTheme } from "../charts";
import type { DashboardSignals } from "../insights/dashboard-types";
import { formatMonthYear } from "../charts/svg";
import { BreakdownCard, type BreakdownTab } from "./Breakdown";
import { MenuButton } from "./components";
import { formatCount, formatDate, timelineOf } from "./data";
import { exportChartPng } from "./exportPng";
import { Overview } from "./OverviewCard";
import { Signals } from "./Signals";
import {
  COMPARE_PERIODS,
  compareIndexFor,
  DEFAULT_COMPARE_PERIOD,
  periodInHistory,
  repositoryName,
  snapshotTimes,
  type ComparePeriod,
} from "./overview";

const BREAKDOWN_CARDS: readonly {
  id: string;
  name: string;
  tabs: readonly BreakdownTab[];
}[] = [
  {
    id: "people",
    name: "Authors and email domains",
    tabs: [
      {
        kind: "authors",
        title: "Authors",
        column: "Author",
        noun: "authors",
        collapsedRows: 5,
      },
      {
        kind: "domains",
        title: "Email domains",
        column: "Domain",
        noun: "domains",
        collapsedRows: 4,
      },
    ],
  },
  {
    id: "files",
    name: "Directories and extensions",
    tabs: [
      {
        kind: "dirs",
        title: "Directories",
        column: "Directory",
        noun: "directories",
        collapsedRows: 5,
      },
      {
        kind: "exts",
        title: "Extensions",
        column: "Extension",
        noun: "extensions",
        collapsedRows: 5,
      },
    ],
  },
];

interface DashboardProps {
  data: Datasets;
  repository: string;
  revision: string;
  theme: ThemeName;
  themePreference: ThemePreference;
  onThemePreference: (next: ThemePreference) => void;
  alert: string | null;
  signals?: DashboardSignals;
}

const THEME_CHOICES: readonly { preference: ThemePreference; label: string }[] =
  [
    { preference: "system", label: "System" },
    { preference: "light", label: "Light" },
    { preference: "dark", label: "Dark" },
  ];

export function Dashboard(props: DashboardProps) {
  const contributorColors = createMemo(() =>
    createContributorColorScale(
      props.data.authors.labels,
      getTheme(props.theme),
      props.signals?.contributorAliases,
    ),
  );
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
        contributorColors: contributorColors(),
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
        <div class="dash-actions">
          <Show when={stamps().length > 0}>
            <MenuButton
              id="compare-menu"
              icon="calendar"
              label={compareLabel()}
              items={COMPARE_PERIODS.map((choice) => ({
                label: `Compare with ${choice.label}`,
                selected: period()?.key === choice.key,
                onSelect: () => setPeriod(choice),
              }))}
            />
            <MenuButton
              id="export-menu"
              icon="download"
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
          </Show>
          <MenuButton
            id="theme-menu"
            icon={props.themePreference}
            label="Theme"
            items={THEME_CHOICES.map((choice) => ({
              label: choice.label,
              selected: props.themePreference === choice.preference,
              onSelect: () => props.onThemePreference(choice.preference),
            }))}
          />
        </div>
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
        <Overview
          data={props.data}
          theme={props.theme}
          contributorColors={contributorColors()}
          stamps={stamps()}
          times={times()}
          selected={selected()}
          compare={compare()}
          compareDate={compareDate()}
          mode={mode()}
          onMode={setMode}
          onSelect={select}
          onCompare={chooseCompare}
        />

        <div class="breakdowns">
          <For each={BREAKDOWN_CARDS}>
            {(card) => (
              <BreakdownCard
                id={card.id}
                name={card.name}
                tabs={card.tabs}
                data={props.data}
                theme={props.theme}
                contributorColors={contributorColors()}
                selected={selected()}
                compare={compare()}
                latest={selected() === last()}
                compareDate={compareDate()}
              />
            )}
          </For>
        </div>
      </Show>

      <Signals
        signals={props.signals}
        contributorColors={contributorColors()}
      />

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
