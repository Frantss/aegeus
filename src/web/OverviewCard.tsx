/** @jsxImportSource @solidjs/web */
import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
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
  theme: ThemeName;
  contributorColors?: ContributorColorScale;
  stamps: readonly string[];
  times: readonly (number | null)[];
  selected: number;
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
        return mode().subtitle;
      case "authors":
        return "Authors with at least one line at each snapshot";
      case "recent":
        return "Share of lines by the year they were added";
      case "halfLife":
        return "Share of lines still present after each year";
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
          <Show when={stat() === "lines"}>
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
        <Switch>
          <Match when={stat() === "lines"}>
            {timeChart(props.data, props.mode, "Lines of code over time")}
          </Match>
          <Match when={stat() === "authors"}>
            {timeChart(authorHistory(), "authors", "Active authors over time")}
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
            <SurvivalPanel data={props.data} theme={props.theme} />
          </Match>
        </Switch>
      </div>
      <Show when={insight()}>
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
