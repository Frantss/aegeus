import { expect, test } from "vite-plus/test";
import { join } from "node:path";
import type { Datasets } from "../src/analysis/datasets";
import { getTheme, THEME_NAMES, THEME_STORAGE_KEY } from "../src/charts";
import { renderHtml } from "../src/report/html";
import { parseBootPayload } from "../src/web/data";

const fixture: Datasets = await Bun.file(
  join(import.meta.dirname, "fixtures", "theseus", "expected.json"),
).json();

const DATA_SCRIPT =
  /<script type="application\/json" id="aegeus-data">([\s\S]*?)<\/script>/;
const MODULE_SCRIPT = /<script type="module">([\s\S]*?)<\/script>/;
const STYLE = /<style>([\s\S]*?)<\/style>/;

function capture(pattern: RegExp, html: string, label: string): string {
  const match = pattern.exec(html);
  if (match === null) throw new Error(`Missing ${label}`);
  return match[1]!;
}

test("embeds datasets, repository and ref for a static offline report", () => {
  const html = renderHtml(fixture, "example/repo", "main");
  expect(html).toBe(renderHtml(fixture, "example/repo", "main"));
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(html).toContain('<div id="app"></div>');
  expect(html.match(/<div id="app"><\/div>/g)).toHaveLength(1);

  const payload: unknown = JSON.parse(
    capture(DATA_SCRIPT, html, "embedded data script"),
  );
  expect(payload).toEqual({
    data: fixture,
    repository: "example/repo",
    ref: "main",
    theme: "system",
  });
  expect(Object.keys(payload as object)).toEqual([
    "data",
    "repository",
    "ref",
    "theme",
  ]);
});

test("embeds null data for live mode", () => {
  const html = renderHtml(null, "example/repo", "HEAD");
  const payload: unknown = JSON.parse(
    capture(DATA_SCRIPT, html, "embedded data script"),
  );
  expect(payload).toEqual({
    data: null,
    repository: "example/repo",
    ref: "HEAD",
    theme: "system",
  });
});

test("escapes script-breaking characters in payloads and title", () => {
  const data = structuredClone(fixture);
  data.authors.labels[0] = '</script><script>alert("author")</script>';
  const repository = `evil</script><script>alert(1)</script>&<>\u2028\u2029`;
  const ref = "</script><!--";

  const html = renderHtml(data, repository, ref);
  const raw = capture(DATA_SCRIPT, html, "embedded data script");
  expect(raw).not.toContain("<");
  expect(raw).not.toContain(">");
  expect(raw).not.toContain("&");
  expect(raw).not.toContain("\u2028");
  expect(raw).not.toContain("\u2029");
  expect(raw).toContain("\\u003c");
  expect(raw).toContain("\\u003e");
  expect(raw).toContain("\\u0026");
  expect(raw).toContain("\\u2028");
  expect(raw).toContain("\\u2029");
  expect(JSON.parse(raw)).toEqual({ data, repository, ref, theme: "system" });

  expect(html.match(/<\/script/gi)).toHaveLength(3);
  expect(html).not.toContain("<script>alert(1)</script>");
  expect(html).not.toContain('<script>alert("author")</script>');

  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";
  expect(title).not.toContain("</script");
  expect(title).toContain("&lt;/script&gt;");
  expect(title).toContain("&amp;&lt;&gt;");
});

