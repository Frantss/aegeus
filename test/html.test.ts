import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Datasets } from "../src/analysis/datasets";
import { getTheme, THEME_NAMES, THEME_STORAGE_KEY } from "../src/charts";
import { renderHtml } from "../src/report/html";
import { parseBootPayload } from "../src/web/data";

const fixture: Datasets = await Bun.file(
  join(import.meta.dir, "fixtures", "theseus", "expected.json"),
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

test("round trips optional signals and ignores malformed or missing signals", async () => {
  const { parseDashboardPayload } = await import("../src/web/data");
  const events = {
    totalCommits: 1,
    mergeCommits: 0,
    emptyCommits: 0,
    oversizedCommits: 0,
    touchEventCount: 1,
    cochangeEventCount: 1,
    maxCommitFiles: 50,
  };
  const ownership = {
    blameRowsReused: 0,
    blameRowsFallback: 1,
    missingFiles: [],
    unknownLines: 0,
    ignoreWhitespace: false,
  };
  const signals = {
    version: 1 as const,
    anchor: { oid: "abc", committedAt: 1 },
    activityWindowMs: 1,
    minimumJoint: 5,
    maxCommitFiles: 50,
    coverage: { selectedFiles: 1, events, ownership },
    ownership: [],
    activity: { files: [], modules: [], directories: [] },
    related: {
      files: { nodes: [], edges: [] },
      modules: { nodes: [], edges: [] },
    },
  };
  const html = renderHtml(fixture, "repo", "HEAD", "system", signals);
  const parsed = parseBootPayload(
    capture(DATA_SCRIPT, html, "embedded data script"),
  );
  expect(parsed.ok && parsed.payload.signals).toEqual(signals);
  const old = parseBootPayload(JSON.stringify({ data: fixture }));
  expect(old.ok && old.payload.signals).toBeUndefined();
  const bad = parseBootPayload(
    JSON.stringify({ data: fixture, signals: { version: 1 } }),
  );
  expect(bad.ok && bad.payload.data).toEqual(fixture);
  expect(bad.ok && bad.payload.signals).toBeUndefined();
  expect(parseDashboardPayload({ data: fixture, signals })).toEqual({
    data: fixture,
    signals,
  });
  expect(
    parseDashboardPayload({ data: fixture, signals: { version: 1 } }),
  ).toEqual({ data: fixture });
  const unavailable = renderHtml(
    fixture,
    "repo",
    "HEAD",
    "system",
    undefined,
    true,
  );
  const unavailableBoot = parseBootPayload(
    capture(DATA_SCRIPT, unavailable, "embedded data script"),
  );
  expect(unavailableBoot.ok && unavailableBoot.payload.signalsUnavailable).toBe(
    true,
  );
  expect(
    parseDashboardPayload({ data: fixture, signalsUnavailable: true }),
  ).toEqual({ data: fixture, signalsUnavailable: true });
});
