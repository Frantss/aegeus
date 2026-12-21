import type { Datasets } from "../analysis/datasets";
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
): string {
  const json = JSON.stringify({ data, repository, ref });
  return json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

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
): string {
  const heading = ref === "" ? repository : `${repository} @ ${ref}`;
  const payload = serializePayload(data, repository, ref);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Git of Theseus — ${escapeHtmlText(heading)}</title>`,
    `<style>${inlineStyle(REPORT_STYLES)}</style>`,
    "</head>",
    "<body>",
    '<div id="app"></div>',
    `<script type="application/json" id="theseus-data">${payload}</script>`,
    `<script type="module">${inlineScript(REPORT_SCRIPT)}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
