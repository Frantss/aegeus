import { basename, resolve } from "node:path";
import { buildDatasets, type Datasets } from "../analysis/datasets";
import type { HistoryOptions } from "../analysis/history";
import { collectHistory } from "../collectors";
import { openRepository } from "../git";
import { renderHtml } from "../report/html";
import { openDatabase, resolveDatabasePath } from "../cli/database";
import {
  emptyHistory,
  resolveOptionalTip,
  throwIfAborted,
} from "../cli/repository";
import { openBrowser } from "./browser";
import { EventBroadcaster } from "./events";
import { isLoopbackRequest } from "./loopback";
import type { ThemePreference } from "../charts/themes";
import type { DashboardSignals } from "../insights/dashboard-types";

export type ServeOptions = HistoryOptions & {
  readonly path: string;
  readonly port: number;
  readonly watch: boolean;
  readonly open: boolean;
  readonly quiet: boolean;
  readonly database?: string;
  readonly noCache?: boolean;
  readonly theme?: ThemePreference;
};

export interface Server {
  readonly url: string;
  readonly stop: () => Promise<void>;
}

const WATCH_POLL_INTERVAL_MS = 500;
const PROGRESS_INTERVAL_MS = 200;
const MAX_ERROR_LENGTH = 400;

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolvePromise();
    };
    const timer = setTimeout(finish, milliseconds);
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sanitizeError(error: unknown, path: string): string {
  let message = errorMessage(error).replace(/\s+/g, " ").trim();
  const absolute = resolve(path);
  message = message.split(absolute).join("<repository>");
  const home = process.env["HOME"];
  if (home !== undefined && home !== "") {
    message = message.split(home).join("~");
  }
  if (message.length > MAX_ERROR_LENGTH) {
    message = `${message.slice(0, MAX_ERROR_LENGTH - 3)}...`;
  }
  return message === "" ? "Unknown error" : message;
}

function plainResponse(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}

function htmlResponse(html: string, attachment: boolean): Response {
  const headers: Record<string, string> = {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
  };
  if (attachment) {
    headers["content-disposition"] =
      'attachment; filename="aegeus-report.html"';
  }
  return new Response(html, { headers });
}

