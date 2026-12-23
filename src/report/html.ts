import type { Datasets } from "../analysis/datasets";
import type { DashboardSignals } from "../insights/dashboard-types";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_STORAGE_KEY,
  themeCss,
  type ThemePreference,
} from "../charts/themes";
import { REPORT_SCRIPT, REPORT_STYLES } from "./report-assets.generated";

const INLINE_SCRIPT_END = /<\/script/gi;
const INLINE_STYLE_END = /<\/style/gi;

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function serializePayload(
  data: Datasets | null,
  repository: string,
  ref: string,
  theme: ThemePreference,
  signals?: DashboardSignals,
  signalsUnavailable?: true,
): string {
  const json = JSON.stringify({
    data,
    repository,
    ref,
    theme,
    signals,
    signalsUnavailable,
  });
  return json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** Applies the viewer's saved theme before the first paint. */
const THEME_BOOT_SCRIPT = `try {
  const saved = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
  const root = document.documentElement;
  if (saved === "system") delete root.dataset.theme;
  else if (saved === "light" || saved === "dark") root.dataset.theme = saved;
} catch {}`;

function inlineScript(source: string): string {
  return source.replace(INLINE_SCRIPT_END, "<\\/script");
}

function inlineStyle(source: string): string {
  return source.replace(INLINE_STYLE_END, "<\\/style");
}

export function renderHtml(
  data: Datasets | null,
  repository: string,
  ref: string,
  theme: ThemePreference = DEFAULT_THEME_PREFERENCE,
  signals?: DashboardSignals,
  signalsUnavailable?: true,
): string {
  const heading = ref === "" ? repository : `${repository} @ ${ref}`;
  const payload = serializePayload(
    data,
    repository,
    ref,
    theme,
    signals,
    signalsUnavailable,
  );
  return [
    "<!doctype html>",
    theme === "system"
      ? '<html lang="en">'
      : `<html lang="en" data-theme="${theme}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtmlText(heading)} · Aegeus</title>`,
    `<script>${inlineScript(THEME_BOOT_SCRIPT)}</script>`,
    `<style>${inlineStyle(themeCss())}\n${inlineStyle(REPORT_STYLES)}</style>`,
    "</head>",
    "<body>",
    '<div id="app"></div>',
    `<script type="application/json" id="aegeus-data">${payload}</script>`,
    `<script type="module">${inlineScript(REPORT_SCRIPT)}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
