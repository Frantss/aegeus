/** @jsxImportSource @solidjs/web */
import { Show, createMemo, createSignal, onSettled } from "solid-js";
import { Dashboard } from "./Dashboard";
import {
  parseDashboardPayload,
  parseBootPayload,
  type BootPayload,
  type DashboardPayload,
} from "./data";
import { useTheme } from "./theme";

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
  const { preference, theme, setPreference } = useTheme(props.initial.theme);
  const live = createMemo(() => props.initial.data === null);
  const [report, setReport] = createSignal<DashboardPayload | null>(() =>
    props.initial.data === null
      ? null
      : {
          data: props.initial.data,
          ...(props.initial.signals === undefined
            ? {}
            : { signals: props.initial.signals }),
          ...(props.initial.signalsUnavailable
            ? { signalsUnavailable: true as const }
            : {}),
        },
  );
  const data = () => report()?.data ?? null;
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
    let reload = false;
    const source = new EventSource("/events");

    async function loadData() {
      if (disposed) return;
      if (loading) {
        reload = true;
        return;
      }
      loading = true;
      setStatusLine("Loading datasets");
      try {
        const response = await fetch("/dashboard.json", {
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
        const next = parseDashboardPayload(parsed);
        if (next === null) {
          throw new Error("The server returned data in an unexpected shape.");
        }
        setReport(next);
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
        if (reload && !disposed) {
          reload = false;
          void loadData();
        }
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
            signals={report()?.signals}
            repository={props.initial.repository}
            revision={props.initial.ref}
            theme={theme()}
            themePreference={preference()}
            onThemePreference={setPreference}
            alert={
              [
                failure() ?? notice(),
                report()?.signalsUnavailable
                  ? "Repository signals could not be collected. Historical charts are still available."
                  : null,
              ]
                .filter((message): message is string => message !== null)
                .join(" ") || null
            }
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
