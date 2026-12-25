import { basename, resolve } from "node:path";
import { buildDatasets } from "../analysis/datasets";
import type { HistoryOptions } from "../analysis/history";
import { collectDashboard } from "../collectors";
import {
  compareRepositories,
  privateDashboardCache,
  shallowState,
} from "../cli/dashboard";
import type { DashboardPayload } from "../web/data";
import { openRepository } from "../git";
import { compactDashboard, renderHtml, sanitizeReport } from "../report/html";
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

export type ServeOptions = HistoryOptions & {
  readonly path: string;
  readonly port: number;
  readonly watch: boolean;
  readonly open: boolean;
  readonly quiet: boolean;
  readonly database?: string;
  readonly noCache?: boolean;
  readonly theme?: ThemePreference;
  readonly compareRepo?: readonly string[];
  readonly churn?: boolean;
  readonly categorySurvival?: boolean;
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
  return new Response(JSON.stringify(sanitizeReport(compactDashboard(value))), {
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

    let report: DashboardPayload | null = null;
    let lastCommit: string | undefined;
    let lastComparisonTips: string | undefined;
    let lastTags: string | undefined;
    async function tagsOf(repository: typeof repo): Promise<string> {
      const tags: [string, string][] = [];
      for await (const entry of repository.refs().signal(controller.signal)) {
        if (entry.name.startsWith("refs/tags/"))
          tags.push([entry.name, entry.oid]);
      }
      tags.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return JSON.stringify(tags);
    }
    async function comparisonTips(): Promise<string> {
      const tips: (string | null)[][] = [];
      for (const path of options.compareRepo ?? []) {
        await using other = await openRepository(resolve(path));
        tips.push([
          (await resolveOptionalTip(other, "HEAD", controller.signal)) ?? null,
          await tagsOf(other),
        ]);
      }
      return JSON.stringify(tips);
    }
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
                report.contributorAliases,
                {
                  capabilities: report.capabilities,
                  repositories: report.repositories,
                },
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

    async function analyze(): Promise<DashboardPayload> {
      const tip = await resolveOptionalTip(repo, ref, controller.signal);
      throwIfAborted(controller.signal);
      lastCommit = tip;
      broadcaster.setStatus(
        report === null ? `Analyzing ${ref}...` : `Refreshing ${ref}...`,
      );
      const cacheable = await repo.isHistoryCacheable(controller.signal);
      const shallow = await shallowState(repositoryPath, controller.signal);
      const tagSnapshot = options.watch ? await tagsOf(repo) : undefined;
      const cacheDirectory = await privateDashboardCache(
        databasePath,
        !!options.churn && !options.noCache && cacheable,
      );
      let lastProgress = 0;
      const primary =
        tip === undefined
          ? { data: await buildDatasets(emptyHistory()) }
          : await collectDashboard(repo, store, {
              ...historyOptions,
              root: repositoryPath,
              anchorOid: tip,
              signal: controller.signal,
              churn: options.churn ?? false,
              categorySurvival: options.categorySurvival ?? false,
              ...(cacheDirectory === undefined ? {} : { cacheDirectory }),
              onSnapshot(count) {
                const now = Date.now();
                if (count === 1 || now - lastProgress >= PROGRESS_INTERVAL_MS) {
                  lastProgress = now;
                  broadcaster.setStatus(
                    `Analyzed ${count} ${count === 1 ? "snapshot" : "snapshots"}`,
                  );
                }
              },
            });
      const comparisonSnapshot = options.watch
        ? await comparisonTips()
        : undefined;
      const repositories = await compareRepositories(
        { ...primary, shallow },
        {
          ...historyOptions,
          path: repositoryPath,
          noCache: options.noCache,
          database,
          churn: options.churn ?? false,
          categorySurvival: options.categorySurvival ?? false,
        },
        options.compareRepo ?? [],
        controller.signal,
      );
      throwIfAborted(controller.signal);
      lastComparisonTips = comparisonSnapshot;
      lastTags = tagSnapshot;
      return {
        ...primary,
        ...(repositories === undefined ? {} : { repositories }),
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
        let compared: string;
        let tags: string;
        try {
          tip = await resolveOptionalTip(repo, ref, controller.signal);
          compared = await comparisonTips();
          tags = await tagsOf(repo);
        } catch (error) {
          if (stopped || controller.signal.aborted) return;
          broadcaster.fail(
            `Analysis failed: ${sanitizeError(error, repositoryPath)}`,
          );
          continue;
        }
        if (
          tip !== lastCommit ||
          compared !== lastComparisonTips ||
          tags !== lastTags
        )
          await startAnalysis();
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
        const closing = server?.stop(true);
        broadcaster.close();
        const pending = [closing, analysis, watcher].filter(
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
      void startAnalysis();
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
      const closing = server?.stop(true);
      broadcaster.close();
      const pending = [closing, analysis, watcher].filter(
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
