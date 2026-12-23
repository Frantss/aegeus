/** @jsxImportSource @solidjs/web */
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onSettled,
} from "solid-js";
import type { Datasets } from "../analysis/datasets";
import type {
  DashboardCapabilities,
  HistorySelection,
  RepositoryReport,
} from "../analysis/dashboard-contracts";
import type { SeriesKey, ThemeName, ThemePreference } from "../charts";
import { createContributorColorScale, getTheme } from "../charts";
import type { ContributorAliases } from "../charts";
import { formatMonthYear } from "../charts/svg";
import { BreakdownCard, type BreakdownTab } from "./Breakdown";
import { MenuButton } from "./components";
import { formatCount, formatDate, timelineOf } from "./data";
import { exportChartPng } from "./exportPng";
import { Overview } from "./OverviewCard";
import { ChangeChart } from "./ChangeChart";
import { RepositoryComparison } from "./RepositoryComparison";
import {
  advancePlayhead,
  playbackStart,
  reconcileSnapshot,
  resumePosition,
  runFrames,
  snapshotAtPosition,
  type PausedPlayhead,
} from "./playback";
import "./dashboard-integration.css";
import {
  COMPARE_PERIODS,
  compareIndexFor,
  DEFAULT_COMPARE_PERIOD,
  indexAtFraction,
  periodInHistory,
  repositoryName,
  snapshotForKey,
  snapshotTimes,
  timeFraction,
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
  contributorAliases?: readonly ContributorAliases[];
  capabilities?: DashboardCapabilities;
  repositories?: readonly RepositoryReport[];
  selection?: HistorySelection;
}

const THEME_CHOICES: readonly { preference: ThemePreference; label: string }[] =
  [
    { preference: "system", label: "System" },
    { preference: "light", label: "Light" },
    { preference: "dark", label: "Dark" },
  ];

export function Dashboard(props: DashboardProps) {
  const [repositoryId, setRepositoryId] = createSignal<string | null>(null);
  const active = createMemo(
    () =>
      props.repositories?.find((repo) => repo.id === repositoryId()) ??
      props.repositories?.[0],
  );
  return (
    <>
      <Show when={(props.repositories?.length ?? 0) > 1}>
        <div class="shell repository-picker">
          <label class="field" for="repository-select">
            Repository
          </label>
          <select
            id="repository-select"
            value={active()?.id}
            onChange={(event) => setRepositoryId(event.currentTarget.value)}
          >
            <For each={props.repositories}>
              {(repo) => <option value={repo.id}>{repo.label}</option>}
            </For>
          </select>
        </div>
      </Show>
      <Show
        when={active()?.id}
        keyed
        fallback={<DashboardContent {...props} />}
      >
        {(id) => (
          <DashboardContent
            {...props}
            data={active()!.data}
            repository={active()!.label}
            revision={active()!.selection.ref}
            capabilities={active()!.capabilities}
            selection={active()!.selection}
            contributorAliases={
              id === props.repositories?.[0]?.id
                ? props.contributorAliases
                : undefined
            }
          />
        )}
      </Show>
    </>
  );
}

