import { isAbsolute } from "node:path";
import type { DashboardExtension } from "../analysis/dashboard-contracts";
import type { Datasets } from "../analysis/datasets";
import type { ContributorAliases } from "../charts/contributor-colors";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_STORAGE_KEY,
  themeCss,
  type ThemePreference,
} from "../charts/themes";
import { REPORT_SCRIPT, REPORT_STYLES } from "./report-assets.generated";

const EMAIL =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi;

export function sanitizeReport<T>(value: T): T {
  const emails = new Map<string, string>();
  const clean = (text: string): string => {
    if (text !== "/" && isAbsolute(text)) return "[redacted path]";
    return text.replace(EMAIL, (email) => {
      const identity = email.toLowerCase();
      let label = emails.get(identity);
      if (label === undefined) {
        label = `[email-${emails.size + 1}]`;
        emails.set(identity, label);
      }
      return label;
    });
  };
  const visit = (item: unknown): unknown => {
    if (typeof item === "string") return clean(item);
    if (Array.isArray(item)) {
      let copy: unknown[] | undefined;
      for (let index = 0; index < item.length; index++) {
        const child = visit(item[index]);
        if (copy !== undefined) copy[index] = child;
        else if (child !== item[index]) {
          copy = item.slice();
          copy[index] = child;
        }
      }
      return copy ?? item;
    }
    if (item !== null && typeof item === "object") {
      const entries = Object.entries(item);
      let changed = false;
      for (let index = 0; index < entries.length; index++) {
        const [key, original] = entries[index]!;
        const safeKey = clean(key);
        const child = visit(original);
        if (safeKey !== key || child !== original) {
          entries[index] = [safeKey, child];
          changed = true;
        }
      }
      return changed ? Object.fromEntries(entries) : item;
    }
    return item;
  };
  return visit(value) as T;
}

export function compactDashboard(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const report = value as Record<string, unknown>;
  const repositories = report["repositories"];
  if (!Array.isArray(repositories) || repositories.length === 0) return value;
  const first = repositories[0];
  if (
    first === null ||
    typeof first !== "object" ||
    first.id !== "primary" ||
    first.data !== report["data"] ||
    first.capabilities !== report["capabilities"]
  )
    return value;
  const { data: _data, capabilities: _capabilities, ...metadata } = first;
  return {
    ...report,
    repositories: [{ ...metadata, data: "primary" }, ...repositories.slice(1)],
  };
}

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
  contributorAliases?: readonly ContributorAliases[],
  extension?: DashboardExtension,
): string {
  const json = JSON.stringify(
    sanitizeReport(
      compactDashboard({
        data,
        repository,
        ref,
        theme,
        contributorAliases,
        ...extension,
      }),
    ),
  );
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
  contributorAliases?: readonly ContributorAliases[],
  extension?: DashboardExtension,
): string {
  const heading = sanitizeReport(
    ref === "" ? repository : `${repository} @ ${ref}`,
  );
  const payload = serializePayload(
    data,
    repository,
    ref,
    theme,
    contributorAliases,
    extension,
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
