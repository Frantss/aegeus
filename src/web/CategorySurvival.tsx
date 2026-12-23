/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal } from "solid-js";
import type {
  CategoryKind,
  CategoryOrigins,
} from "../analysis/dashboard-contracts";
import {
  createContributorColorScale,
  formatDuration,
  getTheme,
  type SurvivalPoint,
  type ThemeName,
} from "../charts";
import {
  categoryCurves,
  chartMaximum,
  commonAge,
  curveAt,
  firstCrossing,
  sampleAt,
  stepPoints,
} from "./category-survival";
import { useElementWidth } from "./components";
import "./category-survival.css";

const titles: Record<CategoryKind, string> = {
  extension: "Extension",
  directory: "Directory",
  author: "Author",
  language: "Language",
};

export function CategorySurvival(props: {
  origins: readonly CategoryOrigins[];
  theme: ThemeName;
}) {
  const [width, measure] = useElementWidth(900);
  const plotRight = () => Math.max(100, width() - 30);
  const [kind, setKind] = createSignal<CategoryKind | null>(null);
  const [choices, setChoices] = createSignal<[string, string] | null>(null);
  const [cursor, setCursor] = createSignal<number | null>(null);
  const group = createMemo(
    () =>
      props.origins.find((item) => item.kind === kind()) ?? props.origins[0],
  );
  const curves = createMemo(() => (group() ? categoryCurves(group()!) : []));
  const viable = createMemo(() =>
    curves().filter(
      (curve) => curve.denominator > 0 && curve.points.length >= 2,
    ),
  );
  const selected = createMemo(() => {
    const options = viable();
    const selection = choices();
    return [
      options.find((item) => item.label === selection?.[0]) ?? options[0],
      options.find((item) => item.label === selection?.[1]) ?? options[1],
    ].filter(
      (item, index, all) => item !== undefined && all.indexOf(item) === index,
    );
  });
  const range = createMemo(() => commonAge(selected()));
  const theme = () => getTheme(props.theme);
  const authorColor = createMemo(() =>
    createContributorColorScale(
      curves().map((item) => item.label),
      theme(),
    ),
  );
  const color = (label: string) => {
    if (group()?.kind === "author") return authorColor()(label);
    if (label === "Other") return theme().chart.other;
    const index = curves().findIndex((item) => item.label === label);
    return theme().chart.categorical[
      Math.max(0, index) % theme().chart.categorical.length
    ]!;
  };
  const age = () => {
    const bounds = range();
    return bounds
      ? Math.min(bounds[1], Math.max(bounds[0], cursor() ?? bounds[1]))
      : 0;
  };
  const x = (years: number) => {
    const bounds = range()!;
    return (
      50 + ((years - bounds[0]) / (bounds[1] - bounds[0])) * (plotRight() - 50)
    );
  };
  const maximum = () => chartMaximum(selected());
  const y = (percent: number) => 265 - (percent / maximum()) * 240;
  const path = (points: readonly SurvivalPoint[]) => {
    const [start, end] = range()!;
    const clipped = stepPoints(points, start, end);
    return clipped
      .map((point) => `${x(point.years)},${y(point.percent)}`)
      .join(" ");
  };
  const setAgeFromPointer = (
    event: PointerEvent & { currentTarget: SVGSVGElement },
  ) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const bounds = range();
    if (!bounds || rect.width === 0) return;
    const fraction =
      (((event.clientX - rect.left) / rect.width) * width() - 50) /
      (plotRight() - 50);
    setCursor(
      bounds[0] + Math.max(0, Math.min(1, fraction)) * (bounds[1] - bounds[0]),
    );
  };
  const choose = (index: number, value: string) => {
    const current: [string, string] = [
      selected()[0]?.label ?? "",
      selected()[1]?.label ?? "",
    ];
    if (current[1 - index] === value) current[1 - index] = current[index]!;
    current[index] = value;
    setChoices(current);
    setCursor(null);
  };

  return (
    <section
      class="category-survival"
      aria-label="Code longevity by category"
      ref={measure}
    >
      <div class="category-survival-controls">
        <label class="field">
          Category{" "}
          <select
            value={group()?.kind ?? ""}
            onChange={(event) => {
              setKind(event.currentTarget.value as CategoryKind);
              setChoices(null);
              setCursor(null);
            }}
          >
            <For each={props.origins}>
              {(item) => <option value={item.kind}>{titles[item.kind]}</option>}
            </For>
          </select>
        </label>
        <For each={[0, 1]}>
          {(index) => (
            <label class="field">
              {index === 0 ? "First" : "Compare with"}{" "}
              <select
                value={selected()[index]?.label ?? ""}
                onChange={(event) => choose(index, event.currentTarget.value)}
                disabled={viable().length === 0}
              >
                <Show when={index === 1 && viable().length < 2}>
                  <option value="">No second category</option>
                </Show>
                <For each={viable()}>
                  {(item) => <option value={item.label}>{item.label}</option>}
                </For>
              </select>
            </label>
          )}
        </For>
      </div>
      <p class="category-survival-note">
        Count-based sampled attribution estimate, not the survival probability
        of an individual line. This category estimate differs from the legacy
        overall survival chart. Origins enter at their first observation;
        remaining counts are removed when histories end, not counted as losses.
        Category moves can reduce or increase an estimate. Language groups
        JavaScript and TypeScript extensions; other extensions retain their
        labels. Author labels are not merged as aliases here.
      </p>
      <Show
        when={range()}
        fallback={
          <p class="card-empty">
            Not enough overlapping observations to compare these categories.
          </p>
        }
      >
        {(bounds) => (
          <>
            <div class="category-survival-readout" aria-live="polite">
              <strong>After {formatDuration(age())}</strong>
              <For each={selected()}>
                {(item) => (
                  <span>
                    <i
                      style={{ background: color(item.label) }}
                      aria-hidden="true"
                    />
                    {item.label}: {curveAt(item.points, age())?.toFixed(1)}% at{" "}
                    {formatDuration(sampleAt(item.points, age())!.years)}
                  </span>
                )}
              </For>
            </div>
            <svg
              class="category-survival-chart chart-plot"
              viewBox={`0 0 ${width()} 300`}
              role="slider"
              tabindex="0"
              aria-label="Elapsed age, use arrow keys to move by one month"
              aria-valuemin={bounds()[0]}
              aria-valuemax={bounds()[1]}
              aria-valuenow={age()}
              aria-valuetext={formatDuration(age())}
              onPointerMove={setAgeFromPointer}
              onPointerDown={setAgeFromPointer}
              onKeyDown={(event) => {
                let next = age();
                if (event.key === "ArrowRight" || event.key === "ArrowUp")
                  next += 1 / 12;
                else if (event.key === "ArrowLeft" || event.key === "ArrowDown")
                  next -= 1 / 12;
                else if (event.key === "Home") next = bounds()[0];
                else if (event.key === "End") next = bounds()[1];
                else return;
                event.preventDefault();
                setCursor(Math.max(bounds()[0], Math.min(bounds()[1], next)));
              }}
            >
              <For each={[0, 0.25, 0.5, 0.75, 1]}>
                {(tick) => (
                  <g>
                    <line
                      x1="50"
                      x2={plotRight()}
                      y1={y(tick * maximum())}
                      y2={y(tick * maximum())}
                      stroke={theme().chart.grid}
                    />
                    <text
                      x="42"
                      y={y(tick * maximum()) + 4}
                      text-anchor="end"
                      fill={theme().chart.bodyInk}
                    >
                      {Math.round(tick * maximum())}%
                    </text>
                  </g>
                )}
              </For>
              <For each={selected()}>
                {(item) => (
                  <polyline
                    points={path(item.points)}
                    fill="none"
                    stroke={color(item.label)}
                    stroke-width="2"
                    stroke-linejoin="round"
                  />
                )}
              </For>
              <line
                x1={x(age())}
                x2={x(age())}
                y1="25"
                y2="265"
                stroke={theme().chart.bodyInk}
                stroke-dasharray="3 4"
              />
              <For each={selected()}>
                {(item) => (
                  <circle
                    cx={x(age())}
                    cy={y(curveAt(item.points, age())!)}
                    r="4"
                    fill={color(item.label)}
                  />
                )}
              </For>
              <text x="50" y="290" fill={theme().chart.bodyInk}>
                {formatDuration(bounds()[0])}
              </text>
              <text
                x={plotRight()}
                y="290"
                text-anchor="end"
                fill={theme().chart.bodyInk}
              >
                {formatDuration(bounds()[1])}
              </text>
            </svg>
            <div class="category-survival-details">
              <For each={selected()}>
                {(item) => (
                  <p>
                    <strong>{item.label}</strong>:{" "}
                    {item.denominator.toLocaleString()} lines at first
                    observation across {item.origins.toLocaleString()} origins.
                    First observed 50% crossing:{" "}
                    {firstCrossing(item.points) === null
                      ? "not observed"
                      : formatDuration(firstCrossing(item.points)!)}
                    .
                  </p>
                )}
              </For>
            </div>
            <p class="category-survival-note">
              Only the common observed age range is shown. Values hold at the
              last sample between observations. The estimate stops if no counts
              remain, even if counts later return.
            </p>
          </>
        )}
      </Show>
    </section>
  );
}
