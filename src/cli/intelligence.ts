import type { InsightRunReport, ModuleReportItem } from "../insights/contracts";
import { abortError, throwIfAborted } from "./repository";

type ObjectRecord = Record<string, unknown>;

export function serializeJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export async function resolveRepositoryRoot(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal !== undefined) throwIfAborted(signal);
  const child = Bun.spawn(
    ["git", "--no-pager", "-C", path, "rev-parse", "--show-toplevel"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const abort = () => child.kill("SIGKILL");
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (signal?.aborted) throw abortError(signal);
    if (exitCode !== 0) {
      throw new Error(
        `git rev-parse --show-toplevel failed: ${stderr.trim() || "unknown error"}`,
      );
    }
    const root = stdout.trim();
    if (root === "") throw new Error("Could not resolve repository root");
    return root;
  } finally {
    signal?.removeEventListener("abort", abort);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

function asRecord(value: unknown): ObjectRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as ObjectRecord)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function firstString(
  record: ObjectRecord,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function firstNumber(
  record: ObjectRecord,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const value = asNumber(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function formatPercent(value: number): string {
  const percent = Math.round(value * 1000) / 10;
  return `${percent}%`;
}

function formatSignedPercent(value: number): string {
  const percent = Math.round(value * 1000) / 10;
  return `${percent > 0 ? "+" : ""}${percent}%`;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatLines(value: number): string {
  return `${formatNumber(value)} ${value === 1 ? "line" : "lines"}`;
}

function ownerName(value: unknown): string {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  if (record === undefined) return "Unknown";
  return (
    firstString(record, "displayName", "name", "author", "label") ?? "Unknown"
  );
}

function moduleName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  if (record === undefined) return undefined;
  return firstString(record, "name", "id");
}

function targetName(record: ObjectRecord): string {
  const path = firstString(record, "path", "file", "targetPath");
  if (path !== undefined) return path;
  const module = moduleName(record["module"]);
  if (module !== undefined) return module;
  return (
    firstString(record, "moduleName", "name", "module", "author", "seed") ?? "?"
  );
}

function formatModules(report: InsightRunReport<ModuleReportItem>): string {
  const lines: string[] = [];
  for (const item of report.items) {
    const files = Array.isArray(item.files) ? item.files : [];
    if (files.length === 0) continue;
    if (lines.length > 0) lines.push("");
    lines.push(item.name);
    for (const file of files) lines.push(`  ${file}`);
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

function formatCoverage(record: ObjectRecord): string | undefined {
  const coverage = asRecord(record["coverage"]);
  const direct = firstString(record, "coverage", "owners");
  if (direct !== undefined) return direct;
  const values: Array<number | undefined> = [
    firstNumber(record, "coverage50", "coverage_50"),
    firstNumber(record, "coverage80", "coverage_80"),
    firstNumber(record, "coverage90", "coverage_90"),
  ];
  if (
    coverage !== undefined &&
    values.every((value): boolean => value === undefined)
  ) {
    for (let index = 0; index < values.length; index++) {
      values[index] =
        firstNumber(
          coverage,
          `${[50, 80, 90][index]}`,
          `t${[50, 80, 90][index]}`,
        ) ?? asNumber(coverage[[0.5, 0.8, 0.9][index]!]);
    }
  }
  if (values.every((value): boolean => value === undefined)) return undefined;
  return `50/80/90: ${values.map((value) => (value === undefined ? "-" : formatNumber(value))).join("/")}`;
}

function formatOwnershipItem(action: string, record: ObjectRecord): string {
  const target = targetName(record);
  const parts: string[] = [target];
  const ownerValue =
    record["owner"] ??
    record["topOwner"] ??
    record["author"] ??
    record["reviewer"];
  const owner = ownerValue === undefined ? undefined : ownerName(ownerValue);
  if (owner !== undefined) parts.push(owner);

  switch (action) {
    case "ownership-concentration": {
      const share = firstNumber(record, "share", "topShare");
      const lines = firstNumber(record, "lines", "ownerLines", "topOwnerLines");
      if (share !== undefined) parts.push(formatPercent(share));
      if (lines !== undefined) parts.push(formatLines(lines));
      break;
    }
    case "redundancy": {
      const coverage = formatCoverage(record);
      if (coverage !== undefined) parts.push(coverage);
      const lines = firstNumber(record, "lines");
      if (lines !== undefined) parts.push(formatLines(lines));
      break;
    }
    case "inactive-ownership": {
      const repoShare = firstNumber(
        record,
        "repoInactiveShare",
        "repoInactive",
      );
      const groupShare = firstNumber(
        record,
        "groupInactiveShare",
        "groupInactive",
      );
      if (repoShare !== undefined) {
        parts.push(`repo inactive ${formatPercent(repoShare)}`);
      }
      if (groupShare !== undefined) {
        parts.push(`group inactive ${formatPercent(groupShare)}`);
      }
      break;
    }
    case "active-hotspots": {
      const weight = firstNumber(
        record,
        "recencyWeight",
        "recencyWeightH",
        "weight",
      );
      const recent = firstNumber(record, "recentTouches90", "recentTouches");
      const merges = firstNumber(record, "mergeTouches");
      if (weight !== undefined) parts.push(`weight ${formatNumber(weight)}`);
      if (recent !== undefined) parts.push(`recent ${formatNumber(recent)}`);
      if (merges !== undefined) parts.push(`merges ${formatNumber(merges)}`);
      break;
    }
    case "hotspot-drift": {
      const delta = firstNumber(record, "delta");
      const recent = firstNumber(record, "recent180", "recent");
      const prior = firstNumber(record, "prior180", "prior");
      const trend = firstString(record, "trend", "kind", "status");
      if (trend !== undefined) parts.push(trend);
      if (recent !== undefined) parts.push(`recent ${formatNumber(recent)}`);
      if (prior !== undefined) parts.push(`prior ${formatNumber(prior)}`);
      if (delta !== undefined) {
        parts.push(`delta ${delta > 0 ? "+" : ""}${formatNumber(delta)}`);
      }
      break;
    }
    case "maintenance-exposure": {
      const exposure = firstNumber(record, "exposure");
      if (exposure !== undefined) {
        parts.push(`exposure ${formatNumber(exposure)}`);
      }
      const lines = firstNumber(record, "topOwnerLines", "ownerLines");
      if (lines !== undefined) parts.push(formatLines(lines));
      break;
    }
    default:
      break;
  }

  if (parts.length === 1) return fallbackLine(record);
  return parts.join("\t");
}

function formatModuleCoupling(record: ObjectRecord): string {
  const source = moduleName(record["source"]) ?? "?";
  const target = moduleName(record["target"]) ?? "?";
  const confidence = firstNumber(record, "confidence");
  const reverse = firstNumber(record, "reverseConfidence");
  const joint = firstNumber(record, "joint");
  const parts = [`${source} -> ${target}`];
  if (confidence !== undefined) parts.push(formatPercent(confidence));
  if (reverse !== undefined) {
    parts.push(`reverse ${formatPercent(reverse)}`);
  }
  if (joint !== undefined) parts.push(`joint ${formatNumber(joint)}`);
  return parts.join("\t");
}

function formatCouplingEvolution(record: ObjectRecord): string {
  const source = moduleName(record["source"]) ?? "?";
  const target = moduleName(record["target"]) ?? "?";
  const recent = asRecord(record["recent"]);
  const prior = asRecord(record["prior"]);
  const recentConfidence =
    recent === undefined ? undefined : asNumber(recent["confidence"]);
  const priorConfidence =
    prior === undefined ? undefined : asNumber(prior["confidence"]);
  const delta = asNumber(record["deltaConfidence"]);
  const flagged = record["flagged"] === true;
  const parts = [`${source} -> ${target}`];
  parts.push(
    `recent ${recentConfidence === undefined ? "-" : formatPercent(recentConfidence)}`,
  );
  parts.push(
    `prior ${priorConfidence === undefined ? "-" : formatPercent(priorConfidence)}`,
  );
  if (delta !== undefined) parts.push(`delta ${formatSignedPercent(delta)}`);
  if (flagged) parts.push("flagged");
  return parts.join("\t");
}

function formatChangeAmplification(record: ObjectRecord): string {
  const target = targetName(record);
  const parts = [target];
  const amplification = firstNumber(record, "amplification");
  const median = firstNumber(record, "median");
  const touches = firstNumber(record, "touches");
  if (amplification !== undefined) {
    parts.push(`amplification ${formatNumber(amplification)}`);
  }
  if (median !== undefined) parts.push(`median ${formatNumber(median)}`);
  if (touches !== undefined) parts.push(`touches ${formatNumber(touches)}`);
  return parts.join("\t");
}

function formatRelatedFiles(record: ObjectRecord): string {
  const path = firstString(record, "path") ?? "?";
  const parts = [path];
  const confidence = firstNumber(record, "confidence");
  const reverse = firstNumber(record, "reverseConfidence");
  const joint = firstNumber(record, "joint");
  const jaccard = firstNumber(record, "jaccard");
  if (confidence !== undefined) parts.push(formatPercent(confidence));
  if (reverse !== undefined) {
    parts.push(`reverse ${formatPercent(reverse)}`);
  }
  if (joint !== undefined) parts.push(`joint ${formatNumber(joint)}`);
  if (jaccard !== undefined) parts.push(`jaccard ${formatNumber(jaccard)}`);
  if (record["presentAtAnchor"] === false) parts.push("absent at anchor");
  return parts.join("\t");
}

function formatOmissions(record: ObjectRecord): string {
  const path = firstString(record, "path") ?? "?";
  const seed = firstString(record, "seed");
  const parts = [path];
  if (seed !== undefined) parts.push(`from ${seed}`);
  const confidence = firstNumber(record, "confidence");
  const joint = firstNumber(record, "joint");
  if (confidence !== undefined) parts.push(formatPercent(confidence));
  if (joint !== undefined) parts.push(`joint ${formatNumber(joint)}`);
  if (record["flagged"] === true) parts.push("flagged");
  return parts.join("\t");
}

function formatReviewerSuggestions(record: ObjectRecord): string {
  const author = firstString(record, "author", "name") ?? "?";
  const parts = [author];
  const score = firstNumber(record, "reviewerScore", "score");
  const ownerScore = firstNumber(record, "ownerScore");
  const activityScore = firstNumber(record, "activityScore");
  if (score !== undefined) parts.push(`score ${formatNumber(score)}`);
  if (ownerScore !== undefined) {
    parts.push(`owner ${formatNumber(ownerScore)}`);
  }
  if (activityScore !== undefined) {
    parts.push(`activity ${formatNumber(activityScore)}`);
  }
  const touched = record["touchedFiles"];
  if (Array.isArray(touched) && touched.length > 0) {
    parts.push(`touches ${touched.join(", ")}`);
  }
  return parts.join("\t");
}

function fallbackLine(record: ObjectRecord): string {
  const entries: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (value === null || typeof value !== "object") {
      entries.push(`${key}=${String(value)}`);
    }
  }
  return entries.length > 0 ? entries.join(" ") : targetName(record);
}

function formatInsightItem(action: string, item: unknown): string {
  const record = asRecord(item);
  if (record === undefined) return String(item);
  switch (action) {
    case "ownership-concentration":
    case "redundancy":
    case "inactive-ownership":
    case "active-hotspots":
    case "hotspot-drift":
    case "maintenance-exposure":
      return formatOwnershipItem(action, record);
    case "module-coupling":
      return formatModuleCoupling(record);
    case "coupling-evolution":
      return formatCouplingEvolution(record);
    case "change-amplification":
      return formatChangeAmplification(record);
    case "related-files":
      return formatRelatedFiles(record);
    case "unexpected-omissions":
      return formatOmissions(record);
    case "reviewer-suggestions":
      return formatReviewerSuggestions(record);
    default:
      return fallbackLine(record);
  }
}

export function formatInspectReport(report: InsightRunReport<unknown>): string {
  if (report.action === "modules") {
    return formatModules(report as InsightRunReport<ModuleReportItem>);
  }
  const lines = report.items.map((item) =>
    formatInsightItem(report.action, item),
  );
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

export function formatInsightCoverage(
  report: InsightRunReport<unknown>,
  by?: "file" | "module",
): string {
  if (report.action === "modules") return "";
  const { anchorOid, eventCoverage, anchorSkew } = report.provenance;
  const lines = [
    `Anchor: ${anchorOid}; first-parent touch events: ${eventCoverage.touchEventCount}; merge commits: ${eventCoverage.mergeCommits}`,
  ];
  if (
    [
      "module-coupling",
      "coupling-evolution",
      "change-amplification",
      "related-files",
      "unexpected-omissions",
      "reviewer-suggestions",
    ].includes(report.action)
  ) {
    lines.push(
      `Co-change events: ${eventCoverage.cochangeEventCount}; merges excluded; oversized commits excluded: ${eventCoverage.oversizedCommits}`,
    );
  }
  if (report.ownership.status === "collected") {
    const coverage = report.ownership.coverage;
    lines.push(
      `Blame rows: ${coverage.blameRowsReused} reused, ${coverage.blameRowsFallback} fallback; missing files: ${coverage.missingFiles.length}; unknown lines: ${coverage.unknownLines}`,
    );
  }
  if (anchorSkew.commitCount > 0) {
    lines.push(
      `Clock skew: ${anchorSkew.commitCount} commits after anchor; ages clamped to zero`,
    );
  }
  if (
    [
      "ownership-concentration",
      "redundancy",
      "inactive-ownership",
      "maintenance-exposure",
      "module-coupling",
      "coupling-evolution",
    ].includes(report.action) ||
    (report.action === "change-amplification" && by === "module")
  ) {
    lines.push(
      `Module membership: ${report.provenance.membershipMode}; source: ${report.provenance.topologySource}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
