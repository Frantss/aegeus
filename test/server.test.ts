import { expect, test } from "vite-plus/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { spawnSync } from "node:child_process";
import { serve, type ServeOptions } from "../src/server";
import { parseDashboardPayload } from "../src/web/data";

interface Fixture {
  path: string;
  git: (...args: string[]) => string;
  commit: (message: string, date: string) => void;
}

async function withRepository(
  callback: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-server-"));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
      });
      if (result.status !== 0)
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    const commit = (message: string, date: string) => {
      git("add", "-A");
      const result = spawnSync(
        "git",
        ["commit", "-m", message, "--date", date, "--no-gpg-sign"],
        {
          cwd: directory,
          encoding: "utf8",
          env: { ...process.env, GIT_COMMITTER_DATE: date },
        },
      );
      if (result.status !== 0)
        throw new Error(`git commit failed: ${result.stderr}`);
    };

    git("init", "-b", "main");
    git("config", "user.name", "Test User");
    git("config", "user.email", "test@example.org");
    await callback({ path: directory, git, commit });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const defaults: Omit<ServeOptions, "path"> = {
  ref: "HEAD",
  interval: 0,
  include: [] as string[],
  exclude: [] as string[],
  allFiles: false,
  workers: 2,
  ignoreWhitespace: false,
  port: 0,
  watch: false,
  open: false,
  quiet: true,
};

type RunningServer = { url: string; stop: () => Promise<void> };
type DatasetPayload = { authors: { ts: string[] } } & Record<string, unknown>;
type BootPayload = {
  data: DatasetPayload | null;
  repository: string;
  ref: string;
  contributorAliases?: readonly { name: string; aliases: readonly string[] }[];
};

function startServer(
  path: string,
  overrides: Partial<ServeOptions> = {},
): Promise<RunningServer> {
  return serve({ ...defaults, path, ...overrides });
}

function bootPayload(html: string): BootPayload {
  const match =
    /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/.exec(
      html,
    );
  if (match === null) throw new Error("Missing boot payload");
  return JSON.parse(match[1]!) as BootPayload;
}

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseEvent(block: string): SseEvent | undefined {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const field = line.slice(0, separator);
    const value = line.slice(separator + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return undefined;
  const raw = data.join("\n");
  try {
    return { event, data: JSON.parse(raw) as Record<string, unknown> };
  } catch {
    return { event, data: { message: raw } };
  }
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("Timed out waiting for an event")),
        milliseconds,
      );
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

class EventReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(response: Response) {
    if (response.body === null) throw new Error("Missing event stream body");
    this.reader = response.body.getReader();
  }

  async next(timeout = 15000): Promise<SseEvent> {
    const deadline = Date.now() + timeout;
    while (true) {
      const separator = this.buffer.indexOf("\n\n");
      if (separator >= 0) {
        const block = this.buffer.slice(0, separator);
        this.buffer = this.buffer.slice(separator + 2);
        const event = parseEvent(block);
        if (event !== undefined) return event;
        continue;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Timed out waiting for an event");
      const chunk = await withTimeout(this.reader.read(), remaining);
      if (chunk.done) throw new Error("Event stream ended");
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  async waitFor(
    event: string,
    timeout = 15000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeout;
    while (true) {
      const next = await this.next(Math.max(1, deadline - Date.now()));
      if (next.event === event) return next.data;
    }
  }

  async close(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

async function waitForData(
  url: string,
  predicate: (data: DatasetPayload) => boolean,
  timeout = 15000,
): Promise<DatasetPayload> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const response = await fetch(new URL("/data.json", url));
    if (response.ok) {
      const data = (await response.json()) as DatasetPayload;
      if (predicate(data)) return data;
    }
    await Bun.sleep(50);
  }
  throw new Error("Timed out waiting for datasets");
}

function requestWithHost(url: string, host: string): Promise<number> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: "/",
        headers: { host },
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

const datasetKeys = [
  "authors",
  "cohorts",
  "dirs",
  "domains",
  "exts",
  "survival",
];

test("serves live HTML, datasets and the offline report on loopback only", async () => {
  await withRepository(async ({ path, commit }) => {
    await writeFile(join(path, "a.py"), "a\n");
    commit("first", "2024-01-01T00:00:00Z");
    await writeFile(join(path, "b.py"), "b\n");
    commit("second", "2024-01-02T00:00:00Z");

    const server = await startServer(path);
    try {
      const events = new EventReader(
        await fetch(new URL("/events", server.url)),
      );
      await events.waitFor("ready");
      await events.close();

      const page = await fetch(server.url);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(page.headers.get("access-control-allow-origin")).toBeNull();
      expect(page.headers.get("x-content-type-options")).toBe("nosniff");
      const shell = bootPayload(await page.text());
      expect(shell.repository).toBe(basename(path));
      expect(shell.ref).toBe("HEAD");
      expect(shell.data).toBeNull();

      const dataResponse = await fetch(new URL("/data.json", server.url));
      expect(dataResponse.status).toBe(200);
      expect(dataResponse.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(
        dataResponse.headers.get("access-control-allow-origin"),
      ).toBeNull();
      const data = (await dataResponse.json()) as DatasetPayload;
      expect(Object.keys(data).sort()).toEqual(datasetKeys);
      expect(data.authors.ts).toHaveLength(2);
      const combined = await (
        await fetch(new URL("/dashboard.json", server.url))
      ).json();
      expect(combined.data).toEqual(data);
      expect(parseDashboardPayload(combined)?.contributorAliases).toEqual(
        combined.contributorAliases,
      );
      expect(combined.signals).toBeUndefined();

      const report = await fetch(new URL("/report.html", server.url));
      expect(report.status).toBe(200);
      expect(report.headers.get("content-type")).toContain("text/html");
      expect(report.headers.get("content-disposition")).toContain("attachment");
      expect(report.headers.get("access-control-allow-origin")).toBeNull();
      const reportHtml = await report.text();
      expect(reportHtml.length).toBeGreaterThan(0);
      const offline = bootPayload(reportHtml);
      expect(offline.repository).toBe(basename(path));
      expect(offline.ref).toBe("HEAD");
      expect(offline.data).toEqual(data);
      expect(offline.contributorAliases).toEqual(combined.contributorAliases);

      expect((await fetch(new URL("/missing", server.url))).status).toBe(404);
      expect((await fetch(server.url, { method: "POST" })).status).toBe(405);
      expect(await requestWithHost(server.url, "evil.example")).toBe(403);
      const port = new URL(server.url).port;
      expect(await requestWithHost(server.url, `127.0.0.1:${port}`)).toBe(200);
      expect(await requestWithHost(server.url, `localhost:${port}`)).toBe(200);
      expect(await requestWithHost(server.url, "127.0.0.1:1")).toBe(403);
      expect(
        (
          await fetch(server.url, {
            headers: { origin: "https://evil.example" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(server.url, {
            headers: { origin: `http://localhost:${port}` },
          })
        ).status,
      ).toBe(200);
    } finally {
      await server.stop();
    }
  });
});

test("streams progress and ready events and replays the current status", async () => {
  await withRepository(async ({ path, commit }) => {
    await writeFile(join(path, "a.py"), "a\n");
    commit("first", "2024-01-01T00:00:00Z");
    await writeFile(join(path, "b.py"), "b\n");
    commit("second", "2024-01-02T00:00:00Z");

    const server = await startServer(path);
    try {
      const response = await fetch(new URL("/events", server.url));
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      expect(response.headers.get("access-control-allow-origin")).toBeNull();

      const events = new EventReader(response);
      const statuses: string[] = [];
      let ready = false;
      while (!ready) {
        const event = await events.next();
        if (event.event === "status") statuses.push(String(event.data.message));
        if (event.event === "ready") ready = true;
      }
      expect(statuses.some((message) => message.startsWith("Analyzing"))).toBe(
        true,
      );
      expect(statuses.some((message) => message.startsWith("Analyzed"))).toBe(
        true,
      );

      const data = await waitForData(
        server.url,
        (value) =>
          Array.isArray(value.authors?.ts) && value.authors.ts.length === 2,
      );
      expect(Object.keys(data).sort()).toEqual(datasetKeys);

      const replay = new EventReader(
        await fetch(new URL("/events", server.url)),
      );
      const replayStatus = await replay.next();
      expect(replayStatus.event).toBe("status");
      expect(replayStatus.data.message).toBe("Ready");
      expect((await replay.next()).event).toBe("ready");
      await replay.close();
      await events.close();
    } finally {
      await server.stop();
    }
  });
});

test("refreshes on new commits and HEAD switches while serving previous data", async () => {
  await withRepository(async ({ path, git, commit }) => {
    await writeFile(join(path, "a.py"), "a\n");
    commit("first", "2024-01-01T00:00:00Z");
    git("branch", "older");
    await writeFile(join(path, "b.py"), "b\n");
    commit("second", "2024-01-02T00:00:00Z");

    const server = await startServer(path, { watch: true });
    try {
      const events = new EventReader(
        await fetch(new URL("/events", server.url)),
      );
      await events.waitFor("ready");
      const initial = await waitForData(
        server.url,
        (value) => value.authors.ts.length === 2,
      );
      const initialCombined = await (
        await fetch(new URL("/dashboard.json", server.url))
      ).json();

      const polled: number[] = [];
      let polling = true;
      const poller = (async () => {
        while (polling) {
          const response = await fetch(new URL("/data.json", server.url));
          expect(response.status).toBe(200);
          const payload = (await response.json()) as DatasetPayload;
          polled.push(payload.authors.ts.length);
          await Bun.sleep(5);
        }
      })();

      await writeFile(join(path, "c.py"), "c\n");
      commit("third", "2024-01-03T00:00:00Z");
      const refreshedStatus = await events.next();
      expect(refreshedStatus.event).toBe("status");
      expect(String(refreshedStatus.data.message)).toContain("Refreshing");
      const during = await fetch(new URL("/data.json", server.url));
      expect(during.status).toBe(200);
      expect(await during.json()).toEqual(initial);
      expect(
        await (await fetch(new URL("/dashboard.json", server.url))).json(),
      ).toEqual(initialCombined);
      const reportDuring = await fetch(new URL("/report.html", server.url));
      expect(reportDuring.status).toBe(200);
      expect(bootPayload(await reportDuring.text()).data).toEqual(initial);
      await events.waitFor("ready");
      await waitForData(server.url, (value) => value.authors.ts.length === 3);
      expect(polled.every((length) => length >= 2)).toBe(true);

      git("checkout", "older");
      await events.waitFor("ready");
      await waitForData(server.url, (value) => value.authors.ts.length === 1);

      polling = false;
      await poller;
      await events.close();
    } finally {
      await server.stop();
    }
  });
}, 30000);

test("reports sanitized failures, replays them and recovers on watch", async () => {
  await withRepository(async ({ path, git, commit }) => {
    await writeFile(join(path, "a.py"), "a\n");
    commit("first", "2024-01-01T00:00:00Z");

    const server = await startServer(path, { ref: "release", watch: true });
    try {
      const events = new EventReader(
        await fetch(new URL("/events", server.url)),
      );
      const failure = await events.waitFor("failure");
      const message = String(failure.message);
      expect(message.startsWith("Analysis failed:")).toBe(true);
      expect(message).not.toContain(path);
      expect(message).not.toContain("\n");

      const stillLive = await fetch(server.url);
      expect(stillLive.status).toBe(200);
      expect(bootPayload(await stillLive.text()).data).toBeNull();
      const pendingData = await fetch(new URL("/data.json", server.url));
      expect(pendingData.status).toBe(503);
      expect((await pendingData.json()) as Record<string, unknown>).toEqual({
        message: "Analysis is still running",
      });
      const pendingReport = await fetch(new URL("/report.html", server.url));
      expect(pendingReport.status).toBe(503);

      const replay = new EventReader(
        await fetch(new URL("/events", server.url)),
      );
      const replayStatus = await replay.next();
      expect(replayStatus.event).toBe("status");
      expect(replayStatus.data.message).toBe(message);
      const replayFailure = await replay.next();
      expect(replayFailure.event).toBe("failure");
      expect(replayFailure.data.message).toBe(message);
      await replay.close();

      git("branch", "release");
      await events.waitFor("ready");
      await waitForData(server.url, (value) => value.authors.ts.length === 1);
      const report = await fetch(new URL("/report.html", server.url));
      expect(report.status).toBe(200);
      await events.close();
    } finally {
      await server.stop();
    }
  });
});

test("stops on abort signal and stops idempotently with open streams", async () => {
  await withRepository(async ({ path, commit }) => {
    await writeFile(join(path, "a.py"), "a\n");
    commit("first", "2024-01-01T00:00:00Z");

    const controller = new AbortController();
    const server = await startServer(path, { signal: controller.signal });
    const events = new EventReader(await fetch(new URL("/events", server.url)));
    expect((await events.next()).event).toBe("status");
    await waitForData(
      server.url,
      (value) =>
        Array.isArray(value.authors?.ts) && value.authors.ts.length === 1,
    );

    controller.abort();
    await withTimeout(server.stop(), 3000);
    await server.stop();
    await expect(fetch(server.url)).rejects.toThrow();
    await events.close();
  });
});

test("live and offline payloads include comparisons and optional facts", async () => {
  await withRepository(async (primary) => {
    await withRepository(async (other) => {
      await writeFile(join(primary.path, "main.ts"), "const a = 1;\n");
      primary.commit("first", "2024-01-01T12:00:00Z");
      await writeFile(join(other.path, "main.ts"), "const b = 1;\n");
      other.commit("first", "2024-01-02T12:00:00Z");
      const server = await startServer(primary.path, {
        compareRepo: [other.path],
        churn: true,
        categorySurvival: true,
        noCache: true,
      });
      try {
        await waitForData(server.url, (data) => data.authors.ts.length > 0);
        const response = await fetch(new URL("/dashboard.json", server.url));
        const wire = await response.json();
        expect(wire.repositories[0].data).toBe("primary");
        const parsed = parseDashboardPayload(wire);
        expect(parsed?.repositories?.[0]?.data).toBe(parsed?.data);
        expect(parsed?.repositories?.map((repo) => repo.id)).toEqual([
          "primary",
          "comparison-1",
        ]);
        expect(parsed?.repositories?.[1]?.selection.ref).toBe("HEAD");
        expect(parsed?.capabilities?.activity?.status).toBe("available");
        expect(parsed?.capabilities?.monthlyChanges?.status).toBe("available");
        expect(parsed?.capabilities?.categoryOrigins?.status).toBe("available");
        const html = await (
          await fetch(new URL("/report.html", server.url))
        ).text();
        expect(html).not.toContain(primary.path);
        expect(html).not.toContain(other.path);
        expect(bootPayload(html)).toHaveProperty("repositories");
      } finally {
        await server.stop();
      }
    });
  });
});

test("watch refreshes releases when tags change without a new commit", async () => {
  await withRepository(async (fixture) => {
    await writeFile(join(fixture.path, "main.ts"), "const a = 1;\n");
    fixture.commit("first", "2024-01-01T12:00:00Z");
    const first = fixture.git("rev-parse", "HEAD");
    await writeFile(join(fixture.path, "main.ts"), "const a = 2;\n");
    fixture.commit("second", "2024-01-02T12:00:00Z");
    const server = await startServer(fixture.path, {
      watch: true,
      noCache: true,
    });
    async function releases(expected: string | null) {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const response = await fetch(new URL("/dashboard.json", server.url));
        if (response.ok) {
          const payload = parseDashboardPayload(await response.json());
          const capability = payload?.capabilities?.releases;
          if (
            capability?.status === "available" &&
            (expected === null
              ? capability.data.length === 0
              : capability.data.some((tag) => tag.commit === expected))
          )
            return;
        }
        await Bun.sleep(50);
      }
      throw new Error("Timed out waiting for release update");
    }
    try {
      await releases(null);
      fixture.git("tag", "v1");
      await releases(fixture.git("rev-parse", "HEAD"));
      fixture.git("tag", "-f", "v1", first);
      await releases(first);
      fixture.git("tag", "-d", "v1");
      await releases(null);
    } finally {
      await server.stop();
    }
  });
});
