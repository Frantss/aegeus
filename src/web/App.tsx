/** @jsxImportSource @solidjs/web */
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import type { Datasets } from "../analysis/datasets";
import type { ThemeName } from "../charts";
import { ChartExplorer } from "./ChartExplorer";
import {
  buildStats,
  formatCount,
  formatDate,
  isDatasets,
  parseBootPayload,
  timelineOf,
  type BootPayload,
} from "./data";

type StatusKind = "idle" | "loading" | "ready" | "warn" | "error";

export function App() {
  const boot = parseBootPayload(
    document.getElementById("aegeus-data")?.textContent ?? null,
  );
  if (!boot.ok) return <UnavailableScreen message={boot.message} />;
  return <LiveApp initial={boot.payload} />;
}

interface TopBarProps {
  live: boolean;
  statusKind: StatusKind;
  statusText: string;
  canDownload: boolean;
}

function TopBar(props: TopBarProps) {
  return (
    <header class="topbar">
      <div class="shell topbar-inner">
        <span class="brand">Aegeus</span>
        <div class="topbar-side">
          <Show
            when={props.live}
            fallback={<span class="mode-label">Offline report</span>}
          >
            <div class="live-status">
              <span
                class="status-dot"
                data-kind={props.statusKind}
                aria-hidden="true"
              />
              <span class="status-text">{props.statusText}</span>
            </div>
            <Show when={props.canDownload}>
              <a
                class="button button-quiet"
                href="/report.html"
                download="aegeus-report.html"
              >
                Download HTML report
              </a>
            </Show>
          </Show>
        </div>
      </div>
    </header>
  );
}

function UnavailableScreen(props: { message: string }) {
  return (
    <div class="page">
      <TopBar
        live={false}
        statusKind="idle"
        statusText="Offline report"
        canDownload={false}
      />
      <main id="main-content" class="shell state-page" tabindex="-1">
        <section class="state-panel state-panel-error" role="alert">
          <p class="state-kicker">Standalone report</p>
          <h1>Report data could not be read</h1>
          <p class="state-message">{props.message}</p>
          <p class="state-note">
            Regenerate this report to include valid embedded data.
          </p>
        </section>
      </main>
    </div>
  );
}

