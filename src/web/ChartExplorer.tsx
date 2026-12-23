/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import {
  chartPlotArea,
  chartSeries,
  getTheme,
  renderChart,
  type ChartOptions,
  type ThemeName,
} from "../charts";
import { DataTable } from "./DataTable";
import {
  CHART_TABS,
  chartHasData,
  clampIndex,
  defaultSurvivalIndex,
  emptyChartMessage,
  formatCount,
  formatDate,
  formatDateTime,
  formatPercent,
  formatYears,
  indexFromFraction,
  inspectSeries,
  nearestCurveIndex,
  nearestTimelineIndex,
  parseTimestampMs,
  seriesLabel,
  sortedSurvivalCurve,
  tabFor,
  timelineOf,
  type ChartKey,
  type InspectionItem,
} from "./data";
import { exportChartPng } from "./exportPng";

interface ChartExplorerProps {
  data: Datasets;
  theme: ThemeName;
}

export function ChartExplorer(props: ChartExplorerProps) {
  const [activeKey, setActiveKey] = createSignal<ChartKey>("authors");
  const [normalized, setNormalized] = createSignal(false);
  const [hidden, setHidden] = createSignal<string[]>([]);
  const [exporting, setExporting] = createSignal(false);
  const [exportStatus, setExportStatus] = createSignal("");
  const [chartWidth, setChartWidth] = createSignal(880);
  let chartHost: HTMLDivElement | undefined;
  const tabButtons: Array<HTMLButtonElement | undefined> = [];

  const config = createMemo(() => tabFor(activeKey()));
  const isSurvival = createMemo(() => activeKey() === "survival");
  const timeline = createMemo(() => timelineOf(props.data));
  const timelineTimes = createMemo(() =>
    timeline().map((timestamp) => parseTimestampMs(timestamp)),
  );
  const curve = createMemo(() => sortedSurvivalCurve(props.data));
  const hasData = createMemo(() => chartHasData(props.data, activeKey()));
  const seriesRows = createMemo(() =>
    chartSeries(props.data, activeKey(), getTheme(props.theme)),
  );
  const hiddenActive = createMemo(() => {
    const labels = new Set(seriesRows().map((row) => row.label));
    return hidden().filter((label) => labels.has(label));
  });
  const hiddenSet = createMemo(() => new Set(hiddenActive()));
  const visibleSeries = createMemo(() =>
    seriesRows().filter((row) => !hiddenSet().has(row.label)),
  );
  const allHidden = createMemo(
    () =>
      !isSurvival() && seriesRows().length > 0 && visibleSeries().length === 0,
  );
  const canExport = createMemo(() => hasData() && !allHidden());
  const canInspect = createMemo(() => hasData() && !allHidden());

  const topEightLabels = createMemo(() =>
    seriesRows()
      .slice(0, 8)
      .map((row) => row.label),
  );
  const isTopEightOnly = createMemo(() => {
    const rows = seriesRows();
    if (rows.length <= 8) return false;
    const top = new Set(topEightLabels());
    const hiddenNow = hiddenSet();
    if (hiddenNow.size !== rows.length - top.size) return false;
    return rows.every((row) => top.has(row.label) !== hiddenNow.has(row.label));
  });

  const [commitCursor, setCommitCursor] = createSignal<number | "latest">(
    "latest",
  );
  const selectedCommitIndex = createMemo(() => {
    const length = timeline().length;
    if (length === 0) return 0;
    const cursor = commitCursor();
    return cursor === "latest" ? length - 1 : clampIndex(cursor, length);
  });
  const [hoverCommitIndex, setHoverCommitIndex] = createSignal<number | null>(
    null,
  );
  const activeCommitIndex = createMemo(() => {
    const length = timeline().length;
    if (length === 0) return 0;
    const hovered = hoverCommitIndex();
    return hovered === null
      ? selectedCommitIndex()
      : clampIndex(hovered, length);
  });

  const [survivalCursor, setSurvivalCursor] = createSignal<number | null>(null);
  const selectedSurvivalIndex = createMemo(() => {
    const points = curve();
    if (points.length === 0) return 0;
    const cursor = survivalCursor();
    return cursor === null
      ? defaultSurvivalIndex(points)
      : clampIndex(cursor, points.length);
  });
  const [hoverSurvivalIndex, setHoverSurvivalIndex] = createSignal<
    number | null
  >(null);
  const activeSurvivalIndex = createMemo(() => {
    const points = curve();
    if (points.length === 0) return 0;
    const hovered = hoverSurvivalIndex();
    return hovered === null
      ? selectedSurvivalIndex()
      : clampIndex(hovered, points.length);
  });
  const selectedSurvivalPoint = createMemo(
    () => curve()[selectedSurvivalIndex()] ?? null,
  );
  const activeSurvivalPoint = createMemo(
    () => curve()[activeSurvivalIndex()] ?? null,
  );
  const hovering = createMemo(() =>
    isSurvival() ? hoverSurvivalIndex() !== null : hoverCommitIndex() !== null,
  );

  const inspection = createMemo(() =>
    inspectSeries(seriesRows(), activeCommitIndex(), hiddenSet()),
  );

  const chartHeight = createMemo(() => {
    const width = chartWidth();
    if (width < 460) return 420;
    if (width < 720) return 480;
    return 600;
  });

  const chartOptions = createMemo((): ChartOptions => ({
    width: chartWidth(),
    height: chartHeight(),
    normalized: !isSurvival() && normalized(),
    hidden: isSurvival() ? [] : hiddenActive(),
    theme: props.theme,
  }));

  const marker = createMemo(() => {
    if (!hasData() || allHidden()) return null;
    const width = chartWidth();
    const height = chartHeight();
    const geometry = chartPlotArea(props.data, activeKey(), chartOptions());
    const plotWidth = geometry.plotRight - geometry.plotLeft;
    if (plotWidth <= 0) return null;
    let fraction: number;
    if (isSurvival()) {
      const points = curve();
      const point = points[activeSurvivalIndex()];
      if (point === undefined) return null;
      const last = points[points.length - 1];
      const xMax = Math.max(1, Math.ceil(last?.years ?? 0));
      fraction = point.years / xMax;
    } else {
      const stamps = timeline();
      if (stamps.length === 0) return null;
      const index = activeCommitIndex();
      const times = timelineTimes();
      const start = times[0];
      const end = times[stamps.length - 1];
      if (
        start !== null &&
        start !== undefined &&
        end !== null &&
        end !== undefined &&
        end > start &&
        times.every((time) => time !== null)
      ) {
        const time = times[index];
        fraction =
          time === null || time === undefined
            ? 0
            : (time - start) / (end - start);
      } else if (stamps.length === 1) {
        fraction = 0.5;
      } else {
        fraction = index / (stamps.length - 1);
      }
    }
    const clamped = Math.min(1, Math.max(0, fraction));
    const x = geometry.plotLeft + clamped * plotWidth;
    return {
      left: (x / width) * 100,
      top: (geometry.plotTop / height) * 100,
      bottom: ((height - geometry.plotBottom) / height) * 100,
    };
  });

  const svgMarkup = createMemo(() => {
    if (!hasData() || allHidden()) return "";
    return renderChart(props.data, activeKey(), chartOptions());
  });

  const instructions = createMemo(() =>
    isSurvival()
      ? "Hover or tap the chart to preview a horizon, click to select it, or move the timeline below. With the chart focused, use the arrow keys."
      : "Hover or tap the chart to preview a snapshot, click to select it, or move the timeline below. With the chart focused, use the arrow keys.",
  );

  const timelineReadout = createMemo(() => {
    if (!hasData()) return "No snapshots available";
    if (isSurvival()) {
      const point = selectedSurvivalPoint();
      if (point === null) return "No survival horizon";
      return `After ${formatYears(point.years)} · ${formatPercent(point.percent)} remain`;
    }
    const length = timeline().length;
    if (length === 0) return "No snapshots available";
    const index = selectedCommitIndex();
    return `Snapshot ${formatCount(index + 1)} of ${formatCount(length)} · ${formatDateTime(timeline()[index])}`;
  });

  const timelineMax = createMemo(() => {
    if (!hasData()) return 0;
    const length = isSurvival() ? curve().length : timeline().length;
    return Math.max(0, length - 1);
  });

  const timelineValue = createMemo(() =>
    isSurvival() ? selectedSurvivalIndex() : selectedCommitIndex(),
  );

  const timelineValueText = createMemo(() => {
    if (isSurvival()) {
      const point = curve()[selectedSurvivalIndex()];
      if (point === undefined) return "No survival horizon";
      return `${formatYears(point.years)} after commit, ${formatPercent(point.percent)} of lines remain`;
    }
    const length = timeline().length;
    if (length === 0) return "No snapshots";
    const index = selectedCommitIndex();
    return `Snapshot ${formatCount(index + 1)} of ${formatCount(length)}, ${formatDateTime(timeline()[index])}`;
  });

  const selectionAnnouncement = createMemo(() => {
    if (!hasData()) return "";
    if (isSurvival()) {
      const point = selectedSurvivalPoint();
      if (point === null) return "";
      return `Selected ${formatYears(point.years)} after commit. ${formatPercent(point.percent)} of lines remain.`;
    }
    const length = timeline().length;
    if (length === 0) return "";
    const index = selectedCommitIndex();
    return `Selected snapshot ${formatCount(index + 1)} of ${formatCount(length)}, ${formatDateTime(timeline()[index])}.`;
  });

  onSettled(() => {
    if (chartHost === undefined) return;
    const element = chartHost;
    const measure = () => {
      const width = element.clientWidth;
      if (width > 0) {
        setChartWidth(Math.max(280, Math.min(1200, Math.round(width))));
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });

  function selectTab(key: ChartKey) {
    if (key === activeKey()) return;
    setActiveKey(key);
    setHidden([]);
    setNormalized(false);
    setHoverCommitIndex(null);
    setHoverSurvivalIndex(null);
    setExportStatus("");
  }

  function handleTabKeyDown(event: KeyboardEvent, currentIndex: number) {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    let next: number;
    if (event.key === "ArrowRight") {
      next = (currentIndex + 1) % CHART_TABS.length;
    } else if (event.key === "ArrowLeft") {
      next = (currentIndex - 1 + CHART_TABS.length) % CHART_TABS.length;
    } else if (event.key === "Home") {
      next = 0;
    } else {
      next = CHART_TABS.length - 1;
    }
    const nextTab = CHART_TABS[next];
    if (nextTab === undefined) return;
    selectTab(nextTab.key);
    tabButtons[next]?.focus();
  }

  function toggleSeries(label: string) {
    setHidden((current) =>
      current.includes(label)
        ? current.filter((entry) => entry !== label)
        : [...current, label],
    );
  }

  function showAllSeries() {
    setHidden([]);
  }

  function showTopEight() {
    const top = new Set(topEightLabels());
    setHidden(
      seriesRows()
        .filter((row) => !top.has(row.label))
        .map((row) => row.label),
    );
  }

  function svgRect(): DOMRect | null {
    if (chartHost === undefined) return null;
    const svg = chartHost.querySelector("svg");
    return svg instanceof SVGSVGElement ? svg.getBoundingClientRect() : null;
  }

  function plotFraction(clientX: number, rect: DOMRect): number {
    const renderWidth = chartWidth();
    const scale = rect.width > 0 ? renderWidth / rect.width : 1;
    const localX = (clientX - rect.left) * scale;
    const padding = renderWidth < 480 ? 14 : 22;
    const left = renderWidth < 480 ? 44 : 56;
    const right = renderWidth - padding;
    const width = Math.max(1, right - left);
    const clamped = Math.min(right, Math.max(left, localX));
    return (clamped - left) / width;
  }

  function seriesIndexAt(clientX: number, rect: DOMRect): number {
    const length = timeline().length;
    if (length <= 1) return 0;
    const fraction = plotFraction(clientX, rect);
    const times = timelineTimes();
    const start = times[0];
    const end = times[length - 1];
    if (
      start !== null &&
      start !== undefined &&
      end !== null &&
      end !== undefined &&
      end > start &&
      times.every((time) => time !== null)
    ) {
      return nearestTimelineIndex(times, start + fraction * (end - start));
    }
    return indexFromFraction(fraction, length);
  }

  function survivalIndexAt(clientX: number, rect: DOMRect): number {
    const points = curve();
    if (points.length === 0) return 0;
    const last = points[points.length - 1]!;
    const xMax = Math.max(1, Math.ceil(last.years));
    const years = plotFraction(clientX, rect) * xMax;
    return nearestCurveIndex(points, years);
  }

  function handlePointerMove(clientX: number, rect: DOMRect) {
    if (!canInspect()) return;
    if (isSurvival()) setHoverSurvivalIndex(survivalIndexAt(clientX, rect));
    else setHoverCommitIndex(seriesIndexAt(clientX, rect));
  }

  function handleChartClick(clientX: number, rect: DOMRect) {
    if (!canInspect()) return;
    if (isSurvival()) {
      setHoverSurvivalIndex(null);
      setSurvivalCursor(survivalIndexAt(clientX, rect));
    } else {
      setHoverCommitIndex(null);
      setCommitCursor(seriesIndexAt(clientX, rect));
    }
  }

  function handleChartKeyDown(event: KeyboardEvent) {
    if (!canInspect()) return;
    let next: number;
    if (isSurvival()) {
      const points = curve();
      if (points.length === 0) return;
      const current = selectedSurvivalIndex();
      if (event.key === "ArrowLeft" || event.key === "ArrowDown")
        next = current - 1;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp")
        next = current + 1;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = points.length - 1;
      else return;
      event.preventDefault();
      setHoverSurvivalIndex(null);
      setSurvivalCursor(clampIndex(next, points.length));
      return;
    }
    const length = timeline().length;
    if (length === 0) return;
    const current = selectedCommitIndex();
    if (event.key === "ArrowLeft" || event.key === "ArrowDown")
      next = current - 1;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp")
      next = current + 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = length - 1;
    else return;
    event.preventDefault();
    setHoverCommitIndex(null);
    setCommitCursor(clampIndex(next, length));
  }

  function handleTimelineInput(value: number) {
    setHoverCommitIndex(null);
    setHoverSurvivalIndex(null);
    if (isSurvival()) setSurvivalCursor(value);
    else setCommitCursor(value);
  }

  function selectSurvivalIndex(index: number) {
    setHoverSurvivalIndex(null);
    setSurvivalCursor(index);
  }

  async function handleExport() {
    if (!canExport() || exporting()) return;
    const key = activeKey();
    const normalizedNow = normalized();
    const hiddenNow = hiddenActive();
    const data = props.data;
    setExporting(true);
    setExportStatus("Rendering PNG…");
    try {
      const filename = await exportChartPng({
        data,
        key,
        normalized: normalizedNow,
        hidden: hiddenNow,
        theme: props.theme,
      });
      setExportStatus(`Saved ${filename}`);
    } catch (error) {
      const message =
        error instanceof Error && error.message !== ""
          ? error.message
          : "Try again.";
      setExportStatus(`PNG export failed: ${message}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <section id="explorer" class="explorer" aria-labelledby="chart-title">
        <div class="tabs" role="tablist" aria-label="Chart category">
          <For each={CHART_TABS}>
            {(tab, index) => (
              <button
                type="button"
                class="tab"
                role="tab"
                id={`tab-${tab.key}`}
                aria-selected={activeKey() === tab.key ? "true" : "false"}
                aria-controls="chart-panel"
                tabindex={activeKey() === tab.key ? 0 : -1}
                ref={(element) => {
                  tabButtons[index()] = element;
                }}
                onClick={() => selectTab(tab.key)}
                onKeyDown={(event) => handleTabKeyDown(event, index())}
              >
                {tab.label}
              </button>
            )}
          </For>
        </div>

        <div
          id="chart-panel"
          class="chart-panel"
          role="tabpanel"
          aria-labelledby={`tab-${activeKey()}`}
        >
          <div class="chart-head">
            <div class="chart-heading">
              <h2 id="chart-title">{config().question}</h2>
              <p class="chart-detail">{config().detail}</p>
              <Show when={hasData()}>
                <p class="chart-instructions" id="chart-instructions">
                  {instructions()}
                </p>
              </Show>
            </div>
            <div class="chart-controls">
              <Show when={config().normalized}>
                <label class="toggle">
                  <input
                    type="checkbox"
                    checked={normalized()}
                    disabled={!hasData()}
                    onChange={(event) =>
                      setNormalized(event.currentTarget.checked)
                    }
                  />
                  <span class="toggle-box" aria-hidden="true" />
                  <span>Normalize to 100%</span>
                </label>
              </Show>
              <button
                type="button"
                class="button button-primary"
                disabled={!canExport() || exporting()}
                onClick={() => void handleExport()}
              >
                {exporting() ? "Exporting PNG…" : "Export PNG"}
              </button>
              <p class="export-status" role="status" aria-live="polite">
                {exportStatus()}
              </p>
            </div>
          </div>

          <Show when={!isSurvival() && hasData() && seriesRows().length > 0}>
            <div class="legend">
              <div class="legend-head">
                <p class="legend-title">
                  Series <span class="legend-count">{seriesRows().length}</span>
                </p>
                <div class="legend-actions">
                  <button
                    type="button"
                    class="text-button"
                    disabled={hiddenActive().length === 0}
                    onClick={showAllSeries}
                  >
                    Show all
                  </button>
                  <Show when={seriesRows().length > 8}>
                    <button
                      type="button"
                      class="text-button"
                      disabled={isTopEightOnly()}
                      onClick={showTopEight}
                    >
                      Top 8 only
                    </button>
                  </Show>
                </div>
              </div>
              <div
                class="legend-list"
                role="group"
                aria-label="Toggle chart series"
              >
                <For each={seriesRows()}>
                  {(row) => {
                    const visible = () => !hiddenSet().has(row.label);
                    const label = () => seriesLabel(activeKey(), row.label);
                    return (
                      <button
                        type="button"
                        class="legend-item"
                        aria-pressed={visible() ? "true" : "false"}
                        title={`${visible() ? "Hide" : "Show"} ${label()}`}
                        onClick={() => toggleSeries(row.label)}
                      >
                        <span
                          class="swatch"
                          style={{
                            "background-color": visible()
                              ? row.color
                              : "transparent",
                            "border-color": row.color,
                          }}
                          aria-hidden="true"
                        />
                        <span class="legend-label">{label()}</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>

          <div class="chart-stage">
            <div
              class={["chart-host", { "chart-host-interactive": canInspect() }]}
              ref={(element) => {
                chartHost = element;
              }}
              tabindex={canInspect() ? 0 : undefined}
              role="group"
              aria-roledescription={
                canInspect() ? "interactive chart" : undefined
              }
              aria-label={
                hasData()
                  ? `${config().label} chart. ${config().question}`
                  : undefined
              }
              aria-describedby={hasData() ? "chart-instructions" : undefined}
              onPointerMove={(event) => {
                const rect = svgRect();
                if (rect !== null) handlePointerMove(event.clientX, rect);
              }}
              onPointerLeave={() => {
                setHoverCommitIndex(null);
                setHoverSurvivalIndex(null);
              }}
              onClick={(event) => {
                const rect = svgRect();
                if (rect !== null) handleChartClick(event.clientX, rect);
              }}
              onKeyDown={handleChartKeyDown}
            >
              <Show
                when={svgMarkup()}
                fallback={
                  <div class="chart-empty">
                    <p class="chart-empty-title">
                      {allHidden() ? "All series are hidden" : "No chart data"}
                    </p>
                    <p class="chart-empty-body">
                      {allHidden()
                        ? "Turn on at least one series in the legend to draw the chart."
                        : emptyChartMessage(activeKey())}
                    </p>
                  </div>
                }
              >
                {(markup) => (
                  <div class="chart-frame">
                    <div class="chart-svg" innerHTML={markup()} />
                    <Show when={marker()}>
                      {(position) => (
                        <span
                          class="chart-marker"
                          style={{
                            left: `${position().left}%`,
                            top: `${position().top}%`,
                            bottom: `${position().bottom}%`,
                          }}
                          aria-hidden="true"
                        />
                      )}
                    </Show>
                  </div>
                )}
              </Show>
            </div>
          </div>

          <div class="timeline" role="group" aria-labelledby="timeline-title">
            <div class="timeline-head">
              <div class="timeline-heading">
                <h3 class="timeline-title" id="timeline-title">
                  Data timeline
                </h3>
                <label
                  class="timeline-label"
                  for={hasData() ? "timeline-range" : undefined}
                >
                  {isSurvival()
                    ? "Inspect a survival horizon"
                    : "Inspect a commit snapshot"}
                </label>
              </div>
              <span class="timeline-readout" aria-hidden="true">
                {timelineReadout()}
              </span>
            </div>
            <Show
              when={hasData()}
              fallback={
                <p class="timeline-note">
                  {isSurvival()
                    ? "This report has no survival points to inspect."
                    : "This report has no snapshots to inspect."}
                </p>
              }
            >
              <input
                class="range"
                id="timeline-range"
                type="range"
                min="0"
                max={timelineMax()}
                step="1"
                value={timelineValue()}
                disabled={timelineMax() < 1}
                aria-valuetext={timelineValueText()}
                onInput={(event) =>
                  handleTimelineInput(Number(event.currentTarget.value))
                }
              />
              <div class="timeline-ends" aria-hidden="true">
                <span>
                  {isSurvival()
                    ? `Earliest: ${formatYears(curve()[0]?.years ?? 0)}`
                    : `First: ${formatDate(timeline()[0])}`}
                </span>
                <span>
                  {isSurvival()
                    ? `Longest: ${formatYears(curve()[curve().length - 1]?.years ?? 0)}`
                    : `Latest: ${formatDate(timeline()[timeline().length - 1])}`}
                </span>
              </div>
            </Show>
            <p class="sr-only" role="status" aria-live="polite">
              {selectionAnnouncement()}
            </p>
          </div>

          <Show when={hasData()}>
            <div class="inspector">
              <Show
                when={isSurvival()}
                fallback={
                  <>
                    <div class="inspector-head">
                      <p class="inspector-kicker">
                        Inspecting snapshot{" "}
                        <span class="inspector-mode">
                          {hovering() ? "Hovering" : "Selected"}
                        </span>
                      </p>
                      <p class="inspector-title">
                        {formatDateTime(timeline()[activeCommitIndex()])}
                      </p>
                      <p class="inspector-sub">
                        Snapshot {formatCount(activeCommitIndex() + 1)} of{" "}
                        {formatCount(timeline().length)} ·{" "}
                        {formatCount(inspection().total)}{" "}
                        {inspection().total === 1 ? "line" : "lines"} in visible
                        series
                      </p>
                    </div>
                    <div class="inspector-body">
                      <Show
                        when={inspection().items.length > 0}
                        fallback={
                          <p class="inspector-empty">
                            All series are hidden. Turn on at least one series
                            in the legend to inspect values.
                          </p>
                        }
                      >
                        <ul class="inspect-list">
                          <For each={inspection().items}>
                            {(item: InspectionItem) => {
                              const label = () =>
                                seriesLabel(activeKey(), item.label);
                              return (
                                <li class="inspect-item">
                                  <span
                                    class="swatch"
                                    style={{
                                      "background-color":
                                        item.color ??
                                        getTheme(props.theme).chart.other,
                                      "border-color":
                                        item.color ??
                                        getTheme(props.theme).chart.other,
                                    }}
                                    aria-hidden="true"
                                  />
                                  <span class="inspect-label" title={label()}>
                                    {label()}
                                  </span>
                                  <span class="inspect-values">
                                    <Show
                                      when={normalized()}
                                      fallback={
                                        <>
                                          <span class="inspect-primary">
                                            {formatCount(item.value)}
                                          </span>
                                          <span class="inspect-secondary">
                                            {formatPercent(item.share)} share
                                          </span>
                                        </>
                                      }
                                    >
                                      <span class="inspect-primary">
                                        {formatPercent(item.share)}
                                      </span>
                                      <span class="inspect-secondary">
                                        {formatCount(item.value)} lines
                                      </span>
                                    </Show>
                                  </span>
                                </li>
                              );
                            }}
                          </For>
                        </ul>
                      </Show>
                    </div>
                  </>
                }
              >
                <Show
                  when={activeSurvivalPoint()}
                  fallback={
                    <p class="inspector-empty">
                      No survival point is available to inspect.
                    </p>
                  }
                >
                  {(point) => (
                    <>
                      <div class="inspector-head">
                        <p class="inspector-kicker">
                          Survival horizon{" "}
                          <span class="inspector-mode">
                            {hovering() ? "Hovering" : "Selected"}
                          </span>
                        </p>
                        <p class="inspector-title">
                          After {formatYears(point().years)}
                        </p>
                        <p class="inspector-sub">
                          Point {formatCount(activeSurvivalIndex() + 1)} of{" "}
                          {formatCount(curve().length)} on the survival curve
                        </p>
                      </div>
                      <div class="inspector-body">
                        <p class="survival-reading">
                          <span class="survival-percent">
                            {formatPercent(point().percent)}
                          </span>
                          <span class="survival-caption">
                            of lines from these commits are still present
                          </span>
                        </p>
                      </div>
                    </>
                  )}
                </Show>
              </Show>
            </div>
          </Show>
        </div>
      </section>

      <Show when={[props.data, activeKey()] as const} keyed>
        {(entry) => (
          <DataTable
            data={entry[0]}
            chartKey={entry[1]}
            theme={props.theme}
            commitIndex={selectedCommitIndex()}
            survivalIndex={selectedSurvivalIndex()}
            onSelectSurvival={selectSurvivalIndex}
          />
        )}
      </Show>
    </>
  );
}
