import type { Datasets, Series } from "../analysis/datasets";
import type { DashboardSignals } from "../insights/dashboard-types";
import {
  DEFAULT_THEME_PREFERENCE,
  isThemePreference,
  type ThemePreference,
} from "../charts";

export interface BootPayload {
  data: Datasets | null;
  repository: string;
  ref: string;
  theme: ThemePreference;
  signals?: DashboardSignals;
  signalsUnavailable?: true;
}

export interface DashboardPayload {
  data: Datasets;
  signals?: DashboardSignals;
  signalsUnavailable?: true;
}

type BootResult =
  { ok: true; payload: BootPayload } | { ok: false; message: string };

export function parseBootPayload(raw: string | null): BootResult {
  if (raw === null || raw.trim() === "") {
    return {
      ok: false,
      message: "This page has no embedded report data.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      message: "The embedded report data is not valid JSON.",
    };
  }
  if (!isRecord(parsed) || !("data" in parsed)) {
    return {
      ok: false,
      message: "The embedded report data is missing required fields.",
    };
  }
  const data = parsed["data"];
  if (data !== null && !isDatasets(data)) {
    return {
      ok: false,
      message: "The embedded report data has an unexpected shape.",
    };
  }
  const repository = parsed["repository"];
  const ref = parsed["ref"];
  const theme = parsed["theme"];
  return {
    ok: true,
    payload: {
      data: data as Datasets | null,
      repository: typeof repository === "string" ? repository : "",
      ref: typeof ref === "string" ? ref : "",
      theme: isThemePreference(theme) ? theme : DEFAULT_THEME_PREFERENCE,
      ...(isDashboardSignals(parsed["signals"])
        ? { signals: parsed["signals"] }
        : {}),
      ...(parsed["signalsUnavailable"] === true
        ? { signalsUnavailable: true as const }
        : {}),
    },
  };
}

const SERIES_KEYS: readonly Exclude<keyof Datasets, "survival">[] = [
  "authors",
  "cohorts",
  "domains",
  "dirs",
  "exts",
];

