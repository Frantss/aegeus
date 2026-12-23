import type { Datasets, Series } from "../analysis/datasets";
import type { ContributorAliases } from "../charts/contributor-colors";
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
  contributorAliases?: readonly ContributorAliases[];
}

export interface DashboardPayload {
  data: Datasets;
  contributorAliases?: readonly ContributorAliases[];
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
      ...(isContributorAliases(parsed["contributorAliases"])
        ? { contributorAliases: parsed["contributorAliases"] }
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

function isContributorAliases(value: unknown): value is ContributorAliases[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry["name"] === "string" &&
        Array.isArray(entry["aliases"]) &&
        entry["aliases"].every((alias: unknown) => typeof alias === "string"),
    )
  );
}

export function parseDashboardPayload(value: unknown): DashboardPayload | null {
  if (!isRecord(value) || !isDatasets(value["data"])) return null;
  return {
    data: value["data"],
    ...(isContributorAliases(value["contributorAliases"])
      ? { contributorAliases: value["contributorAliases"] }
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
