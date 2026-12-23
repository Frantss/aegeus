/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type {
  RepositoryAlignment,
  RepositoryReport,
  RepositoryScale,
} from "../analysis/dashboard-contracts";
import { getTheme, type ThemeName } from "../charts";
import {
  comparisonSeries,
  comparisonSampleKey,
  findComparisonSample,
  GAP_DAYS,
  segments,
  selectionDifferences,
  type ComparisonMetric,
} from "./repository-comparison-data";
import { useElementWidth } from "./components";
import "./repository-comparison.css";

export function RepositoryComparison(props: {
  repositories: readonly RepositoryReport[];
  theme: ThemeName;
}) {
  const [width, measure] = useElementWidth(780);
  const plotRight = () => Math.max(100, width() - 20);
  const [alignment, setAlignment] =
    createSignal<RepositoryAlignment>("calendar");
  const [scale, setScale] = createSignal<RepositoryScale>("absolute");
  const [metric, setMetric] = createSignal<ComparisonMetric>("lines");
  const [selected, setSelected] = createSignal<string | null>(null);
  const [excluded, setExcluded] = createSignal<readonly string[]>([]);
  const reports = createMemo(() =>
    props.repositories.filter((report) => !excluded().includes(report.id)),
  );
  const series = createMemo(() =>
    reports().map((report) => comparisonSeries(report, metric(), alignment())),
  );
  const differences = createMemo(() => selectionDifferences(reports()));
  const samples = createMemo(() => series().flatMap((entry) => entry.samples));
  const domain = createMemo(() => {
    const values = samples().map((sample) => sample.x);
    return values.length
      ? ([Math.min(...values), Math.max(...values)] as const)
      : ([0, 1] as const);
  });
  const maximum = createMemo(() =>
    scale() === "observed-peak"
      ? 100
      : Math.max(1, ...samples().map((sample) => sample.value)),
  );
  const x = (value: number) =>
    50 +
    ((value - domain()[0]) / (domain()[1] - domain()[0] || 1)) *
      (plotRight() - 50);
  const y = (value: number) => 220 - (value / maximum()) * 190;
  const value = (raw: number, peak: number | null) =>
    scale() === "absolute" ? raw : peak ? (raw / peak) * 100 : 0;
  const color = (index: number) =>
    getTheme(props.theme).chart.categorical[
      index % getTheme(props.theme).chart.categorical.length
    ]!;
  const date = (time: number) => new Date(time).toISOString().slice(0, 10);
  const endpoint = (n: number) =>
    alignment() === "calendar" ? date(n) : `${Math.round(n)} days`;
  const readout = createMemo(() =>
    findComparisonSample(series(), metric(), selected()),
  );
  const noOverlap = createMemo(() => {
    const covered = series().filter((entry) => entry.samples.length);
    return (
      covered.length > 1 &&
      Math.max(...covered.map((entry) => entry.samples[0]!.x)) >
        Math.min(
          ...covered.map((entry) => entry.samples[entry.samples.length - 1]!.x),
        )
    );
  });
  return (
    <section class="repo-comparison" aria-label="Repository comparison">
      <header class="repo-comparison__header">
        <div>
          <h2>Repository comparison</h2>
          <p>All observed samples, each repository on its own timeline</p>
        </div>
        <div class="repo-comparison__controls">
          <label class="field">
            Metric
            <select
              value={metric()}
              onChange={(event) =>
                setMetric(event.currentTarget.value as ComparisonMetric)
              }
            >
              <option value="lines">Lines</option>
              <option value="authors">Authors with surviving lines</option>
            </select>
          </label>
          <label class="field">
            Timeline
            <select
              value={alignment()}
              onChange={(event) =>
                setAlignment(event.currentTarget.value as RepositoryAlignment)
              }
            >
              <option value="calendar">Calendar date</option>
              <option value="elapsed">Since first sample</option>
            </select>
          </label>
          <label class="field">
            Scale
            <select
              value={scale()}
              onChange={(event) =>
                setScale(event.currentTarget.value as RepositoryScale)
              }
            >
              <option value="absolute">Absolute</option>
              <option value="observed-peak">Share of observed peak</option>
            </select>
          </label>
        </div>
      </header>
      <fieldset class="repo-comparison__repositories">
        <legend>Repositories to compare</legend>
        <For each={props.repositories}>
          {(report) => (
            <label>
              <input
                type="checkbox"
                checked={!excluded().includes(report.id)}
                onChange={(event) =>
                  setExcluded(
                    event.currentTarget.checked
                      ? excluded().filter((id) => id !== report.id)
                      : [...excluded(), report.id],
                  )
                }
              />
              {report.label}
              {report === props.repositories[0] ? " (primary)" : ""}
            </label>
          )}
        </For>
      </fieldset>
      <p class="repo-comparison__note">
        {scale() === "observed-peak"
          ? "Each value is a percentage of that repository’s observed peak over the entire displayed history. Zero peaks cannot be normalized."
          : "Values are absolute counts."}{" "}
        Gaps over {GAP_DAYS} days are not connected.
      </p>
      <Show when={differences().length}>
        <p class="repo-comparison__warning">
          Analysis options differ: {differences().join(", ")}. Results may not
          be directly comparable.
        </p>
      </Show>
      <Show when={noOverlap()}>
        <p class="repo-comparison__warning">
          The selected histories have no common coverage on this timeline.
        </p>
      </Show>
      <For each={series()}>
        {(entry) => (
          <Show
            when={
              entry.samples.length < 2 ||
              (scale() === "observed-peak" && entry.peak === 0)
            }
          >
            <p class="repo-comparison__warning">
              {entry.report.label}:{" "}
              {entry.samples.length < 2
                ? "Fewer than two valid samples; coverage is insufficient for a trend."
                : "Observed peak is zero; normalization is unavailable."}
            </p>
          </Show>
        )}
      </For>
      <Show
        when={samples().length}
        fallback={
          <p>
            No valid samples in the selected repositories. Select a repository
            with sampled history.
          </p>
        }
      >
        <div class="repo-comparison__legend">
          <For each={series()}>
            {(entry, index) => (
              <span>
                <i style={{ "background-color": color(index()) }} />
                {entry.report.label}
                <Show when={scale() === "observed-peak" && entry.peak !== null}>
                  {" "}
                  (peak {entry.peak?.toLocaleString()})
                </Show>
              </span>
            )}
          </For>
        </div>
        <div ref={measure}>
          <svg
            class="repo-comparison__chart chart-plot"
            viewBox={`0 0 ${width()} 250`}
            role="img"
            aria-label={`${metric() === "lines" ? "Lines" : "Authors with surviving lines"} by ${alignment() === "calendar" ? "calendar date" : "days since first sample"}`}
          >
            <For each={[0, 0.5, 1]}>
              {(fraction) => (
                <g>
                  <line
                    x1="50"
                    x2={plotRight()}
                    y1={y(maximum() * fraction)}
                    y2={y(maximum() * fraction)}
                    stroke="var(--rule)"
                  />
                  <text
                    x="44"
                    y={y(maximum() * fraction) + 4}
                    text-anchor="end"
                  >
                    {Math.round(maximum() * fraction).toLocaleString()}
                    {scale() === "observed-peak" ? "%" : ""}
                  </text>
                </g>
              )}
            </For>
            <text x="50" y="242" text-anchor="start">
              {endpoint(domain()[0])}
            </text>
            <text x={plotRight()} y="242" text-anchor="end">
              {endpoint(domain()[1])}
            </text>
            <For each={series()}>
              {(entry, index) => (
                <Show when={!(scale() === "observed-peak" && !entry.peak)}>
                  <For each={segments(entry.samples)}>
                    {(segment) => (
                      <polyline
                        fill="none"
                        stroke={color(index())}
                        stroke-width="2"
                        stroke-dasharray={
                          index() % 3 === 1
                            ? "6 3"
                            : index() % 3 === 2
                              ? "2 3"
                              : undefined
                        }
                        points={segment
                          .map(
                            (sample) =>
                              `${x(sample.x)},${y(value(sample.value, entry.peak))}`,
                          )
                          .join(" ")}
                      />
                    )}
                  </For>
                  <For each={entry.samples}>
                    {(sample) => (
                      <circle
                        cx={x(sample.x)}
                        cy={y(value(sample.value, entry.peak))}
                        r="2.5"
                        fill={color(index())}
                        onPointerEnter={() =>
                          setSelected(
                            comparisonSampleKey(
                              entry.report.id,
                              metric(),
                              sample,
                            ),
                          )
                        }
                      >
                        <title>
                          {entry.report.label}: {date(sample.time)},{" "}
                          {sample.value.toLocaleString()}
                        </title>
                      </circle>
                    )}
                  </For>
                </Show>
              )}
            </For>
          </svg>
        </div>
        <label class="field repo-comparison__sample">
          Inspect an actual sample
          <select
            value={readout() ? selected()! : ""}
            onChange={(event) => setSelected(event.currentTarget.value || null)}
          >
            <option value="">Choose a sample</option>
            <For each={series()}>
              {(entry) => (
                <optgroup label={entry.report.label}>
                  <For each={entry.samples}>
                    {(sample) => (
                      <option
                        value={comparisonSampleKey(
                          entry.report.id,
                          metric(),
                          sample,
                        )}
                      >
                        {date(sample.time)}: {sample.value.toLocaleString()}
                      </option>
                    )}
                  </For>
                </optgroup>
              )}
            </For>
          </select>
        </label>
        <Show when={readout()}>
          {(current) => (
            <p class="repo-comparison__readout" aria-live="polite">
              <strong>{current().entry.report.label}</strong>:{" "}
              {new Date(current().sample.time).toISOString()},{" "}
              {current().sample.value.toLocaleString()}{" "}
              {metric() === "lines" ? "lines" : "authors"}
              <Show when={scale() === "observed-peak" && current().entry.peak}>
                {" "}
                (
                {value(current().sample.value, current().entry.peak).toFixed(1)}
                % of observed peak {current().entry.peak?.toLocaleString()})
              </Show>
            </p>
          )}
        </Show>
      </Show>
    </section>
  );
}
