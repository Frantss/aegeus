/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { ContributorColorScale } from "../charts/contributor-colors";
import type {
  DashboardOwnership,
  DashboardSignals,
  DashboardWindowCounts,
} from "../insights/dashboard-types";
import { formatCount } from "./data";
import { RelatedChanges } from "./RelatedChanges";
import { ownershipMatching } from "./signal-queries";
import "./signals.css";

type Group = "files" | "modules" | "directories";
type Sort = "active" | "rising" | "declining";

const percentage = (part: number, total: number) =>
  total > 0 ? `${Math.round((part / total) * 100)}%` : "0%";
const date = (time: number | null) =>
  time === null ? "Not available" : new Date(time).toISOString().slice(0, 10);

export function Signals(props: {
  signals?: DashboardSignals;
  contributorColors?: ContributorColorScale;
}) {
  const [minimum, setMinimum] = createSignal(0);
  const [ownershipQuery, setOwnershipQuery] = createSignal("");
  const [group, setGroup] = createSignal<Group>("files");
  const [sort, setSort] = createSignal<Sort>("active");
  const [generated, setGenerated] = createSignal(false);
  const [activityLimit, setActivityLimit] = createSignal(8);

  const ownership = createMemo(() =>
    ownershipMatching(
      props.signals?.ownership ?? [],
      minimum(),
      ownershipQuery(),
    ),
  );
  const counts = (row: {
    all: DashboardWindowCounts;
    withoutGenerated: DashboardWindowCounts;
  }) => (generated() ? row.all : row.withoutGenerated);
  const activity = createMemo(() =>
    [...(props.signals?.activity[group()] ?? [])]
      .filter((row) => counts(row).prior > 0 || counts(row).recent > 0)
      .sort((a, b) => {
        const x = counts(a),
          y = counts(b);
        const value = (c: DashboardWindowCounts) =>
          sort() === "active"
            ? c.recent + c.prior
            : sort() === "rising"
              ? c.recent - c.prior
              : c.prior - c.recent;
        return value(y) - value(x) || a.name.localeCompare(b.name);
      }),
  );
  const activityMax = createMemo(() =>
    Math.max(
      1,
      ...activity()
        .slice(0, activityLimit())
        .flatMap((row) => [counts(row).prior, counts(row).recent]),
    ),
  );
  const windowDays = () =>
    Math.round((props.signals?.activityWindowMs ?? 0) / 86400000);

  return (
    <section class="signals" aria-labelledby="signals-title">
      <h2 id="signals-title">Repository signals</h2>
      <Show
        when={props.signals}
        fallback={
          <p class="signals-note">
            Signals are not available for this report. Run a new analysis to
            include them.
          </p>
        }
      >
        {(signals) => (
          <>
            <p class="signals-note">
              At analyzed revision <code>{signals().anchor.oid}</code> (
              {date(signals().anchor.committedAt)} UTC). These panels do not
              follow the historical snapshot selector.
            </p>
            <div class="signals-grid">
              <section class="signals-panel" aria-labelledby="ownership-title">
                <h3 id="ownership-title">Who owns the lines?</h3>
                <p class="signals-note">
                  Modules ranked by the largest contributor’s attributed lines.
                  Select details for every contributor and their latest module
                  touch.
                </p>
                <Show
                  when={signals().coverage.ownership.missingFiles.length > 0}
                >
                  <p class="signals-note">
                    Ownership is incomplete for{" "}
                    {formatCount(
                      signals().coverage.ownership.missingFiles.length,
                    )}{" "}
                    files across this analysis.
                  </p>
                </Show>
                <label class="signals-control">
                  Minimum attributed lines{" "}
                  <input
                    type="number"
                    min="0"
                    step="10"
                    value={minimum()}
                    onInput={(e) => {
                      setMinimum(
                        Math.max(0, Number(e.currentTarget.value) || 0),
                      );
                    }}
                  />
                </label>
                <label class="signals-control signals-search">
                  Search modules
                  <input
                    type="search"
                    value={ownershipQuery()}
                    onInput={(e) => setOwnershipQuery(e.currentTarget.value)}
                  />
                </label>
                <p class="signals-note">
                  {formatCount(ownership().length)} modules. Bars show each
                  contributor's share of attributed lines.
                </p>
                <div
                  class="signals-ownership-list"
                  role="region"
                  aria-label="Matching ownership modules"
                  tabindex="0"
                >
                  <For
                    each={ownership()}
                    fallback={
                      <p>
                        No modules match. Change the search or lower the line
                        threshold.
                      </p>
                    }
                  >
                    {(row) => (
                      <OwnershipRow
                        row={row}
                        contributorColors={props.contributorColors}
                      />
                    )}
                  </For>
                </div>
                <p class="signals-note">
                  {props.contributorColors
                    ? "Colors identify contributors across modules. "
                    : "Contributor colors are unavailable. "}
                  Latest touch includes first-parent changes.
                </p>
              </section>
              <section class="signals-panel" aria-labelledby="activity-title">
                <h3 id="activity-title">Where is activity changing?</h3>
                <p class="signals-note">
                  Two consecutive {windowDays()}-day windows ending at the
                  analyzed revision. Bars count first-parent commits touching
                  each group.
                </p>
                <div class="signals-controls">
                  <label class="signals-control">
                    Group by{" "}
                    <select
                      value={group()}
                      onChange={(e) => {
                        setGroup(e.currentTarget.value as Group);
                        setActivityLimit(8);
                      }}
                    >
                      <option value="files">File</option>
                      <option value="modules">Module</option>
                      <option value="directories">Directory</option>
                    </select>
                  </label>
                  <label class="signals-control">
                    Sort by{" "}
                    <select
                      value={sort()}
                      onChange={(e) => {
                        setSort(e.currentTarget.value as Sort);
                        setActivityLimit(8);
                      }}
                    >
                      <option value="active">Most active</option>
                      <option value="rising">Most rising</option>
                      <option value="declining">Most declining</option>
                    </select>
                  </label>
                  <label class="signals-check">
                    <input
                      type="checkbox"
                      checked={generated()}
                      onChange={(e) => {
                        setGenerated(e.currentTarget.checked);
                        setActivityLimit(8);
                      }}
                    />{" "}
                    Include generated paths
                  </label>
                </div>
                <p class="signals-note">
                  {formatCount(activity().length)} groups with touches in either
                  window
                  {generated()
                    ? ""
                    : ". Generated paths hidden by path-name heuristic"}
                  . Shared scale: 0 to {activityMax()} commits.
                </p>
                <For
                  each={activity().slice(0, activityLimit())}
                  fallback={
                    <p>No selected paths were touched in these windows.</p>
                  }
                >
                  {(row) => (
                    <div class="signals-row">
                      <div class="signals-row-head">
                        <strong>{row.name}</strong>
                        <span>
                          {counts(row).recent - counts(row).prior > 0
                            ? "+"
                            : ""}
                          {counts(row).recent - counts(row).prior} commits
                        </span>
                      </div>
                      <Bar
                        subject={row.name}
                        label="Prior"
                        value={counts(row).prior}
                        max={activityMax()}
                        prior
                      />
                      <Bar
                        subject={row.name}
                        label="Recent"
                        value={counts(row).recent}
                        max={activityMax()}
                      />
                    </div>
                  )}
                </For>
                <Show when={activity().length > activityLimit()}>
                  <button
                    type="button"
                    onClick={() => setActivityLimit(activityLimit() + 8)}
                  >
                    Show more groups ({activity().length - activityLimit()}{" "}
                    remaining)
                  </button>
                </Show>
                <p class="signals-note">
                  Each group counts a commit once, even when several files
                  changed. Generated paths are identified by name, not content.
                </p>
              </section>
            </div>
            <RelatedChanges signals={signals()} />
          </>
        )}
      </Show>
    </section>
  );
}