test("keeps the report self-contained and offline", () => {
  const html = renderHtml(fixture, "example/repo", "main");
  const style = capture(STYLE, html, "inline style");
  const script = capture(MODULE_SCRIPT, html, "module script");

  expect(style.length).toBeGreaterThan(0);
  expect(script.length).toBeGreaterThan(0);
  expect(script).toContain("aegeus-data");

  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
  expect(head.match(/<meta\b[^>]*>/g)).toEqual([
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  ]);
  expect(head).not.toContain("<link");
  expect(head.match(/<script\b[^>]*>/g)).toEqual(["<script>"]);

  const markup = html
    .replace(STYLE, "")
    .replace(DATA_SCRIPT, "")
    .replace(MODULE_SCRIPT, "");
  expect(markup).not.toMatch(/<link\b|\bsrc=|\bhref=|@import|url\(/i);
  expect(markup).not.toMatch(/https?:/i);

  expect(style).not.toMatch(/@import|@font-face|url\(|https?:/i);
  expect(script).not.toContain("</script");
  expect(style).not.toContain("</style");
  expect(script).not.toMatch(/\bfrom\s*["']|\bimport\s*\(/);
  expect(script.match(/<\/script/gi)).toBeNull();

  const withoutSvgNamespace = script.replaceAll(
    "http://www.w3.org/2000/svg",
    "",
  );
  expect(withoutSvgNamespace).not.toMatch(/https?:\/\//i);
  expect(withoutSvgNamespace).not.toMatch(/["'`]\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
  expect(html).not.toMatch(
    /fonts\.googleapis|fonts\.gstatic|unpkg\.com|jsdelivr|esm\.sh|cdn\./i,
  );
});

test("injects every theme's colors and marks the chosen one on the root", () => {
  const html = renderHtml(null, "example/repo", "HEAD", "dark");
  expect(html).toContain('<html lang="en" data-theme="dark">');
  const style = capture(STYLE, html, "inline style");
  for (const name of THEME_NAMES) {
    const theme = getTheme(name);
    expect(style).toContain(`color-scheme: ${theme.colorScheme};`);
    expect(style).toContain(`--paper: ${theme.page.paper};`);
    expect(style).toContain(`:root[data-theme="${name}"]`);
  }
  expect(style).toContain("@media (prefers-color-scheme: dark)");
  const boot = parseBootPayload(capture(DATA_SCRIPT, html, "data script"));
  expect(boot.ok && boot.payload.theme).toBe("dark");
});

test("leaves the root unmarked when the theme follows the system", () => {
  const html = renderHtml(null, "example/repo", "HEAD");
  expect(html).toContain('<html lang="en">');
  expect(html).toContain(`localStorage.getItem("${THEME_STORAGE_KEY}")`);
});

test("falls back to the default theme for unknown or missing names", () => {
  for (const theme of ["neon", undefined]) {
    const boot = parseBootPayload(
      JSON.stringify({ data: null, repository: "r", ref: "HEAD", theme }),
    );
    expect(boot.ok && boot.payload.theme).toBe("system");
  }
});

test("round trips contributor aliases without signals", () => {
  const aliases = [{ name: "Alice", aliases: ["Old Alice"] }];
  const html = renderHtml(fixture, "repo", "HEAD", "system", aliases);
  const parsed = parseBootPayload(
    capture(DATA_SCRIPT, html, "embedded data script"),
  );
  expect(parsed.ok && parsed.payload.contributorAliases).toEqual(aliases);
  expect(html).not.toContain("signalsUnavailable");
});

test("transports optional capabilities and comparison repositories", () => {
  const capabilities = { releases: { status: "available" as const, data: [] } };
  const repositories = [
    {
      id: "primary",
      label: "repo",
      selection: {
        ref: "HEAD",
        intervalSeconds: 604800,
        include: [],
        exclude: [],
        allFiles: false,
        ignoreWhitespace: false,
        shallow: null,
      },
      data: fixture,
      capabilities,
    },
  ];
  const html = renderHtml(fixture, "repo", "HEAD", "system", undefined, {
    capabilities,
    repositories,
  });
  const result = parseBootPayload(capture(DATA_SCRIPT, html, "embedded data"));
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.payload.capabilities).toEqual(capabilities);
    expect(result.payload.repositories).toEqual(repositories);
  }
});

test("drops malformed optional capability and duplicate repository IDs", () => {
  const selection = {
    ref: "HEAD",
    intervalSeconds: 1,
    include: [],
    exclude: [],
    allFiles: false,
    ignoreWhitespace: false,
    shallow: null,
  };
  const repository = { id: "same", label: "repo", selection, data: fixture };
  const result = parseBootPayload(
    JSON.stringify({
      data: fixture,
      capabilities: { releases: { status: "available", data: "invalid" } },
      repositories: [repository, repository],
    }),
  );
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.payload.capabilities?.releases).toEqual({
      status: "unavailable",
      reason: "Invalid capability data",
    });
    expect(result.payload.repositories).toBeUndefined();
  }
});

test("isolates invalid dates, ordering and policy values in each capability", () => {
  const activity = {
    observationStartUtc: "2024-01-01T00:00:00Z",
    observationEndUtc: "2024-03-01T00:00:00Z",
    policy: {
      traversal: "reachable",
      merges: "exclude",
      identity: "author",
      bots: "exclude",
      botRule: "rule",
      excludedAfterAnchor: -1,
    },
    contributors: [],
  };
  const monthlyChanges = {
    months: [
      { monthUtc: "2024-02", addedLines: 1, deletedLines: 0 },
      { monthUtc: "2024-01", addedLines: 1, deletedLines: 0 },
    ],
    renamePolicy: "rule",
    binaryPolicy: "rule",
  };
  const releases = [
    {
      name: "v1",
      commit: "id",
      commitTimeUtc: "2024-02-30T00:00:00Z",
      tagTimeUtc: null,
    },
  ];
  const payload = {
    data: fixture,
    capabilities: {
      activity: { status: "available", data: activity },
      monthlyChanges: { status: "available", data: monthlyChanges },
      releases: { status: "available", data: releases },
      categoryOrigins: { status: "available", data: [] },
    },
  };
  const result = parseBootPayload(JSON.stringify(payload));
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.payload.capabilities?.activity?.status).toBe("unavailable");
  expect(result.payload.capabilities?.monthlyChanges?.status).toBe(
    "unavailable",
  );
  expect(result.payload.capabilities?.releases?.status).toBe("unavailable");
  expect(result.payload.capabilities?.categoryOrigins?.status).toBe(
    "available",
  );
  const badDay = structuredClone(payload);
  badDay.capabilities.activity.data.policy.excludedAfterAnchor = 0;
  badDay.capabilities.activity.data.contributors = [
    { id: "a", name: "A", days: [{ dayUtc: "2024-02-30", commits: 1 }] },
  ] as never[];
  const bad = parseBootPayload(JSON.stringify(badDay));
  expect(bad.ok && bad.payload.capabilities?.activity?.status).toBe(
    "unavailable",
  );
});

test("redacts absolute paths and emails consistently from exported report data", () => {
  const data = structuredClone(fixture);
  data.authors.labels = ["person@example.invalid"];
  data.authors.y = [data.authors.y[0]!];
  const html = renderHtml(data, "/private/work/repo", "HEAD", "system", [
    { name: "person@example.invalid", aliases: ["person@example.invalid"] },
  ]);
  expect(html).not.toContain("person@example.invalid");
  expect(html).not.toContain("/private/work/repo");
  const result = parseBootPayload(capture(DATA_SCRIPT, html, "embedded data"));
  expect(result.ok).toBe(true);
  if (result.ok)
    expect(result.payload.data?.authors.labels[0]).toBe(
      result.payload.contributorAliases?.[0]?.name,
    );
});

test("compacts primary on the wire and reuses the validated data after parsing", async () => {
  const { parseDashboardPayload } = await import("../src/web/data");
  const capabilities = { releases: { status: "available" as const, data: [] } };
  const selection = {
    ref: "HEAD",
    intervalSeconds: 604800,
    include: [],
    exclude: [],
    allFiles: false,
    ignoreWhitespace: false,
    shallow: false,
  };
  const repositories = [
    { id: "primary", label: "repo", selection, data: fixture, capabilities },
    { id: "comparison-1", label: "other", selection, data: fixture },
  ];
  const html = renderHtml(fixture, "repo", "HEAD", "system", undefined, {
    capabilities,
    repositories,
  });
  const wire = JSON.parse(capture(DATA_SCRIPT, html, "embedded data"));
  expect(wire.repositories[0].data).toBe("primary");
  expect(wire.repositories[0]).not.toHaveProperty("capabilities");
  const boot = parseBootPayload(JSON.stringify(wire));
  expect(boot.ok).toBe(true);
  if (boot.ok) {
    expect(boot.payload.repositories?.[0]?.data === boot.payload.data).toBe(
      true,
    );
    expect(boot.payload.repositories?.[0]?.capabilities).toBe(
      boot.payload.capabilities,
    );
  }
  const live = parseDashboardPayload(wire);
  expect(live?.repositories?.[0]?.data).toBe(live?.data);
  const legacy = parseDashboardPayload({
    data: fixture,
    capabilities,
    repositories,
  });
  expect(legacy?.repositories).toHaveLength(2);
  wire.repositories[0].selection.intervalSeconds = -1;
  expect(parseDashboardPayload(wire)?.repositories).toBeUndefined();
});

test("sanitization shares untouched data and copies only changed branches", async () => {
  const { sanitizeReport } = await import("../src/report/html");
  const source = { data: fixture, labels: ["person@example.invalid", "plain"] };
  const result = sanitizeReport(source);
  expect(result).not.toBe(source);
  expect(result.data).toBe(source.data);
  expect(result.labels).not.toBe(source.labels);
  expect(result.labels[0]).not.toContain("person@example.invalid");
  expect(source.labels[0]).toBe("person@example.invalid");
});