function DashboardContent(props: DashboardProps) {
  const contributorColors = createMemo(() =>
    createContributorColorScale(
      props.data.authors.labels,
      getTheme(props.theme),
      props.contributorAliases,
    ),
  );
  const stamps = createMemo(() => timelineOf(props.data));
  const times = createMemo(() => snapshotTimes(stamps()));
  const last = () => stamps().length - 1;
  /** Each snapshot's place on the time axis, from 0 to 1. */
  const positions = createMemo(() =>
    stamps().map((_, index) => timeFraction(times(), index)),
  );

  const [selectedCursor, setSelectedCursor] = createSignal<string | "latest">(
    "latest",
  );
  const [period, setPeriod] = createSignal<ComparePeriod | null>(
    DEFAULT_COMPARE_PERIOD,
  );
  const [compareCursor, setCompareCursor] = createSignal<string | null>(null);
  const [mode, setMode] = createSignal<SeriesKey>("cohorts");
  const [exportStatus, setExportStatus] = createSignal("");
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeed] = createSignal(1);
  /** Where playback is on the time axis while playing; null when stopped. */
  const [playhead, setPlayhead] = createSignal<number | null>(null);
  /** Where the user paused, so resuming continues from there; null after a seek or step. */
  const [paused, setPaused] = createSignal<PausedPlayhead | null>(null);
  const [view, setView] = createSignal("overview");
  const available = <T,>(
    capability:
      | { readonly status: "available"; readonly data: T }
      | { readonly status: "unavailable"; readonly reason: string }
      | undefined,
  ): T | undefined =>
    capability?.status === "available" ? capability.data : undefined;
  const cutoff = () => (times()[selected()] ?? 0) / 1000;

  const selected = createMemo(() => {
    return reconcileSnapshot(selectedCursor(), stamps()).index;
  });
  const compare = createMemo(() => {
    const chosen = period();
    const index =
      chosen === null
        ? stamps().indexOf(compareCursor() ?? "")
        : compareIndexFor(times(), selected(), chosen);
    return Math.max(0, Math.min(index, selected()));
  });

  function select(index: number) {
    setPlaying(false);
    setPaused(null);
    moveTo(index);
  }

  function moveTo(index: number) {
    const next = Math.max(0, Math.min(index, last()));
    if (period() === null && compare() > next)
      setCompareCursor(stamps()[next] ?? null);
    setSelectedCursor(
      next === last() ? "latest" : (stamps()[next] ?? "latest"),
    );
  }

  function chooseCompare(index: number) {
    pause();
    setPeriod(null);
    setCompareCursor(
      stamps()[Math.max(0, Math.min(index, selected()))] ?? null,
    );
  }

  createEffect(stamps, (current) => {
    const cursor = selectedCursor();
    if (reconcileSnapshot(cursor, current).removed) {
      setSelectedCursor("latest");
      setPlaying(false);
    }
    const comparison = compareCursor();
    if (
      period() === null &&
      (comparison === null || !current.includes(comparison))
    ) {
      setPeriod(DEFAULT_COMPARE_PERIOD);
      setCompareCursor(null);
      setPlaying(false);
    }
  });

  /** The snapshot and exact position playback starts from; set just before playing begins. */
  let playStart = 0;
  let playFrom: number | null = null;
  /** The running playhead, read when pausing; it moves every frame without rendering. */
  let playheadAt: number | null = null;
  const reduceMotion = () =>
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;

  const resumeAt = () =>
    resumePosition(paused(), stamps(), positions(), selected());

  /** The playhead while playing or paused between snapshots, else the selected snapshot. */
  const position = () => {
    const moving = playing() ? playhead() : null;
    if (moving !== null) return moving;
    const held = reduceMotion() ? null : resumeAt();
    return held ?? positions()[selected()] ?? 0;
  };

  createEffect(playing, (running) => {
    if (!running) return;
    const reduced = reduceMotion();
    let current = playStart;
    let at = playFrom ?? positions()[current] ?? 0;
    playheadAt = at;
    const stop = runFrames(
      (elapsed) => {
        const next = advancePlayhead(at, elapsed, last(), speed());
        at = next.position;
        playheadAt = at;
        const index = snapshotAtPosition(positions(), at);
        if (index !== current) {
          current = index;
          moveTo(index);
        }
        setPlayhead(reduced ? (positions()[index] ?? at) : at);
        if (!next.finished) return true;
        setPlaying(false);
        return false;
      },
      {
        request: (callback) => requestAnimationFrame(callback),
        cancel: (handle) => cancelAnimationFrame(handle),
      },
    );
    return () => {
      stop();
      playheadAt = null;
      setPlayhead(null);
    };
  });
  onSettled(() => {
    const visibility = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  });

  /** Stops playback and keeps the exact playhead, so playing again continues from it. */
  function pause() {
    if (!playing()) return;
    const stamp = stamps()[selected()];
    setPaused(
      playheadAt === null || stamp === undefined
        ? null
        : { stamp, position: playheadAt },
    );
    setPlaying(false);
  }

  function togglePlayback() {
    if (playing()) {
      pause();
      return;
    }
    const held = resumeAt();
    const start =
      held === null ? playbackStart(selected(), last()) : selected();
    if (start === null || document.hidden) return;
    playStart = start;
    playFrom = held;
    setPaused(null);
    moveTo(start);
    setPlaying(true);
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
          <Show
            when={
              props.selection &&
              (!props.selection.allFiles ||
                props.selection.include.length > 0 ||
                props.selection.exclude.length > 0 ||
                props.selection.shallow === true)
            }
          >
            <p class="selection-note">
              <Show when={!props.selection!.allFiles}>
                Line counts cover recognized source files only.{" "}
              </Show>
              <Show
                when={
                  props.selection!.include.length > 0 ||
                  props.selection!.exclude.length > 0
                }
              >
                Path filters limit the analyzed files.{" "}
              </Show>
              <Show when={props.selection!.shallow === true}>
                This repository has shallow history; earlier commits are
                unavailable.
              </Show>
            </p>
          </Show>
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
                onSelect: () => {
                  pause();
                  setPeriod(choice);
                },
              }))}
            />
            <MenuButton
              id="export-menu"
              icon="download"
              label="Export"
              items={[
                {
                  label: "Full-history grouped lines chart (PNG)",
                  onSelect: () => void exportPng(mode()),
                },
                {
                  label: "Full-history survival chart (PNG)",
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

      <nav class="seg dashboard-views" aria-label="Dashboard views">
        <For
          each={[
            { id: "overview", label: "Overview" },
            { id: "growth", label: "Growth & turnover" },
            ...((props.repositories?.length ?? 0) > 1
              ? [{ id: "repositories", label: "Compare repositories" }]
              : []),
          ]}
        >
          {(item) => (
            <button
              type="button"
              class="seg-button"
              aria-pressed={view() === item.id ? "true" : "false"}
              onClick={() => {
                pause();
                setView(item.id);
              }}
            >
              {item.label}
            </button>
          )}
        </For>
      </nav>
      <Show
        when={stamps().length > 0 || view() === "repositories"}
        fallback={
          <p class="card-empty">
            This report has no snapshots. Analyze a repository with at least one
            commit.
          </p>
        }
      >
        <Show when={stamps().length > 0 && view() !== "repositories"}>
          <section class="playback" aria-label="Snapshot playback">
            <div class="playback-buttons">
              <button
                type="button"
                class="button"
                onClick={() => select(selected() - 1)}
                disabled={selected() <= 0}
              >
                Previous
              </button>
              <button
                type="button"
                class="button"
                onClick={togglePlayback}
                disabled={last() < 1}
              >
                {playing() ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                class="button"
                onClick={() => select(selected() + 1)}
                disabled={selected() >= last()}
              >
                Next
              </button>
              <label class="field">
                Speed{" "}
                <select
                  value={speed()}
                  onChange={(event) =>
                    setSpeed(Number(event.currentTarget.value))
                  }
                >
                  <option value="0.5">0.5×</option>
                  <option value="1">1×</option>
                  <option value="2">2×</option>
                  <option value="4">4×</option>
                </select>
              </label>
            </div>
            <label class="field playback-scrub">
              Snapshot{" "}
              <input
                type="range"
                min="0"
                max="1000"
                step="any"
                value={position() * 1000}
                disabled={last() < 1}
                aria-valuetext={formatDate(stamps()[selected()])}
                onInput={(event) =>
                  select(
                    indexAtFraction(
                      times(),
                      Number(event.currentTarget.value) / 1000,
                    ),
                  )
                }
                onKeyDown={(event) => {
                  const next = snapshotForKey(event.key, selected(), last());
                  if (next === null) return;
                  event.preventDefault();
                  select(next);
                }}
              />{" "}
              <span class="playback-date">
                {formatDate(stamps()[selected()])}
              </span>
            </label>
            <p class="playback-note">
              Charts keep the full-history scale. Code half-life uses the full
              history.
            </p>
          </section>
        </Show>
        <Show when={view() === "overview"}>
          <Overview
            data={props.data}
            capabilities={props.capabilities}
            theme={props.theme}
            contributorColors={contributorColors()}
            stamps={stamps()}
            times={times()}
            selected={selected()}
            position={position()}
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
        <Show when={view() === "growth"}>
          <section class="card integration-panel">
            <ChangeChart
              data={props.data}
              monthly={available(props.capabilities?.monthlyChanges)}
              theme={props.theme}
              cutoff={cutoff()}
            />
          </section>
        </Show>
        <Show when={view() === "repositories" && props.repositories}>
          <RepositoryComparison
            repositories={props.repositories!}
            theme={props.theme}
          />
        </Show>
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