export async function serve(options: ServeOptions): Promise<Server> {
  options.signal?.throwIfAborted();

  const repositoryPath = resolve(options.path);
  const database =
    options.database === undefined || options.database === ":memory:"
      ? options.database
      : resolve(options.database);
  const ref = options.ref;
  const repositoryName = basename(repositoryPath);
  const controller = new AbortController();
  const broadcaster = new EventBroadcaster();

  let resolveReady!: (server: Server) => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<Server>((resolvePromise, rejectPromise) => {
    resolveReady = resolvePromise;
    rejectReady = rejectPromise;
  });
  let requestShutdown!: () => void;
  const shutdownRequested = new Promise<void>((resolvePromise) => {
    requestShutdown = resolvePromise;
  });
  let resolveDisposed!: () => void;
  const disposed = new Promise<void>((resolvePromise) => {
    resolveDisposed = resolvePromise;
  });
  let readySettled = false;

  function checkExternalAbort(): void {
    const signal = options.signal;
    if (signal !== undefined) throwIfAborted(signal);
  }

  async function lifetime(): Promise<void> {
    await using repo = await openRepository(repositoryPath);
    checkExternalAbort();

    const databasePath = await resolveDatabasePath(
      repositoryPath,
      { database, noCache: options.noCache ?? false },
      options.signal,
    );
    checkExternalAbort();

    await using store = await openDatabase(databasePath);
    checkExternalAbort();

    const historyOptions: HistoryOptions = {
      ref,
      interval: options.interval,
      include: options.include,
      exclude: options.exclude,
      allFiles: options.allFiles,
      workers: options.workers,
      ignoreWhitespace: options.ignoreWhitespace,
    };

    let report: {
      data: Datasets;
      signals?: DashboardSignals;
      signalsUnavailable?: true;
    } | null = null;
    let lastCommit: string | undefined;
    let analysis: Promise<void> | undefined;
    let watcher: Promise<void> | undefined;
    let stopped = false;
    let shutdown: Promise<void> | undefined;
    let port = options.port;
    let server: ReturnType<typeof Bun.serve> | undefined;
    let listenerAttached = false;

    const forwardAbort = () => {
      controller.abort(options.signal?.reason);
      void stop();
    };

    function route(request: Request): Response {
      if (!isLoopbackRequest(request.headers, port))
        return plainResponse(403, "Forbidden");
      if (request.method !== "GET")
        return plainResponse(405, "Method Not Allowed");

      const pathname = new URL(request.url).pathname;
      try {
        switch (pathname) {
          case "/":
            return htmlResponse(
              renderHtml(null, repositoryName, ref, options.theme),
              false,
            );
          case "/events":
            return new Response(broadcaster.stream(), {
              headers: {
                "cache-control": "no-store",
                connection: "keep-alive",
                "content-type": "text/event-stream; charset=utf-8",
                "x-content-type-options": "nosniff",
              },
            });
          case "/data.json":
            if (report === null)
              return jsonResponse(
                { message: "Analysis is still running" },
                503,
              );
            return jsonResponse(report.data);
          case "/dashboard.json":
            if (report === null)
              return jsonResponse(
                { message: "Analysis is still running" },
                503,
              );
            return jsonResponse(report);
          case "/report.html":
            if (report === null)
              return plainResponse(503, "The report is not ready");
            return htmlResponse(
              renderHtml(
                report.data,
                repositoryName,
                ref,
                options.theme,
                report.signals,
                report.signalsUnavailable,
              ),
              true,
            );
          default:
            return plainResponse(404, "Not Found");
        }
      } catch (error) {
        return plainResponse(500, sanitizeError(error, repositoryPath));
      }
    }

    async function analyze(): Promise<{
      data: Datasets;
      signals?: DashboardSignals;
      signalsUnavailable?: true;
    }> {
      const tip = await resolveOptionalTip(repo, ref, controller.signal);
      throwIfAborted(controller.signal);
      lastCommit = tip;
      broadcaster.setStatus(
        report === null ? `Analyzing ${ref}...` : `Refreshing ${ref}...`,
      );
      if (tip === undefined)
        return { data: await buildDatasets(emptyHistory()) };

      const history = await collectHistory(repo, store, {
        ...historyOptions,
        ref: tip,
        signal: controller.signal,
      });

      let snapshots = 0;
      let lastProgress = 0;
      const tracked = (async function* () {
        for await (const snapshot of history.snapshots) {
          snapshots += 1;
          const now = Date.now();
          if (snapshots === 1 || now - lastProgress >= PROGRESS_INTERVAL_MS) {
            lastProgress = now;
            broadcaster.setStatus(
              `Analyzed ${snapshots} ${snapshots === 1 ? "snapshot" : "snapshots"}`,
            );
          }
          yield snapshot;
        }
      })();

      const data = await buildDatasets({ ...history, snapshots: tracked });
      throwIfAborted(controller.signal);
      let signals: DashboardSignals | undefined;
      let signalsUnavailable: true | undefined;
      try {
        const { collectDashboardSignals } =
          await import("../insights/dashboard");
        const collected = await collectDashboardSignals({
          repository: repo,
          ref: tip,
          selection: {
            include: options.include,
            exclude: options.exclude,
            allFiles: options.allFiles,
          },
          ignoreWhitespace: options.ignoreWhitespace,
          workers: options.workers,
          store,
          signal: controller.signal,
        });
        if (collected.anchor.oid === tip) signals = collected;
        else signalsUnavailable = true;
      } catch {
        throwIfAborted(controller.signal);
        signalsUnavailable = true;
      }
      return {
        data,
        ...(signals === undefined ? {} : { signals }),
        ...(signalsUnavailable ? { signalsUnavailable } : {}),
      };
    }

    function startAnalysis(): Promise<void> {
      if (analysis !== undefined) return analysis;
      const running = (async () => {
        try {
          const result = await analyze();
          if (stopped || controller.signal.aborted) return;
          report = result;
          broadcaster.setReady();
        } catch (error) {
          if (stopped || controller.signal.aborted) return;
          broadcaster.fail(
            `Analysis failed: ${sanitizeError(error, repositoryPath)}`,
          );
        } finally {
          analysis = undefined;
        }
      })();
      analysis = running;
      return running;
    }

    async function watchLoop(): Promise<void> {
      while (!stopped) {
        await delay(WATCH_POLL_INTERVAL_MS, controller.signal);
        if (stopped) return;
        if (analysis !== undefined) continue;
        let tip: string | undefined;
        try {
          tip = await resolveOptionalTip(repo, ref, controller.signal);
        } catch (error) {
          if (stopped || controller.signal.aborted) return;
          broadcaster.fail(
            `Analysis failed: ${sanitizeError(error, repositoryPath)}`,
          );
          continue;
        }
        if (tip !== lastCommit) await startAnalysis();
      }
    }

    function stop(): Promise<void> {
      shutdown ??= (async () => {
        stopped = true;
        controller.abort();
        if (listenerAttached) {
          options.signal?.removeEventListener("abort", forwardAbort);
          listenerAttached = false;
        }
        server?.stop(true);
        broadcaster.close();
        const pending = [analysis, watcher].filter(
          (task): task is Promise<void> => task !== undefined,
        );
        await Promise.allSettled(pending);
        requestShutdown();
        await disposed;
      })();
      return shutdown;
    }

    try {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: options.port,
        idleTimeout: 0,
        fetch: route,
        error: (error) =>
          plainResponse(500, sanitizeError(error, repositoryPath)),
      });
      port = server.port ?? options.port;
      const url = `http://127.0.0.1:${port}/`;

      checkExternalAbort();
      options.signal?.addEventListener("abort", forwardAbort, { once: true });
      listenerAttached = true;

      broadcaster.setStatus(`Analyzing ${ref}...`);
      startAnalysis();
      if (options.watch) watcher = watchLoop();
      if (options.open) openBrowser(url);
      if (!options.quiet) process.stdout.write(`Live dashboard: ${url}\n`);

      resolveReady({ url, stop });
      await shutdownRequested;
    } catch (error) {
      controller.abort();
      if (listenerAttached) {
        options.signal?.removeEventListener("abort", forwardAbort);
        listenerAttached = false;
      }
      server?.stop(true);
      broadcaster.close();
      const pending = [analysis, watcher].filter(
        (task): task is Promise<void> => task !== undefined,
      );
      await Promise.allSettled(pending);
      throw error;
    }
  }

  const running = lifetime()
    .catch((error: unknown) => {
      if (!readySettled) {
        readySettled = true;
        rejectReady(error);
      }
    })
    .finally(() => {
      resolveDisposed();
    });

  try {
    return await ready;
  } catch (error) {
    await running;
    throw error;
  }
}
