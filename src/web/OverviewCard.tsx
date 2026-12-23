/** @jsxImportSource @solidjs/web */
import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import type {
  Capability,
  DashboardCapabilities,
} from "../analysis/dashboard-contracts";
import {
  chartSeries,
  formatDuration,
  getTheme,
  seriesInsight,
  survivalInsight,
  type SeriesKey,
  type ThemeName,
  type ContributorColorScale,
} from "../charts";
import { formatCount } from "./data";
import { TimeChart } from "./MainChart";
import {
  activeAuthorsAt,
  activeAuthorsHistory,
  halfLife,
  percentChange,
  recentShare,
  sortedCurve,
  totalLinesAt,
} from "./overview";
import { SurvivalPanel } from "./Survival";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { CategorySurvival } from "./CategorySurvival";
import { LanguageComparison } from "./LanguageComparison";
import { MilestoneOverlay } from "./MilestoneOverlay";

type StatKey = "lines" | "authors" | "recent" | "halfLife";

interface ChartMode {
  key: SeriesKey;
  label: string;
  subtitle: string;
}

const CHART_MODES: readonly ChartMode[] = [
  {
    key: "cohorts",
    label: "By age",
    subtitle: "By the year each line was added",
  },
  {
    key: "authors",
    label: "By author",
    subtitle: "By the author who last changed each line",
  },
  { key: "dirs", label: "By directory", subtitle: "By top-level directory" },
  { key: "exts", label: "By extension", subtitle: "By file extension" },
];

interface OverviewProps {
  data: Datasets;
  capabilities?: DashboardCapabilities;
  theme: ThemeName;
  contributorColors?: ContributorColorScale;
  stamps: readonly string[];
  times: readonly (number | null)[];
  selected: number;
  /** Where the selected snapshot or the moving playhead sits on the time axis, 0 to 1. */
  position: number;
  compare: number;
  compareDate: string;
  mode: SeriesKey;
  onMode: (key: SeriesKey) => void;
  onSelect: (index: number) => void;
  onCompare: (index: number) => void;
}

interface Stat {
  key: StatKey;
  label: string;
  value: string;
  change: number | null;
}

