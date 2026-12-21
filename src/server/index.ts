import { basename, resolve } from "node:path";
import { buildDatasets, type Datasets } from "../analysis/datasets";
import { analyzeHistory, type HistoryOptions } from "../analysis/history";
import { openRepository, type Repository } from "../git";
import { renderHtml } from "../report/html";
import { openBrowser } from "./browser";
import { EventBroadcaster } from "./events";
import { isLoopbackRequest } from "./loopback";

export type ServeOptions = HistoryOptions & {
  readonly path: string;
  readonly port: number;
  readonly watch: boolean;
  readonly open: boolean;
  readonly quiet: boolean;
};

export interface Server {
  readonly url: string;
  readonly stop: () => Promise<void>;
}

const WATCH_POLL_INTERVAL_MS = 500;
const PROGRESS_INTERVAL_MS = 200;
const MAX_ERROR_LENGTH = 400;

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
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
      'attachment; filename="theseus-report.html"';
  }
  return new Response(html, { headers });
}

export async function serve(options: ServeOptions): Promise<Server> {
  options.signal?.throwIfAborted();

  const ref = options.ref;
  const repositoryName = basename(resolve(options.path));
  const controller = new AbortController();
  const broadcaster = new EventBroadcaster();

  const repo: Repository = await openRepository(options.path);
  if (options.signal?.aborted) {
    await repo[Symbol.asyncDispose]();
    options.signal.throwIfAborted();
  }

  const historyOptions: HistoryOptions = {
    ref,
    interval: options.interval,
    include: options.include,
    exclude: options.exclude,
    allFiles: options.allFiles,
    workers: options.workers,
    ignoreWhitespace: options.ignoreWhitespace,
  };

  let datasets: Datasets | null = null;
  let lastCommit: string | undefined;
  let analysis: Promise<void> | undefined;
  let watcher: Promise<void> | undefined;
  let stopped = false;
  let shutdown: Promise<void> | undefined;
  let port = options.port;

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
          return htmlResponse(renderHtml(null, repositoryName, ref), false);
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
          if (datasets === null)
            return jsonResponse({ message: "Analysis is still running" }, 503);
          return jsonResponse(datasets);
        case "/report.html":
          if (datasets === null)
            return plainResponse(503, "The report is not ready");
          return htmlResponse(renderHtml(datasets, repositoryName, ref), true);
        default:
          return plainResponse(404, "Not Found");
      }
    } catch (error) {
      return plainResponse(500, sanitizeError(error, options.path));
    }
  }

  async function analyze(): Promise<Datasets> {
    const tip = await repo.resolve(ref);
    lastCommit = tip;
    broadcaster.setStatus(
      datasets === null ? `Analyzing ${ref}...` : `Refreshing ${ref}...`,
    );
    const history = await analyzeHistory(repo, {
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

    return buildDatasets({ ...history, snapshots: tracked });
  }

  function startAnalysis(): Promise<void> {
    if (analysis !== undefined) return analysis;
    const running = (async () => {
      try {
        const result = await analyze();
        if (stopped || controller.signal.aborted) return;
        datasets = result;
        broadcaster.setReady();
      } catch (error) {
        if (stopped || controller.signal.aborted) return;
        broadcaster.fail(
          `Analysis failed: ${sanitizeError(error, options.path)}`,
        );
      } finally {
        analysis = undefined;
      }
    })();
    analysis = running;
    return running;
  }

  async function watch(): Promise<void> {
    while (!stopped) {
      await delay(WATCH_POLL_INTERVAL_MS, controller.signal);
      if (stopped) return;
      if (analysis !== undefined) continue;
      let tip: string;
      try {
        tip = await repo.resolve(ref);
      } catch (error) {
        if (stopped) return;
        broadcaster.fail(
          `Analysis failed: ${sanitizeError(error, options.path)}`,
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
      options.signal?.removeEventListener("abort", forwardAbort);
      server.stop(true);
      broadcaster.close();
      const pending = [analysis, watcher].filter(
        (task): task is Promise<void> => task !== undefined,
      );
      await Promise.allSettled(pending);
      await repo[Symbol.asyncDispose]();
    })();
    return shutdown;
  }

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: options.port,
      idleTimeout: 0,
      fetch: route,
      error: (error) => plainResponse(500, sanitizeError(error, options.path)),
    });
  } catch (error) {
    await repo[Symbol.asyncDispose]();
    throw error;
  }
  port = server.port ?? options.port;
  const url = `http://127.0.0.1:${port}/`;

  options.signal?.addEventListener("abort", forwardAbort, { once: true });

  broadcaster.setStatus(`Analyzing ${ref}...`);
  startAnalysis();
  if (options.watch) watcher = watch();
  if (options.open) openBrowser(url);
  if (!options.quiet) process.stdout.write(`Live dashboard: ${url}\n`);

  return { url, stop };
}
