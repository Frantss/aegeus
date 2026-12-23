import type {
  DashboardExtension,
  DashboardCapabilities,
  RepositoryReport,
} from "../analysis/dashboard-contracts";
import type { Datasets, Series } from "../analysis/datasets";
import type { ContributorAliases } from "../charts/contributor-colors";
import {
  DEFAULT_THEME_PREFERENCE,
  isThemePreference,
  type ThemePreference,
} from "../charts";

export interface BootPayload extends DashboardExtension {
  data: Datasets | null;
  repository: string;
  ref: string;
  theme: ThemePreference;
  contributorAliases?: readonly ContributorAliases[];
}

export interface DashboardPayload extends DashboardExtension {
  data: Datasets;
  contributorAliases?: readonly ContributorAliases[];
}

type BootResult =
  | { ok: true; payload: BootPayload }
  | { ok: false; message: string };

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
      ...parseExtension(parsed, data as Datasets | null),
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
    ...parseExtension(value, value["data"]),
    data: value["data"],
    ...(isContributorAliases(value["contributorAliases"])
      ? { contributorAliases: value["contributorAliases"] }
      : {}),
  };
}

function isCapability(
  value: unknown,
  validate: (data: unknown) => boolean,
): boolean {
  return (
    isRecord(value) &&
    ((value["status"] === "unavailable" &&
      typeof value["reason"] === "string") ||
      (value["status"] === "available" && validate(value["data"])))
  );
}
const count = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const text = (value: unknown) => typeof value === "string";
const array = (value: unknown, check: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(check);
const dayUtc = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const time = Date.parse(value + "T00:00:00Z");
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
};
const timestampUtc = (value: unknown): value is string => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z?$/.test(value)
  )
    return false;
  const time = Date.parse(value.endsWith("Z") ? value : value + "Z");
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
  );
};
const monthUtc = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const ordered = <T>(items: readonly T[], key: (item: T) => string) =>
  items.every(
    (item, index) => index === 0 || key(items[index - 1]!) < key(item),
  );

const capabilityChecks: Record<string, (data: unknown) => boolean> = {
  activity: (data) =>
    isRecord(data) &&
    timestampUtc(data["observationStartUtc"]) &&
    timestampUtc(data["observationEndUtc"]) &&
    data["observationStartUtc"].slice(0, 19) <=
      data["observationEndUtc"].slice(0, 19) &&
    isRecord(data["policy"]) &&
    ["reachable", "first-parent"].includes(
      String(data["policy"]["traversal"]),
    ) &&
    ["include", "exclude"].includes(String(data["policy"]["merges"])) &&
    ["author", "committer"].includes(String(data["policy"]["identity"])) &&
    ["include", "exclude"].includes(String(data["policy"]["bots"])) &&
    text(data["policy"]["botRule"]) &&
    (data["policy"]["excludedAfterAnchor"] === undefined ||
      count(data["policy"]["excludedAfterAnchor"])) &&
    array(
      data["contributors"],
      (c) =>
        isRecord(c) &&
        text(c["id"]) &&
        text(c["name"]) &&
        array(
          c["days"],
          (d) =>
            isRecord(d) &&
            dayUtc(d["dayUtc"]) &&
            d["dayUtc"] >= String(data["observationStartUtc"]).slice(0, 10) &&
            d["dayUtc"] <= String(data["observationEndUtc"]).slice(0, 10) &&
            count(d["commits"]),
        ) &&
        ordered(c["days"] as { dayUtc: string }[], (d) => d.dayUtc),
    ),
  monthlyChanges: (data) =>
    isRecord(data) &&
    text(data["renamePolicy"]) &&
    text(data["binaryPolicy"]) &&
    array(
      data["months"],
      (m) =>
        isRecord(m) &&
        monthUtc(m["monthUtc"]) &&
        (m["addedLines"] === null || count(m["addedLines"])) &&
        (m["deletedLines"] === null || count(m["deletedLines"])),
    ) &&
    ordered(data["months"] as { monthUtc: string }[], (m) => m.monthUtc),
  categoryOrigins: (data) =>
    array(
      data,
      (group) =>
        isRecord(group) &&
        ["extension", "directory", "language", "author"].includes(
          String(group["kind"]),
        ) &&
        array(
          group["categories"],
          (c) => isRecord(c) && text(c["label"]) && isSurvival(c["histories"]),
        ),
    ),
  releases: (data) =>
    array(
      data,
      (r) =>
        isRecord(r) &&
        text(r["name"]) &&
        text(r["commit"]) &&
        timestampUtc(r["commitTimeUtc"]) &&
        (r["tagTimeUtc"] === null || timestampUtc(r["tagTimeUtc"])),
    ),
};
function parseCapabilities(value: unknown): DashboardCapabilities | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(capabilityChecks).flatMap(([key, check]) =>
    value[key] === undefined
      ? []
      : [
          [
            key,
            isCapability(value[key], check)
              ? value[key]
              : { status: "unavailable", reason: "Invalid capability data" },
          ],
        ],
  );
  return entries.length
    ? (Object.fromEntries(entries) as DashboardCapabilities)
    : undefined;
}
function isRepository(
  value: unknown,
  validatedData?: Datasets | null,
): value is RepositoryReport {
  if (
    !isRecord(value) ||
    !text(value["id"]) ||
    !value["id"] ||
    !text(value["label"]) ||
    (value["data"] !== validatedData && !isDatasets(value["data"])) ||
    !isRecord(value["selection"])
  )
    return false;
  const s = value["selection"];
  return (
    text(s["ref"]) &&
    count(s["intervalSeconds"]) &&
    array(s["include"], text) &&
    array(s["exclude"], text) &&
    typeof s["allFiles"] === "boolean" &&
    typeof s["ignoreWhitespace"] === "boolean" &&
    (typeof s["shallow"] === "boolean" || s["shallow"] === null)
  );
}
function parseExtension(
  value: Record<string, unknown>,
  data: Datasets | null,
): DashboardExtension {
  const capabilities = parseCapabilities(value["capabilities"]);
  const raw = value["repositories"];
  if (!Array.isArray(raw) || raw.length === 0 || data === null)
    return capabilities === undefined ? {} : { capabilities };
  const primary = raw[0];
  const repositories =
    isRecord(primary) &&
    primary["data"] === "primary" &&
    primary["capabilities"] === undefined
      ? [
          {
            ...primary,
            data,
            ...(capabilities === undefined ? {} : { capabilities }),
          },
          ...raw.slice(1),
        ]
      : raw;
  const validRepositories =
    isRecord(repositories[0]) &&
    repositories[0]["id"] === "primary" &&
    repositories.every((entry) => isRepository(entry, data)) &&
    new Set(repositories.map((entry) => entry.id)).size === repositories.length;
  return {
    ...(capabilities === undefined ? {} : { capabilities }),
    ...(validRepositories
      ? {
          repositories: repositories.map((entry) => ({
            ...entry,
            ...(entry.capabilities === undefined
              ? {}
              : {
                  capabilities:
                    entry.capabilities === capabilities
                      ? capabilities
                      : parseCapabilities(entry.capabilities),
                }),
          })) as RepositoryReport[],
        }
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
    ts.every(timestampUtc) &&
    ts.every((entry, index) => index === 0 || ts[index - 1] <= entry) &&
    Array.isArray(labels) &&
    y.length === labels.length &&
    y.every((row) => row.length === ts.length) &&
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