/** The summary numbers as tabs, and the chart for the selected one. */
export function Overview(props: OverviewProps) {
  const [stat, setStat] = createSignal<StatKey>("lines");
  const [linesView, setLinesView] = createSignal<
    "history" | "extensions" | "milestones"
  >("history");
  const [authorsView, setAuthorsView] = createSignal<"history" | "activity">(
    "history",
  );
  const [survivalView, setSurvivalView] = createSignal<
    "overall" | "categories"
  >("overall");
  const available = <T,>(capability: Capability<T> | undefined) =>
    capability?.status === "available" ? capability.data : undefined;
  const activity = () => available(props.capabilities?.activity);
  const origins = () => available(props.capabilities?.categoryOrigins);
  const releases = () => available(props.capabilities?.releases);
  const showActivity = () =>
    authorsView() === "activity" && activity() !== undefined;
  const showCategories = () =>
    survivalView() === "categories" && (origins()?.length ?? 0) > 0;
  const standardView = () =>
    stat() === "recent" ||
    (stat() === "lines" && linesView() === "history") ||
    (stat() === "authors" && !showActivity()) ||
    (stat() === "halfLife" && !showCategories());
  const tabs: HTMLButtonElement[] = [];
  const latest = () => props.selected === props.stamps.length - 1;
  const scope = () => (latest() ? "current lines" : "lines at this snapshot");
  const compared = () => props.compare !== props.selected;
  const curve = createMemo(() => sortedCurve(props.data));
  const half = createMemo(() => halfLife(curve()));
  const recent = createMemo(() =>
    recentShare(
      props.data,
      props.selected,
      props.times[props.selected] ?? null,
    ),
  );
  const authorHistory = createMemo(() => activeAuthorsHistory(props.data));

  const stats = createMemo((): Stat[] => {
    const lines = totalLinesAt(props.data, props.selected);
    const authors = activeAuthorsAt(props.data, props.selected);
    const share = recent();
    const lastPoint = curve()[curve().length - 1];
    return [
      {
        key: "lines",
        label: "Lines of code",
        value: formatCount(lines),
        change: compared()
          ? percentChange(lines, totalLinesAt(props.data, props.compare))
          : null,
      },
      {
        key: "authors",
        label: "Active authors",
        value: formatCount(authors),
        change: compared()
          ? percentChange(authors, activeAuthorsAt(props.data, props.compare))
          : null,
      },
      {
        key: "recent",
        label: share === null ? "Written recently" : `Written in ${share.year}`,
        value: share === null ? "No data" : `${Math.round(share.percent)}%`,
        change: null,
      },
      {
        key: "halfLife",
        label: "Code half-life",
        value:
          half() !== null
            ? formatDuration(half()!)
            : lastPoint !== undefined
              ? `Over ${formatDuration(lastPoint.years)}`
              : "No data",
        change: null,
      },
    ];
  });

  const mode = () =>
    CHART_MODES.find((entry) => entry.key === props.mode) ?? CHART_MODES[0]!;

  const subtitle = () => {
    switch (stat()) {
      case "lines":
        return linesView() === "history"
          ? mode().subtitle
          : linesView() === "extensions"
            ? "Compare extension families over time"
            : releases()?.length
              ? "Milestones and release dates across the full history"
              : "Milestones across the full history";
      case "authors":
        return !showActivity()
          ? "Authors with at least one line at each snapshot"
          : "Observed contributor activity through the selected snapshot";
      case "recent":
        return "Share of lines by the year they were added";
      case "halfLife":
        return !showCategories()
          ? "Share of lines still present after each year, full history"
          : "Compare categories across the full history";
    }
  };

  const insight = createMemo(() => {
    const theme = getTheme(props.theme);
    switch (stat()) {
      case "lines":
        return seriesInsight(
          props.mode,
          chartSeries(props.data, props.mode, theme, props.contributorColors),
          props.selected,
          scope(),
        );
      case "authors": {
        const total = props.data.authors.labels.length;
        const active = activeAuthorsAt(props.data, props.selected);
        return `${formatCount(active)} of the ${formatCount(total)} people who ever contributed ${latest() ? "have" : "had"} lines in the code.`;
      }
      case "recent":
        return seriesInsight(
          "cohorts",
          chartSeries(props.data, "cohorts", theme),
          props.selected,
          scope(),
        );
      case "halfLife":
        return curve().length > 0 ? survivalInsight(curve()) : null;
    }
  });

  function onTabKeyDown(event: KeyboardEvent, position: number) {
    const count = stats().length;
    let next: number;
    if (event.key === "ArrowRight") next = (position + 1) % count;
    else if (event.key === "ArrowLeft") next = (position - 1 + count) % count;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = count - 1;
    else return;
    event.preventDefault();
    setStat(stats()[next]!.key);
    tabs[next]?.focus();
  }

  const timeChart = (
    data: Datasets,
    dataKey: SeriesKey,
    label: string,
    normalized = false,
  ) => (
    <TimeChart
      data={data}
      dataKey={dataKey}
      normalized={normalized}
      source={props.data}
      theme={props.theme}
      contributorColors={
        data === props.data ? props.contributorColors : undefined
      }
      label={label}
      stamps={props.stamps}
      times={props.times}
      selected={props.selected}
      position={props.position}
      compare={props.compare}
      onSelect={props.onSelect}
      onCompare={props.onCompare}
    />
  );

  return (
    <section class="card overview" aria-label="Overview">
      <div class="stats" role="tablist" aria-label="Summary">
        <For each={stats()}>
          {(entry, position) => (
            <button
              type="button"
              role="tab"
              class="stat"
              id={`stat-${entry.key}`}
              ref={(element) => (tabs[position()] = element)}
              aria-selected={stat() === entry.key ? "true" : "false"}
              aria-controls="overview-panel"
              tabindex={stat() === entry.key ? 0 : -1}
              onClick={() => setStat(entry.key)}
              onKeyDown={(event) => onTabKeyDown(event, position())}
            >
              <span class="stat-label">{entry.label}</span>
              <span class="stat-line">
                <span class="stat-value">{entry.value}</span>
                <Show when={entry.change !== null}>
                  <Change value={entry.change!} since={props.compareDate} />
                </Show>
              </span>
            </button>
          )}
        </For>
      </div>
      <div
        class="overview-panel"
        id="overview-panel"
        role="tabpanel"
        aria-labelledby={`stat-${stat()}`}
      >
        <div class="panel-head">
          <p class="panel-sub">{subtitle()}</p>
          <Show when={stat() === "lines" && linesView() === "history"}>
            <div class="seg" role="group" aria-label="Group lines">
              <For each={CHART_MODES}>
                {(entry) => (
                  <button
                    type="button"
                    class="seg-button"
                    aria-pressed={entry.key === props.mode ? "true" : "false"}
                    onClick={() => props.onMode(entry.key)}
                  >
                    {entry.label}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <Show when={stat() === "lines"}>
          <div
            class="seg overview-modes"
            role="group"
            aria-label="Lines of code view"
          >
            <button
              type="button"
              class="seg-button"
              aria-pressed={linesView() === "history" ? "true" : "false"}
              onClick={() => setLinesView("history")}
            >
              History
            </button>
            <button
              type="button"
              class="seg-button"
              aria-pressed={linesView() === "extensions" ? "true" : "false"}
              onClick={() => setLinesView("extensions")}
            >
              Compare extensions
            </button>
            <button
              type="button"
              class="seg-button"
              aria-pressed={linesView() === "milestones" ? "true" : "false"}
              onClick={() => setLinesView("milestones")}
            >
              {releases()?.length ? "Milestones & releases" : "Milestones"}
            </button>
          </div>
        </Show>
        <Show when={stat() === "authors" && activity()}>
          <div
            class="seg overview-modes"
            role="group"
            aria-label="Authors view"
          >
            <button
              type="button"
              class="seg-button"
              aria-pressed={authorsView() === "history" ? "true" : "false"}
              onClick={() => setAuthorsView("history")}
            >
              Line history
            </button>
            <button
              type="button"
              class="seg-button"
              aria-pressed={authorsView() === "activity" ? "true" : "false"}
              onClick={() => setAuthorsView("activity")}
            >
              Activity &amp; tenure
            </button>
          </div>
        </Show>
        <Show when={stat() === "halfLife" && origins()?.length}>
          <div
            class="seg overview-modes"
            role="group"
            aria-label="Code half-life view"
          >
            <button
              type="button"
              class="seg-button"
              aria-pressed={survivalView() === "overall" ? "true" : "false"}
              onClick={() => setSurvivalView("overall")}
            >
              Overall
            </button>
            <button
              type="button"
              class="seg-button"
              aria-pressed={survivalView() === "categories" ? "true" : "false"}
              onClick={() => setSurvivalView("categories")}
            >
              Compare categories
            </button>
          </div>
        </Show>
        <Switch>
          <Match when={stat() === "lines"}>
            <Switch>
              <Match when={linesView() === "history"}>
                {timeChart(props.data, props.mode, "Lines of code over time")}
              </Match>
              <Match when={linesView() === "extensions"}>
                <LanguageComparison
                  data={props.data}
                  theme={props.theme}
                  selected={props.selected}
                  position={props.position}
                />
              </Match>
              <Match when={linesView() === "milestones"}>
                <MilestoneOverlay
                  data={props.data}
                  theme={props.theme}
                  releases={releases()}
                  selected={props.selected}
                  position={props.position}
                  onSelect={props.onSelect}
                />
              </Match>
            </Switch>
          </Match>
          <Match when={stat() === "authors"}>
            <Show
              when={showActivity() && activity()}
              fallback={timeChart(
                authorHistory(),
                "authors",
                "Active authors over time",
              )}
            >
              {(value) => (
                <ActivityHeatmap
                  activity={value()}
                  theme={props.theme}
                  cutoff={(props.times[props.selected] ?? 0) / 1000}
                />
              )}
            </Show>
          </Match>
          <Match when={stat() === "recent"}>
            {timeChart(
              props.data,
              "cohorts",
              "Share of lines by year added",
              true,
            )}
          </Match>
          <Match when={stat() === "halfLife"}>
            <Show
              when={showCategories() ? origins() : undefined}
              fallback={<SurvivalPanel data={props.data} theme={props.theme} />}
            >
              {(value) => (
                <CategorySurvival origins={value()} theme={props.theme} />
              )}
            </Show>
          </Match>
        </Switch>
      </div>
      <Show when={standardView() && insight()}>
        {(text) => (
          <footer class="card-foot">
            <strong>{text()}</strong>
          </footer>
        )}
      </Show>
    </section>
  );
}

/** A Plausible-style change: an arrow and the size of the change in percent. */
function Change(props: { value: number; since: string }) {
  const size = () => Math.abs(props.value);
  const direction = () =>
    size() < 0.5 ? "flat" : props.value > 0 ? "up" : "down";
  const text = () =>
    size() > 0 && size() < 1 ? "<1%" : `${Math.round(size())}%`;
  const spoken = () =>
    direction() === "flat"
      ? `About the same as ${props.since}`
      : `${direction() === "up" ? "Up" : "Down"} ${text()} since ${props.since}`;
  return (
    <span class="change" data-direction={direction()} title={spoken()}>
      <svg
        class="change-arrow"
        width="12"
        height="12"
        viewBox="0 0 12 12"
        aria-hidden="true"
      >
        <path d="M3 9 9 3M4.5 3H9v4.5" />
      </svg>
      <span aria-hidden="true">{direction() === "flat" ? "0%" : text()}</span>
      <span class="sr-only">{spoken()}</span>
    </span>
  );
}