function OwnershipRow(props: {
  row: DashboardOwnership;
  contributorColors?: ContributorColorScale;
}) {
  const [active, setActive] = createSignal<number | null>(null);
  const label = (index: number) => {
    const contributor = props.row.contributors[index];
    return contributor
      ? `${contributor.name}: ${formatCount(contributor.lines)} lines, ${percentage(contributor.lines, props.row.totalLines)} of ${formatCount(props.row.totalLines)} attributed lines`
      : "";
  };
  return (
    <div class="signals-row">
      <div class="signals-row-head">
        <strong>{props.row.module.name}</strong>
        <span>
          {formatCount(props.row.totalLines)} lines · top{" "}
          {percentage(
            props.row.contributors[0]?.lines ?? 0,
            props.row.totalLines,
          )}
        </span>
      </div>
      <div
        class="signals-stack"
        aria-label={`Contributors to ${props.row.module.name}`}
      >
        <For each={props.row.contributors}>
          {(contributor, index) => (
            <button
              type="button"
              class="signals-segment"
              aria-label={label(index())}
              style={{
                width: `${props.row.totalLines > 0 ? (contributor.lines / props.row.totalLines) * 100 : 0}%`,
                background:
                  props.contributorColors?.(contributor.name) ?? "var(--muted)",
              }}
              onMouseEnter={() => setActive(index())}
              onFocus={() => setActive(index())}
              onClick={() => setActive(index())}
            />
          )}
        </For>
      </div>
      <Show when={active() !== null}>
        <p class="signals-readout" role="status">
          {label(active()!)}
        </p>
      </Show>
      <details>
        <summary>Contributor details · {props.row.contributors.length}</summary>
        <ul class="signals-people">
          <For each={props.row.contributors}>
            {(contributor, index) => (
              <li>
                <button
                  type="button"
                  class="signals-person"
                  onMouseEnter={() => setActive(index())}
                  onFocus={() => setActive(index())}
                  onClick={() => setActive(index())}
                >
                  <i
                    aria-hidden="true"
                    class="signals-swatch signals-segment"
                    style={{
                      background:
                        props.contributorColors?.(contributor.name) ??
                        "var(--muted)",
                    }}
                  />
                  {contributor.name} ·{" "}
                  {percentage(contributor.lines, props.row.totalLines)} (
                  {formatCount(contributor.lines)} lines)
                  {contributor.unknown ? " · unknown" : ""}
                </button>
                <span>
                  Latest module touch: {date(contributor.latestModuleTouch)}
                </span>
              </li>
            )}
          </For>
        </ul>
      </details>
      <Show when={props.row.missingFiles.length > 0}>
        <p class="signals-note">
          Ownership is incomplete for{" "}
          {formatCount(props.row.missingFiles.length)} files.
        </p>
      </Show>
    </div>
  );
}

function Bar(props: {
  subject?: string;
  label: string;
  value: number;
  max: number;
  prior?: boolean;
}) {
  const [active, setActive] = createSignal(false);
  const description = () =>
    `${props.subject ? `${props.subject}: ` : ""}${props.label}, ${formatCount(props.value)} commits`;
  return (
    <div class="signals-bar">
      <span>{props.label}</span>
      <button
        type="button"
        class="signals-track"
        aria-label={description()}
        onMouseEnter={() => setActive(true)}
        onFocus={() => setActive(true)}
        onClick={() => setActive(true)}
      >
        <div
          class={props.prior ? "signals-fill is-prior" : "signals-fill"}
          style={{ width: percentage(props.value, props.max) }}
        />
      </button>
      <span>{props.value}</span>
      <Show when={active()}>
        <span class="signals-readout" role="status">
          {description()}
        </span>
      </Show>
    </div>
  );
}
