/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type { ContributorActivity } from "../analysis/dashboard-contracts";
import {
  createContributorColorScale,
  getTheme,
  type ThemeName,
} from "../charts";
import "./activity-heatmap.css";
import { activityPolicyLabel } from "./activity-policy";
import {
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
import { activityLabels } from "./activity-labels";
import { formatDate } from "./data";

const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const date = (day: string) => Date.parse(`${day}T00:00:00Z`);
const month = (time: number, offset: number) => {
  const d = new Date(time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1);
};
type Person = ContributorActivity["contributors"][number];
type Cell = { label: string; count: number | null; tone: string };
type CellReading = { row: number; column: number; x: number; y: number };

const commits = (count: number | null) =>
  count === null
    ? "Not fully observed"
    : `${count} ${count === 1 ? "commit" : "commits"}${count === 0 ? ", inactive" : ""}`;

function Heatmap(props: {
  rows: readonly { label: string; cells: readonly Cell[] }[];
  columns: readonly string[];
  title: string;
}) {
  let root!: HTMLDivElement;
  let frame: HTMLDivElement | undefined;
  const [frameWidth, setFrameWidth] = createSignal(0);
  const [frameHeight, setFrameHeight] = createSignal(0);

  /** Where a cell's center sits inside the frame, as a reading. */
  function readingFor(cell: Element): CellReading | null {
    if (frame === undefined) return null;
    const [row, column] = (cell.getAttribute("data-position") ?? "")
      .split(":")
      .map(Number);
    if (row === undefined || column === undefined) return null;
    const box = cell.getBoundingClientRect();
    const outer = frame.getBoundingClientRect();
    setFrameWidth(outer.width);
    setFrameHeight(outer.height);
    return {
      row,
      column,
      x: box.left + box.width / 2 - outer.left,
      y: box.top + box.height / 2 - outer.top,
    };
  }

  /** The cell under a point, or the nearest one in the same row when the point is in a gap. */
  function cellAt(x: number, y: number): Element | null {
    if (frame === undefined) return null;
    const outer = frame.getBoundingClientRect();
    const clientX = outer.left + x;
    const clientY = outer.top + y;
    const hit = document.elementFromPoint(clientX, clientY);
    if (hit === null || !frame.contains(hit)) return null;
    if (hit.classList.contains("activity-cell")) return hit;
    const row = hit.closest(".activity-row");
    if (row === null || row.classList.contains("activity-axis")) return null;
    let best: Element | null = null;
    let distance = Number.POSITIVE_INFINITY;
    for (const cell of row.querySelectorAll(".activity-cell")) {
      const box = cell.getBoundingClientRect();
      const gap = Math.abs(box.left + box.width / 2 - clientX);
      if (gap < distance) {
        distance = gap;
        best = cell;
      }
    }
    return distance <= 12 ? best : null;
  }

  const hover = useChartHover<CellReading>({
    pick: (x, y) => {
      const cell = cellAt(x, y);
      return cell === null ? null : readingFor(cell);
    },
  });
  const readout = createMemo((): ReadoutContent | null => {
    const reading = hover.active();
    if (reading === null) return null;
    const cell = props.rows[reading.row]?.cells[reading.column];
    if (cell === undefined) return null;
    return {
      title: cell.label.replace(/\d{4}-\d{2}-\d{2}/g, (day) => formatDate(day)),
      rows: [
        {
          label: "Commits",
          value:
            cell.count === null ? "Not fully observed" : String(cell.count),
          color: cell.count === null ? undefined : cell.tone,
        },
      ],
      x: reading.x,
      y: reading.y,
    };
  });
  const [focus, setFocus] = createSignal("0:0");
  const tabPosition = () => {
    const [row, column] = focus().split(":").map(Number);
    return props.rows[row!]?.cells[column!] ? focus() : "0:0";
  };
  const move = (event: KeyboardEvent, row: number, column: number) => {
    const delta =
      event.key === "ArrowRight"
        ? [0, 1]
        : event.key === "ArrowLeft"
          ? [0, -1]
          : event.key === "ArrowDown"
            ? [1, 0]
            : event.key === "ArrowUp"
              ? [-1, 0]
              : null;
    if (!delta) return;
    event.preventDefault();
    const r = Math.max(0, Math.min(props.rows.length - 1, row + delta[0]!));
    const c = Math.max(
      0,
      Math.min((props.rows[r]?.cells.length ?? 1) - 1, column + delta[1]!),
    );
    setFocus(`${r}:${c}`);
    root
      .querySelector<HTMLButtonElement>(`[data-position="${r}:${c}"]`)
      ?.focus();
  };
  return (
    <section class="activity-map" aria-label={props.title}>
      <h4>{props.title}</h4>
      <div
        class="activity-frame"
        ref={(element) => {
          frame = element;
          hover.host(element);
        }}
        onPointerMove={hover.handlers.onPointerMove}
        onPointerDown={hover.handlers.onPointerDown}
        onPointerLeave={hover.handlers.onPointerLeave}
        onKeyDown={hover.handlers.onKeyDown}
        onFocusIn={hover.handlers.onFocusIn}
        onFocusOut={hover.handlers.onFocusOut}
      >
        <div
          class="activity-scroll"
          onScroll={() => {
            if (!hover.fromKeyboard()) hover.show(null);
          }}
          tabindex={0}
          aria-label={`${props.title}, scroll horizontally to see more; use arrow keys to move between squares`}
        >
          <div
            ref={(element) => (root = element)}
            class="activity-grid"
            style={{ "--activity-columns": props.columns.length }}
          >
            <div class="activity-row activity-axis">
              <span></span>
              <For each={props.columns}>
                {(column) => <span>{column}</span>}
              </For>
            </div>
            <For each={props.rows}>
              {(row, ri) => (
                <div class="activity-row">
                  <span class="activity-label" title={row.label}>
                    {row.label}
                  </span>
                  <For each={row.cells}>
                    {(cell, ci) => {
                      const text = () =>
                        `${cell.label}: ${commits(cell.count)}`;
                      return (
                        <button
                          type="button"
                          class={
                            cell.count === null
                              ? "activity-cell activity-unobserved"
                              : "activity-cell"
                          }
                          data-level={
                            cell.count === null || cell.count === 0
                              ? 0
                              : cell.count < 3
                                ? 1
                                : cell.count < 5
                                  ? 2
                                  : cell.count < 9
                                    ? 3
                                    : 4
                          }
                          data-position={`${ri()}:${ci()}`}
                          style={{ "--activity-tone": cell.tone }}
                          aria-label={text()}
                          tabindex={
                            tabPosition() === `${ri()}:${ci()}` ? 0 : -1
                          }
                          onKeyDown={(event) => move(event, ri(), ci())}
                          onFocus={(event) => {
                            setFocus(`${ri()}:${ci()}`);
                            if (event.currentTarget.matches(":focus-visible"))
                              hover.show(readingFor(event.currentTarget), true);
                          }}
                        />
                      );
                    }}
                  </For>
                </div>
              )}
            </For>
          </div>
        </div>
        <ChartReadout
          content={readout()}
          width={frameWidth()}
          height={frameHeight()}
          announce={false}
        />
      </div>
    </section>
  );
}

export function ActivityHeatmap(props: {
  activity: ContributorActivity;
  theme: ThemeName;
  cutoff: number;
}) {
  const [year, setYear] = createSignal<number>();
  const [selected, setSelected] = createSignal("");
  const labels = createMemo(() => activityLabels(props.activity.contributors));
  const label = (person: Person) => labels().get(person.id) ?? person.name;
  const end = () =>
    Math.min(props.cutoff * 1000, Date.parse(props.activity.observationEndUtc));
  const start = () => Date.parse(props.activity.observationStartUtc);
  const fullyObserved = (from: number, until: number) =>
    from >= start() && until <= end() + 1000;
  const visible = createMemo(() =>
    props.activity.contributors
      .map((person) => ({
        ...person,
        days: person.days.filter(
          (day) => date(day.dayUtc) + DAY <= end() + 1000,
        ),
      }))
      .filter((person) => person.days.length > 0),
  );
  const colors = createMemo(() =>
    createContributorColorScale(
      props.activity.contributors.map((p) => p.name),
      getTheme(props.theme),
    ),
  );
  const tone = (person?: Person) =>
    person ? colors()(person.name) : getTheme(props.theme).page.accent;
  const count = (person: Person, from: number, until: number) =>
    person.days.reduce((sum, day) => {
      const t = date(day.dayUtc);
      return t >= from && t < until ? sum + day.commits : sum;
    }, 0);
  const currentYear = () =>
    Math.min(
      year() ?? new Date(end()).getUTCFullYear(),
      new Date(end()).getUTCFullYear(),
    );
  const calendar = createMemo(() => {
    const first = Date.UTC(currentYear(), 0, 1);
    const last = Date.UTC(currentYear() + 1, 0, 1);
    const base = first - new Date(first).getUTCDay() * DAY;
    const weeks = Math.ceil((last - base) / (7 * DAY));
    const people = selected()
      ? visible().filter((p) => p.id === selected())
      : visible();
    const rows = Array.from({ length: 7 }, (_, weekday) => ({
      label: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday]!,
      cells: Array.from({ length: weeks }, (_, week) => {
        const day = base + (week * 7 + weekday) * DAY;
        return {
          label: iso(day),
          count:
            day >= first && day < last && fullyObserved(day, day + DAY)
              ? people.reduce((sum, p) => sum + count(p, day, day + DAY), 0)
              : null,
          tone: tone(people.length === 1 ? people[0] : undefined),
        };
      }),
    }));
    const columns = Array.from({ length: weeks }, (_, week) => {
      const d = new Date(base + week * 7 * DAY);
      return d.getUTCDate() <= 7
        ? d.toLocaleString("en", { month: "short", timeZone: "UTC" })
        : "";
    });
    const weekly = visible().map((person) => ({
      label: label(person),
      cells: Array.from({ length: weeks }, (_, week) => {
        const from = base + week * 7 * DAY;
        const until = from + 7 * DAY;
        return {
          label: `${label(person)}, ${iso(from)} to ${iso(until - DAY)}`,
          count: fullyObserved(from, until) ? count(person, from, until) : null,
          tone: tone(person),
        };
      }),
    }));
    return { rows, columns, weekly };
  });
  const tenure = createMemo(() => {
    const people = selected()
      ? visible().filter((p) => p.id === selected())
      : visible();
    const length = Math.max(
      0,
      ...people.map((p) => {
        const first = new Date(date(p.days[0]!.dayUtc));
        const last = new Date(end());
        return (
          (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
          last.getUTCMonth() -
          first.getUTCMonth() +
          1
        );
      }),
    );
    return {
      columns: Array.from({ length }, (_, i) => (i % 3 === 0 ? String(i) : "")),
      rows: people.map((person) => ({
        label: label(person),
        cells: Array.from({ length }, (_, i) => {
          const from = month(date(person.days[0]!.dayUtc), i);
          const until = month(from, 1);
          return {
            label: `${label(person)}, ${iso(from).slice(0, 7)}, month ${i}`,
            count: fullyObserved(from, until)
              ? count(person, from, until)
              : null,
            tone: tone(person),
          };
        }),
      })),
    };
  });
  return (
    <section class="activity-view">
      <header class="activity-toolbar">
        <div>
          <strong>Contributor activity</strong>
          <div>{activityPolicyLabel(props.activity.policy)}</div>
        </div>
        <label class="field">
          Contributor{" "}
          <select
            value={selected()}
            onChange={(e) => setSelected(e.currentTarget.value)}
          >
            <option value="">All contributors</option>
            <For each={visible()}>
              {(p) => <option value={p.id}>{label(p)}</option>}
            </For>
          </select>
        </label>
        <div class="activity-years">
          <button
            type="button"
            class="button button-ghost button-icon"
            aria-label="Previous year"
            disabled={currentYear() <= new Date(start()).getUTCFullYear()}
            onClick={() => setYear(currentYear() - 1)}
          >
            ‹
          </button>
          <strong>{currentYear()}</strong>
          <button
            type="button"
            class="button button-ghost button-icon"
            aria-label="Next year"
            disabled={currentYear() >= new Date(end()).getUTCFullYear()}
            onClick={() => setYear(currentYear() + 1)}
          >
            ›
          </button>
        </div>
      </header>
      <Show
        when={visible().length && end() >= start()}
        fallback={
          <p>
            No eligible contributor activity is observed through this snapshot.
          </p>
        }
      >
        <Heatmap
          title="Daily commits"
          rows={calendar().rows}
          columns={calendar().columns}
        />
        <Heatmap
          title="Contributors, weekly"
          rows={calendar().weekly}
          columns={calendar().columns}
        />
        <Heatmap
          title="Contributor tenure, months since first observed contribution"
          rows={tenure().rows}
          columns={tenure().columns}
        />
        <p class="activity-legend">
          <span>Active: darker means more commits</span>
          <span>Inactive: no commits</span>
          <span>Hatched: not fully observed</span>
        </p>
        <p class="activity-note">
          Partial days, weeks and months are not shown as inactive. First
          observed contribution may not be the contributor's first commit.
        </p>
      </Show>
      <Show
        when={
          Number.isSafeInteger(props.activity.policy.excludedAfterAnchor) &&
          (props.activity.policy.excludedAfterAnchor ?? 0) > 0
        }
      >
        <p class="activity-note">
          {props.activity.policy.excludedAfterAnchor} reachable{" "}
          {props.activity.policy.excludedAfterAnchor === 1
            ? "commit was"
            : "commits were"}{" "}
          excluded because the committer date is after the analysis anchor. This
          can result from clock skew.
        </p>
      </Show>
    </section>
  );
}
