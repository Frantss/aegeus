/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import type { Release } from "../analysis/dashboard-contracts";
import { chartPlotArea, renderChart, type ThemeName } from "../charts";
import { useElementWidth } from "./components";
import { formatCount, formatDate } from "./data";
import { chartHeight } from "./MainChart";
import { snapshotTimes, totalLinesAt } from "./overview";
import {
  mapReleases,
  milestones,
  selectedSnapshotFraction,
} from "./milestone-calculations";
import "./milestone-overlay.css";

interface Props {
  data: Datasets;
  theme: ThemeName;
  releases: readonly Release[] | undefined;
  selected?: number;
  onSelect: (index: number) => void;
}

interface Marker {
  id: string;
  name: string;
  time: number;
  index: number;
  detail: string;
  kind: "milestone" | "release";
}

export function MilestoneOverlay(props: Props) {
  const [width, measure] = useElementWidth(880);
  const [showMilestones, setShowMilestones] = createSignal(true);
  const [showReleases, setShowReleases] = createSignal(true);
  const [selected, setSelected] = createSignal<string[]>([]);
  const stamps = () => props.data.authors.ts;
  const times = createMemo(() => snapshotTimes(stamps()));
  const totals = createMemo(() =>
    stamps().map((_, index) => totalLinesAt(props.data, index)),
  );
  const chartData = createMemo(() => ({
    ...props.data,
    authors: { ts: stamps(), labels: ["Lines"], y: [totals()] },
  }));
  const options = createMemo(() => ({
    width: width(),
    height: chartHeight(width()),
    theme: props.theme,
    plotOnly: true,
  }));
  const plot = createMemo(() =>
    chartPlotArea(chartData(), "authors", options()),
  );
  const markup = createMemo(() =>
    renderChart(chartData(), "authors", options()),
  );
  const markers = createMemo((): Marker[] => {
    const observed: Marker[] = showMilestones()
      ? milestones(times(), totals()).map((m) => ({
          id: `m:${m.threshold}`,
          name: `${formatCount(m.threshold)} lines`,
          time: m.time,
          index: m.index,
          detail: `First observed ${formatDate(stamps()[m.index])}: ${formatCount(m.total)} lines`,
          kind: "milestone",
        }))
      : [];
    const releases: Marker[] =
      showReleases() && props.releases?.length
        ? mapReleases(props.releases, times()).map(
            ({ release, time, index }) => ({
              id: `r:${release.name}`,
              name: release.name,
              time,
              index,
              detail: `${release.tagTimeUtc ? "Tag" : "Commit"}: ${new Date(time).toISOString()} · Tagged commit: ${release.commitTimeUtc} · Nearest sample ${formatDate(stamps()[index])}: ${formatCount(totals()[index] ?? 0)} lines`,
              kind: "release",
            }),
          )
        : [];
    return [...observed, ...releases].sort(
      (a, b) => a.time - b.time || a.id.localeCompare(b.id),
    );
  });
  const visibleMarkers = createMemo(() =>
    markers().filter((marker) => {
      const first = times()[0],
        last = times().at(-1);
      return (
        first != null &&
        last != null &&
        marker.time >= first &&
        marker.time <= last
      );
    }),
  );
  const position = (time: number) => {
    const first = times()[0]!,
      last = times().at(-1)!;
    const fraction = last > first ? (time - first) / (last - first) : 0.5;
    return (
      ((plot().plotLeft + fraction * (plot().plotRight - plot().plotLeft)) /
        width()) *
      100
    );
  };
  const selectedMarkers = createMemo(() =>
    selected().flatMap((id) => markers().filter((marker) => marker.id === id)),
  );
  const selectedFraction = createMemo(() =>
    selectedSnapshotFraction(times(), props.selected),
  );
  function choose(marker: Marker) {
    setSelected((current) =>
      current.includes(marker.id)
        ? current.filter((id) => id !== marker.id)
        : [...(current.length >= 2 ? [] : current), marker.id],
    );
    props.onSelect(marker.index);
  }
  return (
    <section
      class="milestone-overlay"
      data-theme={props.theme}
      aria-label="Historical milestones"
    >
      <header class="milestone-overlay-head">
        <strong>Historical milestones</strong>
        <span>Selected lines · sampled history</span>
        <div class="milestone-overlay-controls">
          <label>
            <input
              type="checkbox"
              checked={showMilestones()}
              onChange={(event) =>
                setShowMilestones(event.currentTarget.checked)
              }
            />{" "}
            Milestones
          </label>
          <Show when={props.releases?.length}>
            <label>
              <input
                type="checkbox"
                checked={showReleases()}
                onChange={(event) =>
                  setShowReleases(event.currentTarget.checked)
                }
              />{" "}
              Releases
            </label>
          </Show>
        </div>
      </header>
      <Show
        when={stamps().length > 0}
        fallback={<p>No sampled history to display.</p>}
      >
        <div
          class="milestone-overlay-chart"
          ref={measure}
          style={{ height: `${chartHeight(width())}px` }}
        >
          <div class="milestone-overlay-svg" innerHTML={markup()} />
          <For each={visibleMarkers()}>
            {(marker) => (
              <span
                class={`milestone-overlay-mark ${marker.kind}`}
                aria-hidden="true"
                style={{
                  left: `${position(marker.time)}%`,
                  top: `${plot().plotTop}px`,
                  height: `${plot().plotBottom - plot().plotTop}px`,
                }}
              />
            )}
          </For>
          <Show when={selectedFraction() !== null}>
            <span
              class="milestone-overlay-cursor"
              aria-hidden="true"
              style={{
                left: `${((plot().plotLeft + selectedFraction()! * (plot().plotRight - plot().plotLeft)) / width()) * 100}%`,
                top: `${plot().plotTop}px`,
                height: `${plot().plotBottom - plot().plotTop}px`,
              }}
            />
            <span class="milestone-overlay-sr">
              Selected snapshot {formatDate(stamps()[props.selected!])}:{" "}
              {formatCount(totals()[props.selected!] ?? 0)} lines.
            </span>
          </Show>
        </div>
        <p class="milestone-overlay-status" aria-live="polite">
          <Show
            when={selectedMarkers().length === 2}
            fallback={
              selectedMarkers().length === 1
                ? "Choose another marker to compare."
                : "Select two markers to compare."
            }
          >
            {(() => {
              const [a, b] = selectedMarkers()
                .slice()
                .sort((x, y) => x.time - y.time);
              return `${a!.name} to ${b!.name}: ${((b!.time - a!.time) / 86400000).toFixed(1)} days`;
            })()}
          </Show>
        </p>
        <ul
          class="milestone-overlay-list"
          aria-label={
            props.releases?.length ? "Milestones and releases" : "Milestones"
          }
        >
          <For each={markers()}>
            {(marker) => (
              <li>
                <button
                  type="button"
                  aria-pressed={
                    selected().includes(marker.id) ? "true" : "false"
                  }
                  onClick={() => choose(marker)}
                >
                  <span
                    class={`milestone-overlay-symbol ${marker.kind}`}
                    aria-hidden="true"
                  />
                  <span>
                    <strong>{marker.name}</strong>
                    <small>{marker.detail}</small>
                  </span>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
