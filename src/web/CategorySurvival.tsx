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
  firstCrossing,
  sampleAt,
  stepPoints,
} from "./category-survival";
import {
  ChartCursor,
  ChartDot,
  ChartReadout,
  useChartHover,
  type ReadoutContent,
} from "./chart-hover";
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
  const clampAge = (years: number) => {
    const bounds = range()!;
    return Math.min(bounds[1], Math.max(bounds[0], years));
  };
  const hover = useChartHover<number>({
    pick: (pointer) => {
      const bounds = range();
      if (!bounds) return null;
      const fraction = (pointer - 50) / Math.max(1, plotRight() - 50);
      return clampAge(
        bounds[0] +
          Math.max(0, Math.min(1, fraction)) * (bounds[1] - bounds[0]),
      );
    },
    step: (current, key) => {
      const bounds = range();
      if (!bounds) return undefined;
      const now = current ?? bounds[0];
      const moves: Record<string, number> = {
        ArrowRight: now + 1 / 12,
        ArrowUp: now + 1 / 12,
        ArrowLeft: now - 1 / 12,
        ArrowDown: now - 1 / 12,
        PageUp: now + 1,
        PageDown: now - 1,
        Home: bounds[0],
        End: bounds[1],
      };
      return key in moves ? clampAge(moves[key]!) : undefined;
    },
    start: () => range()?.[0] ?? null,
  });
  const readings = createMemo(() => {
    const years = hover.active();
    if (years === null || !range()) return [];
    return selected().flatMap((item) => {
      const sample = sampleAt(item.points, years);
      return sample === null ? [] : [{ item, sample }];
    });
  });
  const readout = createMemo((): ReadoutContent | null => {
    const years = hover.active();
    if (years === null || readings().length === 0) return null;
    return {
      title: `After ${formatDuration(years)}`,
      rows: readings().map(({ item, sample }) => ({
        label: item.label,
        value: `${sample.percent.toFixed(1)}% · ${formatDuration(sample.years)}`,
        color: color(item.label),
      })),
      x: x(years),
      y: Math.min(...readings().map(({ sample }) => y(sample.percent))),
    };
  });
  const choose = (index: number, value: string) => {
    const current: [string, string] = [
      selected()[0]?.label ?? "",
      selected()[1]?.label ?? "",
    ];
    if (current[1 - index] === value) current[1 - index] = current[index]!;
    current[index] = value;
    setChoices(current);
    hover.show(null);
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
              hover.show(null);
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
            <div
              class="chart-host"
              ref={hover.host}
              tabindex="0"
              aria-label="Share still present by age. Left and right arrow keys move by a month."
              onPointerMove={hover.handlers.onPointerMove}
              onPointerDown={hover.handlers.onPointerDown}
              onPointerLeave={hover.handlers.onPointerLeave}
              onKeyDown={hover.handlers.onKeyDown}
              onFocusIn={hover.handlers.onFocusIn}
              onFocusOut={hover.handlers.onFocusOut}
            >
              <svg
                class="category-survival-chart chart-plot"
                viewBox={`0 0 ${width()} 300`}
                aria-hidden="true"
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
              <Show when={readout()}>
                {(content) => (
                  <ChartCursor x={content().x} top={25} bottom={265} />
                )}
              </Show>
              <For each={readings()}>
                {({ item, sample }) => (
                  <ChartDot
                    x={hover.active() === null ? 0 : x(hover.active()!)}
                    y={y(sample.percent)}
                    color={color(item.label)}
                  />
                )}
              </For>
              <ChartReadout
                content={readout()}
                width={width()}
                height={300}
                announce={hover.fromKeyboard()}
              />
            </div>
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