function LiveApp(props: { initial: BootPayload }) {
  const live = createMemo(() => props.initial.data === null);
  const [data, setData] = createSignal<Datasets | null>(
    () => props.initial.data,
  );
  const [statusLine, setStatusLine] = createSignal<string>(() =>
    props.initial.data === null ? "Connecting to live analysis" : "",
  );
  const [failure, setFailure] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const statusKind = createMemo<StatusKind>(() => {
    if (!live()) return "idle";
    if (failure() !== null) return "error";
    if (notice() !== null) return "warn";
    if (data() !== null) return "ready";
    return "loading";
  });
  const statusText = createMemo(() => {
    if (!live()) return "Offline report";
    const problem = failure();
    if (problem !== null) return problem;
    const connection = notice();
    if (connection !== null) return connection;
    const line = statusLine();
    return line === "" ? "Live dashboard" : line;
  });
  const canDownload = createMemo(() => live() && data() !== null);
  const liveAnnouncement = createMemo(() => {
    if (!live()) return "";
    if (failure() !== null || notice() !== null) return "";
    if (data() !== null) return "Live data loaded.";
    const line = statusLine();
    if (/^Analyzed \d+ snapshots?$/.test(line)) return "Analysis in progress";
    if (line === "Ready") return "Loading datasets";
    return line;
  });

  onSettled(() => {
    if (!live()) return;
    if (typeof EventSource === "undefined") {
      setFailure(
        "This browser does not support EventSource. Open the live dashboard in a current browser.",
      );
      return;
    }
    let disposed = false;
    let loading = false;
    const source = new EventSource("/events");

    async function loadData() {
      if (loading || disposed) return;
      loading = true;
      setStatusLine("Loading datasets");
      try {
        const response = await fetch("/data.json", {
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (disposed) return;
        if (!response.ok) {
          const detail = response.statusText
            ? `${response.status} ${response.statusText}`
            : `status ${response.status}`;
          throw new Error(`The server could not return datasets (${detail}).`);
        }
        const parsed: unknown = await response.json();
        if (disposed) return;
        if (!isDatasets(parsed)) {
          throw new Error("The server returned data in an unexpected shape.");
        }
        setData(parsed);
        setFailure(null);
        setNotice(null);
        setStatusLine("Live data loaded.");
      } catch (error) {
        if (disposed) return;
        const message =
          error instanceof Error && error.message !== ""
            ? error.message
            : "The live datasets could not be loaded.";
        setFailure(message);
      } finally {
        loading = false;
      }
    }

    source.addEventListener("status", (event) => {
      if (disposed) return;
      const message = readEventMessage(event);
      if (message === null) return;
      setFailure(null);
      setStatusLine(message);
    });
    source.addEventListener("ready", () => {
      if (disposed) return;
      setFailure(null);
      void loadData();
    });
    source.addEventListener("failure", (event) => {
      if (disposed) return;
      const message = readEventMessage(event);
      setFailure(message ?? "The analysis failed.");
    });
    source.onopen = () => {
      if (disposed) return;
      setNotice(null);
    };
    source.onerror = () => {
      if (disposed) return;
      setNotice("Connection to the live server was lost. Reconnecting…");
    };

    return () => {
      disposed = true;
      source.close();
    };
  });

  return (
    <div class="page">
      <a class="skip-link" href="#main-content">
        Skip to report
      </a>
      <p class="sr-only" role="status" aria-live="polite">
        {liveAnnouncement()}
      </p>
      <TopBar
        live={live()}
        statusKind={statusKind()}
        statusText={statusText()}
        canDownload={canDownload()}
      />
      <Show
        when={data()}
        fallback={
          <Show
            when={failure()}
            fallback={<LoadingPanel status={statusLine()} notice={notice()} />}
          >
            {(message) => <ErrorPanel message={message()} />}
          </Show>
        }
      >
        {(datasets) => (
          <Dashboard
            data={datasets()}
            repository={props.initial.repository}
            revision={props.initial.ref}
            theme={props.initial.theme}
            alert={failure() ?? notice()}
          />
        )}
      </Show>
    </div>
  );
}

function readEventMessage(event: Event): string | null {
  const data = (event as MessageEvent<unknown>).data;
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed === "object" && parsed !== null && "message" in parsed) {
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
  } catch {
    return null;
  }
  return null;
}

function LoadingPanel(props: { status: string; notice: string | null }) {
  return (
    <main id="main-content" class="shell state-page" tabindex="-1">
      <section class="state-panel" aria-labelledby="state-title">
        <p class="state-kicker">Live dashboard</p>
        <h1 id="state-title">Analysis in progress</h1>
        <p class="state-status">{props.status}</p>
        <div
          class="loading-bar"
          role="progressbar"
          aria-label="Analysis in progress"
        >
          <span />
        </div>
        <p class="state-note">
          The dashboard opens when the analysis server finishes reading the
          repository and publishes the datasets.
        </p>
        <Show when={props.notice}>
          {(notice) => (
            <p class="notice notice-error" role="alert">
              {notice()}
            </p>
          )}
        </Show>
      </section>
    </main>
  );
}

function ErrorPanel(props: { message: string }) {
  return (
    <main id="main-content" class="shell state-page" tabindex="-1">
      <section class="state-panel state-panel-error" role="alert">
        <p class="state-kicker">Live dashboard</p>
        <h1>Analysis failed</h1>
        <p class="state-message">{props.message}</p>
        <p class="state-note">
          Check the analysis server output, then reload this page to try again.
        </p>
        <button
          type="button"
          class="button button-primary"
          onClick={() => window.location.reload()}
        >
          Reload page
        </button>
      </section>
    </main>
  );
}

interface DashboardProps {
  data: Datasets;
  repository: string;
  revision: string;
  theme: ThemeName;
  alert: string | null;
}

function Dashboard(props: DashboardProps) {
  const timeline = createMemo(() => timelineOf(props.data));
  const stats = createMemo(() => buildStats(props.data));
  const range = createMemo(() => {
    const stamps = timeline();
    if (stamps.length === 0) return "No snapshot history";
    const first = formatDate(stamps[0]);
    const last = formatDate(stamps[stamps.length - 1]);
    if (stamps.length === 1) return `${formatCount(1)} snapshot, ${first}`;
    return `${formatCount(stamps.length)} snapshots, ${first} to ${last}`;
  });

  return (
    <main id="main-content" tabindex="-1">
      <Show when={props.alert}>
        {(alert) => (
          <div class="shell">
            <p class="notice notice-error" role="alert">
              {alert()}
            </p>
          </div>
        )}
      </Show>
      <div class="masthead shell">
        <p class="masthead-kicker">Repository analysis</p>
        <h1 class="repo-title">
          {props.repository === "" ? "Unnamed repository" : props.repository}
        </h1>
        <p class="masthead-meta">
          <span class="ref-line">
            Revision{" "}
            <code class="ref-chip">
              {props.revision === "" ? "unknown" : props.revision}
            </code>
          </span>
          <span class="meta-sep" aria-hidden="true">
            ·
          </span>
          <span class="range-line">{range()}</span>
        </p>
      </div>
      <div class="shell">
        <dl class="ledger" aria-label="Report summary">
          <For each={stats()}>
            {(stat) => (
              <div class={{ stat: true, "stat-primary": stat.primary }}>
                <dt>{stat.label}</dt>
                <dd>{formatCount(stat.value)}</dd>
              </div>
            )}
          </For>
        </dl>
        <ChartExplorer data={props.data} theme={props.theme} />
        <footer class="report-footer">
          <p>
            Line counts are attributed with git blame at each analyzed snapshot.
            A line belongs to the commit that last changed it. Cohorts group
            lines by the year of that commit. Survival shows the share of lines
            from each commit that are still present after a number of years.
            Timestamps are shown in UTC.
          </p>
          <p class="footer-mark">Aegeus</p>
        </footer>
      </div>
    </main>
  );
}
