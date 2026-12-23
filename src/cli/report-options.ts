import { UsageError } from "@argix/parse";
import type { Parsed, DatasetKey } from "./definition";

const DEFAULT_HTML_OUTPUT = "aegeus.html";
const DEFAULT_PNG_DIRECTORY = "aegeus-charts";
const DEFAULT_PNG_CHART = "cohorts";

type ReportInput = Extract<Parsed, { command: "report" }>;
function invalid(message: string): never {
  throw new UsageError([{ severity: "error", code: "usage", message }]);
}
export function resolveReportOptions(
  data: Pick<ReportInput, "output" | "format" | "chart">,
): { output: string; format: "png" | "html"; chart?: DatasetKey } {
  const { output: rawOutput, format: rawFormat, chart } = data;
  const isPngPath = rawOutput !== undefined && /\.png$/i.test(rawOutput);
  const isHtmlPath = rawOutput !== undefined && /\.html?$/i.test(rawOutput);
  const format = rawFormat ?? (isPngPath ? "png" : "html");
  if (format === "html") {
    if (chart !== undefined)
      invalid("option '--chart' needs PNG output; add --format png");
    if (isPngPath)
      invalid(`output '${rawOutput}' is a PNG file; add --format png`);
    if (rawOutput !== undefined && /[\\/]$/.test(rawOutput))
      invalid(`output '${rawOutput}' is a directory; pass an HTML file path`);
    return { output: rawOutput ?? DEFAULT_HTML_OUTPUT, format };
  }
  if (isHtmlPath)
    invalid(`output '${rawOutput}' is an HTML file; use --format html`);
  if (isPngPath)
    return { output: rawOutput, format, chart: chart ?? DEFAULT_PNG_CHART };
  return {
    output: rawOutput ?? DEFAULT_PNG_DIRECTORY,
    format,
    ...(chart === undefined ? {} : { chart }),
  };
}