export function isDatasets(value: unknown): value is Datasets {
  if (!isRecord(value)) return false;
  for (const key of SERIES_KEYS) {
    if (!isSeries(value[key])) return false;
  }
  return isSurvival(value["survival"]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const id = (value: unknown): boolean =>
  value === null || typeof value === "string";
const counts = (value: unknown): boolean =>
  isRecord(value) && finite(value["prior"]) && finite(value["recent"]);
const activityRows = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (row) =>
      isRecord(row) &&
      id(row["id"]) &&
      typeof row["name"] === "string" &&
      counts(row["all"]) &&
      counts(row["withoutGenerated"]),
  );
const relationships = (value: unknown): boolean =>
  isRecord(value) &&
  Array.isArray(value["nodes"]) &&
  value["nodes"].every(
    (node: unknown) =>
      isRecord(node) &&
      id(node["id"]) &&
      typeof node["name"] === "string" &&
      finite(node["touches"]),
  ) &&
  Array.isArray(value["edges"]) &&
  value["edges"].every(
    (edge: unknown) =>
      isRecord(edge) &&
      id(edge["first"]) &&
      id(edge["second"]) &&
      finite(edge["joint"]),
  );

export function isDashboardSignals(value: unknown): value is DashboardSignals {
  if (
    !isRecord(value) ||
    value["version"] !== 1 ||
    !isRecord(value["anchor"]) ||
    typeof value["anchor"]["oid"] !== "string" ||
    !finite(value["anchor"]["committedAt"]) ||
    !finite(value["activityWindowMs"]) ||
    !finite(value["minimumJoint"]) ||
    !finite(value["maxCommitFiles"])
  )
    return false;
  const coverage = value["coverage"];
  if (
    !isRecord(coverage) ||
    !finite(coverage["selectedFiles"]) ||
    !isRecord(coverage["events"]) ||
    !isRecord(coverage["ownership"])
  )
    return false;
  const events = coverage["events"];
  if (
    ![
      "totalCommits",
      "mergeCommits",
      "emptyCommits",
      "oversizedCommits",
      "touchEventCount",
      "cochangeEventCount",
      "maxCommitFiles",
    ].every((key) => finite(events[key]))
  )
    return false;
  const ownerCoverage = coverage["ownership"];
  if (
    !finite(ownerCoverage["blameRowsReused"]) ||
    !finite(ownerCoverage["blameRowsFallback"]) ||
    !strings(ownerCoverage["missingFiles"]) ||
    !finite(ownerCoverage["unknownLines"]) ||
    typeof ownerCoverage["ignoreWhitespace"] !== "boolean"
  )
    return false;
  if (
    !Array.isArray(value["ownership"]) ||
    !value["ownership"].every((row: unknown) => {
      if (
        !isRecord(row) ||
        !isRecord(row["module"]) ||
        !id(row["module"]["id"]) ||
        typeof row["module"]["name"] !== "string" ||
        !finite(row["module"]["fileCount"]) ||
        !finite(row["totalLines"]) ||
        !strings(row["missingFiles"]) ||
        !finite(row["unknownLines"]) ||
        !Array.isArray(row["contributors"])
      )
        return false;
      return row["contributors"].every(
        (contributor: unknown) =>
          isRecord(contributor) &&
          typeof contributor["name"] === "string" &&
          finite(contributor["lines"]) &&
          finite(contributor["share"]) &&
          (contributor["latestModuleTouch"] === null ||
            finite(contributor["latestModuleTouch"])) &&
          typeof contributor["unknown"] === "boolean",
      );
    })
  )
    return false;
  const activity = value["activity"];
  const related = value["related"];
  return (
    isRecord(activity) &&
    activityRows(activity["files"]) &&
    activityRows(activity["modules"]) &&
    activityRows(activity["directories"]) &&
    isRecord(related) &&
    relationships(related["files"]) &&
    relationships(related["modules"])
  );
}

export function parseDashboardPayload(value: unknown): DashboardPayload | null {
  if (!isRecord(value) || !isDatasets(value["data"])) return null;
  return {
    data: value["data"],
    ...(isDashboardSignals(value["signals"])
      ? { signals: value["signals"] }
      : {}),
    ...(value["signalsUnavailable"] === true
      ? { signalsUnavailable: true as const }
      : {}),
  };
}

function isSeries(value: unknown): value is Series {
  if (!isRecord(value)) return false;
  const y = value["y"];
  const ts = value["ts"];
  const labels = value["labels"];
  return (
    Array.isArray(y) &&
    y.every(
      (row) =>
        Array.isArray(row) &&
        row.every(
          (entry) => typeof entry === "number" && Number.isFinite(entry),
        ),
    ) &&
    Array.isArray(ts) &&
    ts.every((entry) => typeof entry === "string") &&
    Array.isArray(labels) &&
    labels.every((entry) => typeof entry === "string")
  );
}

function isSurvival(value: unknown): value is Datasets["survival"] {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (history) =>
      Array.isArray(history) &&
      history.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === "number" &&
          Number.isFinite(entry[0]) &&
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1]),
      ),
  );
}

export function timelineOf(data: Datasets): string[] {
  for (const key of SERIES_KEYS) {
    const ts = data[key].ts;
    if (ts.length > 0) return ts;
  }
  return data.exts.ts;
}

const countFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return countFormatter.format(Math.round(value));
}

export function formatSigned(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.5) return "0";
  const rounded = Math.round(value);
  return rounded > 0
    ? `+${countFormatter.format(rounded)}`
    : `\u2212${countFormatter.format(-rounded)}`;
}

export function parseTimestampMs(timestamp: string): number | null {
  const normalized = /[zZ]$|[+-]\d\d:?\d\d$/.test(timestamp)
    ? timestamp
    : `${timestamp}Z`;
  const milliseconds = Date.parse(normalized);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

export function formatDate(timestamp: string | undefined): string {
  if (timestamp === undefined || timestamp === "") return "Unknown date";
  const milliseconds = parseTimestampMs(timestamp);
  return milliseconds === null
    ? timestamp
    : dateFormatter.format(new Date(milliseconds));
}
