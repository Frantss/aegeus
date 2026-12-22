import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as v from "valibot";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  INSIGHT_IDS,
  type IntelligenceConfig,
} from "../insights/contracts";

const DEFAULT_PATH = ".";
const DEFAULT_REF = "HEAD";
const DEFAULT_INTERVAL = 604800;
const DEFAULT_WORKERS = 2;
const MIN_WORKERS = 1;
const MAX_WORKERS = 64;
const DEFAULT_PORT = 7272;
const MIN_PORT = 1;
const MAX_PORT = 65535;
const DEFAULT_HTML_OUTPUT = "aegeus.html";
const DEFAULT_PNG_DIRECTORY = "aegeus-charts";
const DEFAULT_PNG_CHART = "cohorts";
const TRY_HELP = "Try 'aegeus --help'.";

export const DATASET_KEYS = [
  "authors",
  "cohorts",
  "domains",
  "dirs",
  "exts",
  "survival",
] as const;

export type DatasetKey = (typeof DATASET_KEYS)[number];
export type ReportFormat = "html" | "png";
export const INSPECT_INSIGHT_ACTIONS = ["modules", ...INSIGHT_IDS] as const;
export type InspectInsightAction = (typeof INSPECT_INSIGHT_ACTIONS)[number];

export const USAGE = `Usage: aegeus [command] [path] [options]
       aegeus inspect hotspots [repo] [options]
       aegeus inspect coupling <repo-relative-file> [repo] [options]
       aegeus inspect modules [repo] [options]
       aegeus inspect <insight> [repo] [options]

Commands:
  analyze   Analyze the history of a Git repository (default)
  serve     Analyze and serve a live dashboard
  report    Write an HTML report or PNG charts
  inspect   Inspect hotspots, coupling, modules, or repository insights

Analysis options:
  --ref <ref>            Reference to analyze (default: HEAD)
  --database <path>      SQLite database path (default: user cache)
  --no-cache             Use an in-memory database
  --interval <duration>  Bucket size in seconds or with s, m, h, d, w (default: 604800)
  --include <path>       Include a path (repeatable)
  --exclude <path>       Exclude a path (repeatable)
  --ignore-whitespace    Ignore whitespace changes
  --workers <count>      Parallel workers, ${MIN_WORKERS}-${MAX_WORKERS} (default: ${DEFAULT_WORKERS})
  --all-files            Include all files
  -q, --quiet            Suppress progress output

Analyze options:
  -o, --output <dir>     Export datasets as JSON files to a directory

Report options:
  -o, --output <path>    Output file or directory (default: ${DEFAULT_HTML_OUTPUT})
  --format <format>      Output format: html or png
  --chart <name>         PNG chart: authors, cohorts, domains, dirs, exts, survival

Serve options:
  --port <port>          Port to listen on, ${MIN_PORT}-${MAX_PORT} (default: ${DEFAULT_PORT})
  --open, --no-open      Open the dashboard in a browser (default: open)
  --watch, --no-watch    Re-analyze when the repository changes (default: watch)

Inspect options:
  --limit <count>        Maximum number of results
  --json                 Print results as JSON
  --by <file|module>     Result grouping for insights that support it
  --staged               Check staged changes (unexpected-omissions, reviewer-suggestions)
  --worktree             Check worktree changes (unexpected-omissions, reviewer-suggestions)
  --base <ref>           Check changes from merge-base with <ref> to --ref
  --owner-threshold <n>  Minimum top owner share, 0-1 (default: 0.8)
  --min-lines <count>    Minimum lines for ownership insights (default: 20)
  --inactivity-window <d> Inactivity window, e.g. 180d (default: 180d)
  --activity-window <d>  Activity window, e.g. 90d (default: 90d)
  --half-life <d>        Recency half-life, e.g. 180d (default: 180d)
  --drift-window <d>     Hotspot drift window, e.g. 180d (default: 180d)
  --min-joint <count>    Minimum joint commit support (default: 5)
  --max-commit-files <count> Maximum files per co-change commit (default: 50)
  --min-window-touches <count> Minimum touches per drift window (default: 3)
  --min-coupling-delta <n> Minimum confidence change, 0-1 (default: 0.1)
  --min-omission-confidence <n> Minimum omission confidence, 0-1 (default: 0.5)

Inspect insights:
  ownership-concentration, redundancy, inactive-ownership, active-hotspots, hotspot-drift, maintenance-exposure, module-coupling, coupling-evolution, change-amplification, related-files, unexpected-omissions, reviewer-suggestions

  -h, --help             Show this help
  -v, --version          Show the version`;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

const workersSchema = v.pipe(
  v.number(),
  v.integer("must be a whole number"),
  v.minValue(MIN_WORKERS, `must be at least ${MIN_WORKERS}`),
  v.maxValue(MAX_WORKERS, `must be at most ${MAX_WORKERS}`),
);

const limitSchema = v.pipe(
  v.number(),
  v.integer("must be a whole number"),
  v.minValue(1, "must be at least 1"),
);

const ratioSchema = v.pipe(
  v.number(),
  v.minValue(0, "must be between 0 and 1"),
  v.maxValue(1, "must be between 0 and 1"),
);

const nonnegativeIntegerSchema = v.pipe(
  v.number(),
  v.integer("must be a whole number"),
  v.minValue(0, "must be 0 or more"),
);

const positiveIntegerSchema = v.pipe(
  v.number(),
  v.integer("must be a whole number"),
  v.minValue(1, "must be at least 1"),
);

const durationMsSchema = v.pipe(
  v.number(),
  v.integer("must be a whole number"),
  v.minValue(0, "must be 0 or more"),
);

export const IntelligenceConfigSchema = v.object({
  ownerThreshold: ratioSchema,
  minLines: nonnegativeIntegerSchema,
  inactivityWindowMs: durationMsSchema,
  activityWindowMs: durationMsSchema,
  halfLifeMs: durationMsSchema,
  driftWindowMs: durationMsSchema,
  minJoint: nonnegativeIntegerSchema,
  maxCommitFiles: positiveIntegerSchema,
  minWindowTouches: nonnegativeIntegerSchema,
  minCouplingDelta: ratioSchema,
  minOmissionConfidence: ratioSchema,
});

const historyEntries = {
  ref: v.string(),
  interval: v.pipe(
    v.number(),
    v.integer("must be a whole number of seconds"),
    v.minValue(0, "must be 0 or more"),
  ),
  include: v.array(v.string()),
  exclude: v.array(v.string()),
  ignoreWhitespace: v.boolean(),
  workers: workersSchema,
  allFiles: v.boolean(),
  quiet: v.boolean(),
};

const cacheEntries = {
  database: v.optional(v.pipe(v.string(), v.minLength(1, "must not be empty"))),
  noCache: v.boolean(),
};

const AnalyzeCommandSchema = v.object({
  command: v.literal("analyze"),
  path: v.string(),
  ...historyEntries,
  ...cacheEntries,
  output: v.optional(v.string()),
});

const ServeCommandSchema = v.object({
  command: v.literal("serve"),
  path: v.string(),
  ...historyEntries,
  ...cacheEntries,
  port: v.pipe(
    v.number(),
    v.integer("must be a whole number"),
    v.minValue(MIN_PORT, `must be at least ${MIN_PORT}`),
    v.maxValue(MAX_PORT, `must be at most ${MAX_PORT}`),
  ),
  open: v.boolean(),
  watch: v.boolean(),
});

const ReportCommandSchema = v.object({
  command: v.literal("report"),
  path: v.string(),
  ...historyEntries,
  ...cacheEntries,
  output: v.string(),
  format: v.picklist(["html", "png"]),
  chart: v.optional(v.picklist(DATASET_KEYS)),
});

const InspectCommandSchema = v.object({
  command: v.literal("inspect"),
  action: v.picklist(["hotspots", "coupling", ...INSPECT_INSIGHT_ACTIONS]),
  path: v.string(),
  ref: v.string(),
  ...cacheEntries,
  limit: v.optional(limitSchema),
  json: v.boolean(),
  quiet: v.boolean(),
  file: v.optional(v.string()),
  include: v.optional(v.array(v.string())),
  exclude: v.optional(v.array(v.string())),
  ignoreWhitespace: v.optional(v.boolean()),
  workers: v.optional(workersSchema),
  allFiles: v.optional(v.boolean()),
  staged: v.optional(v.boolean()),
  worktree: v.optional(v.boolean()),
  base: v.optional(v.pipe(v.string(), v.minLength(1, "must not be empty"))),
  by: v.optional(v.picklist(["file", "module"])),
  config: v.optional(IntelligenceConfigSchema),
});

const CommandSchema = v.variant("command", [
  v.object({ command: v.literal("help") }),
  v.object({ command: v.literal("version") }),
  AnalyzeCommandSchema,
  ServeCommandSchema,
  ReportCommandSchema,
  InspectCommandSchema,
]);

export type Command = v.InferOutput<typeof CommandSchema>;
export type AnalyzeCommand = Extract<Command, { command: "analyze" }>;
export type ServeCommand = Extract<Command, { command: "serve" }>;
export type ReportCommand = Extract<Command, { command: "report" }>;
export type InspectCommand = Extract<Command, { command: "inspect" }>;

export async function validate<TOutput>(
  schema: StandardSchemaV1<unknown, TOutput>,
  value: unknown,
): Promise<TOutput> {
  const result = await schema["~standard"].validate(value);
  if (result.issues) {
    throw new UsageError(result.issues.map(formatIssue).join("\n"));
  }
  return result.value;
}

function formatIssue(issue: StandardSchemaV1.Issue): string {
  const path = issue.path
    ?.map((segment) =>
      typeof segment === "object" ? String(segment.key) : String(segment),
    )
    .join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

type OptionKind =
  | "boolean"
  | "negated"
  | "value"
  | "list"
  | "integer"
  | "number"
  | "interval"
  | "duration";

interface OptionSpec {
  readonly key: string;
  readonly names: readonly string[];
  readonly kind: OptionKind;
}

const OPTIONS: readonly OptionSpec[] = [
  { key: "ref", names: ["--ref"], kind: "value" },
  { key: "interval", names: ["--interval"], kind: "interval" },
  { key: "include", names: ["--include"], kind: "list" },
  { key: "exclude", names: ["--exclude"], kind: "list" },
  { key: "ignoreWhitespace", names: ["--ignore-whitespace"], kind: "boolean" },
  { key: "workers", names: ["--workers"], kind: "integer" },
  { key: "output", names: ["--output", "-o"], kind: "value" },
  { key: "quiet", names: ["--quiet", "-q"], kind: "boolean" },
  { key: "allFiles", names: ["--all-files"], kind: "boolean" },
  { key: "port", names: ["--port"], kind: "integer" },
  { key: "open", names: ["--open"], kind: "boolean" },
  { key: "open", names: ["--no-open"], kind: "negated" },
  { key: "watch", names: ["--watch"], kind: "boolean" },
  { key: "watch", names: ["--no-watch"], kind: "negated" },
  { key: "format", names: ["--format"], kind: "value" },
  { key: "chart", names: ["--chart"], kind: "value" },
  { key: "database", names: ["--database"], kind: "value" },
  { key: "noCache", names: ["--no-cache"], kind: "boolean" },
  { key: "limit", names: ["--limit"], kind: "integer" },
  { key: "json", names: ["--json"], kind: "boolean" },
  { key: "by", names: ["--by"], kind: "value" },
  { key: "staged", names: ["--staged"], kind: "boolean" },
  { key: "worktree", names: ["--worktree"], kind: "boolean" },
  { key: "base", names: ["--base"], kind: "value" },
  { key: "ownerThreshold", names: ["--owner-threshold"], kind: "number" },
  { key: "minLines", names: ["--min-lines"], kind: "integer" },
  {
    key: "inactivityWindowMs",
    names: ["--inactivity-window"],
    kind: "duration",
  },
  { key: "activityWindowMs", names: ["--activity-window"], kind: "duration" },
  { key: "halfLifeMs", names: ["--half-life"], kind: "duration" },
  { key: "driftWindowMs", names: ["--drift-window"], kind: "duration" },
  { key: "minJoint", names: ["--min-joint"], kind: "integer" },
  { key: "maxCommitFiles", names: ["--max-commit-files"], kind: "integer" },
  {
    key: "minWindowTouches",
    names: ["--min-window-touches"],
    kind: "integer",
  },
  {
    key: "minCouplingDelta",
    names: ["--min-coupling-delta"],
    kind: "number",
  },
  {
    key: "minOmissionConfidence",
    names: ["--min-omission-confidence"],
    kind: "number",
  },
];

const OPTIONS_BY_NAME = new Map(
  OPTIONS.flatMap((option) => option.names.map((name) => [name, option])),
);
const HELP_NAMES = new Set(["--help", "-h"]);
const VERSION_NAMES = new Set(["--version", "-v"]);

type CommandName = "analyze" | "serve" | "report" | "inspect";

const COMMAND_NAMES = new Set<string>([
  "analyze",
  "serve",
  "report",
  "inspect",
]);

const HISTORY_KEYS = [
  "ref",
  "interval",
  "include",
  "exclude",
  "ignoreWhitespace",
  "workers",
  "allFiles",
  "quiet",
] as const;

const CACHE_KEYS = ["database", "noCache"] as const;

const CONFIG_KEYS = [
  "ownerThreshold",
  "minLines",
  "inactivityWindowMs",
  "activityWindowMs",
  "halfLifeMs",
  "driftWindowMs",
  "minJoint",
  "maxCommitFiles",
  "minWindowTouches",
  "minCouplingDelta",
  "minOmissionConfidence",
] as const;

const LEGACY_INSPECT_ACTIONS = new Set(["hotspots", "coupling"]);
const SCOPE_INSPECT_ACTIONS = new Set([
  "unexpected-omissions",
  "reviewer-suggestions",
]);
const BY_INSPECT_ACTIONS = new Set([
  "ownership-concentration",
  "redundancy",
  "inactive-ownership",
  "change-amplification",
]);
const SCOPE_KEYS = new Set(["staged", "worktree", "base"]);

const LEGACY_INSPECT_OPTIONS = new Set([
  "ref",
  ...CACHE_KEYS,
  "limit",
  "json",
  "quiet",
]);

const INTELLIGENCE_INSPECT_OPTIONS = new Set([
  ...LEGACY_INSPECT_OPTIONS,
  "include",
  "exclude",
  "ignoreWhitespace",
  "workers",
  "allFiles",
  ...SCOPE_KEYS,
  "by",
  ...CONFIG_KEYS,
]);

const COMMAND_OPTIONS: Record<CommandName, ReadonlySet<string>> = {
  analyze: new Set([...HISTORY_KEYS, ...CACHE_KEYS, "output"]),
  serve: new Set([...HISTORY_KEYS, ...CACHE_KEYS, "port", "open", "watch"]),
  report: new Set([
    ...HISTORY_KEYS,
    ...CACHE_KEYS,
    "output",
    "format",
    "chart",
  ]),
  inspect: new Set([
    ...LEGACY_INSPECT_OPTIONS,
    ...INTELLIGENCE_INSPECT_OPTIONS,
  ]),
};

interface Tokenized {
  readonly values: Record<string, unknown>;
  readonly positionals: string[];
  readonly help: boolean;
  readonly version: boolean;
  readonly used: Map<string, string>;
}

function tokenize(argv: readonly string[]): Tokenized {
  const values: Record<string, unknown> = {};
  const positionals: string[] = [];
  const used = new Map<string, string>();
  let help = false;
  let version = false;
  let optionsEnded = false;

  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index]!;
    if (optionsEnded) {
      positionals.push(argument);
      continue;
    }
    if (argument === "--") {
      optionsEnded = true;
      continue;
    }
    if (argument === "-" || !argument.startsWith("-")) {
      positionals.push(argument);
      continue;
    }

    const [name, inlineValue] = splitOption(argument);
    if (HELP_NAMES.has(name) || VERSION_NAMES.has(name)) {
      rejectInlineValue(name, inlineValue);
      if (HELP_NAMES.has(name)) help = true;
      else version = true;
      continue;
    }

    const option = OPTIONS_BY_NAME.get(name);
    if (!option) {
      throw new UsageError(`unknown option '${name}'\n${TRY_HELP}`);
    }
    used.set(option.key, name);
    if (option.kind === "boolean" || option.kind === "negated") {
      rejectInlineValue(name, inlineValue);
      values[option.key] = option.kind === "boolean";
      continue;
    }

    let raw = inlineValue;
    if (raw === undefined) {
      index++;
      if (index >= argv.length) {
        throw new UsageError(`option '${name}' needs a value\n${TRY_HELP}`);
      }
      raw = argv[index]!;
    }
    if (option.kind === "list") {
      const list = (values[option.key] ??= []) as string[];
      list.push(raw);
    } else {
      values[option.key] = convert(option.kind, raw, name);
    }
  }

  return { values, positionals, help, version, used };
}

function splitOption(argument: string): [string, string | undefined] {
  const equals = argument.indexOf("=");
  if (equals === -1) return [argument, undefined];
  return [argument.slice(0, equals), argument.slice(equals + 1)];
}

function rejectInlineValue(
  name: string,
  inlineValue: string | undefined,
): void {
  if (inlineValue !== undefined) {
    throw new UsageError(`option '${name}' does not take a value\n${TRY_HELP}`);
  }
}

function convert(
  kind: "value" | "integer" | "number" | "interval" | "duration",
  raw: string,
  name: string,
): unknown {
  switch (kind) {
    case "value":
      return raw;
    case "integer":
      return parseInteger(raw, name);
    case "number":
      return parseNumber(raw, name);
    case "interval":
      return parseInterval(raw, name);
    case "duration":
      return parseDurationMs(raw, name);
  }
}

const DURATION_MULTIPLIERS = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
} as const;
const INTERVAL_PATTERN = /^(\d+)([smhdw])?$/i;

function parseInterval(raw: string, name: string): number {
  const match = INTERVAL_PATTERN.exec(raw);
  if (!match) {
    throw new UsageError(
      `option '${name}' expects whole seconds or a suffix s, m, h, d, w; got '${raw}'`,
    );
  }
  const suffix = match[2]?.toLowerCase() as
    keyof typeof DURATION_MULTIPLIERS | undefined;
  const seconds =
    Number(match[1]) * (suffix ? DURATION_MULTIPLIERS[suffix] : 1);
  if (!Number.isSafeInteger(seconds)) {
    throw new UsageError(`option '${name}' is too large: '${raw}'`);
  }
  return seconds;
}

function parseDurationMs(raw: string, name: string): number {
  const milliseconds = parseInterval(raw, name) * 1000;
  if (!Number.isSafeInteger(milliseconds)) {
    throw new UsageError(`option '${name}' is too large: '${raw}'`);
  }
  return milliseconds;
}

const NUMBER_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

function parseNumber(raw: string, name: string): number {
  if (!NUMBER_PATTERN.test(raw)) {
    throw new UsageError(`option '${name}' expects a number; got '${raw}'`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new UsageError(`option '${name}' is too large: '${raw}'`);
  }
  return value;
}

function parseInteger(raw: string, name: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(
      `option '${name}' expects a whole number; got '${raw}'`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new UsageError(`option '${name}' is too large: '${raw}'`);
  }
  return value;
}

function historyValues(values: Record<string, unknown>) {
  return {
    ref: values["ref"] ?? DEFAULT_REF,
    interval: values["interval"] ?? DEFAULT_INTERVAL,
    include: values["include"] ?? [],
    exclude: values["exclude"] ?? [],
    ignoreWhitespace: values["ignoreWhitespace"] ?? false,
    workers: values["workers"] ?? DEFAULT_WORKERS,
    allFiles: values["allFiles"] ?? false,
    quiet: values["quiet"] ?? false,
  };
}

function cacheValues(values: Record<string, unknown>) {
  const database = values["database"] as string | undefined;
  return {
    ...(database === undefined ? {} : { database }),
    noCache: values["noCache"] ?? false,
  };
}

function intelligenceConfigValues(
  values: Record<string, unknown>,
): IntelligenceConfig {
  const read = (key: keyof IntelligenceConfig): number =>
    (values[key] ?? DEFAULT_INTELLIGENCE_CONFIG[key]) as number;
  return {
    ownerThreshold: read("ownerThreshold"),
    minLines: read("minLines"),
    inactivityWindowMs: read("inactivityWindowMs"),
    activityWindowMs: read("activityWindowMs"),
    halfLifeMs: read("halfLifeMs"),
    driftWindowMs: read("driftWindowMs"),
    minJoint: read("minJoint"),
    maxCommitFiles: read("maxCommitFiles"),
    minWindowTouches: read("minWindowTouches"),
    minCouplingDelta: read("minCouplingDelta"),
    minOmissionConfidence: read("minOmissionConfidence"),
  };
}

function parseBy(raw: string): "file" | "module" {
  if (raw === "file" || raw === "module") return raw;
  throw new UsageError(
    `option '--by' expects 'file' or 'module'; got '${raw}'\n${TRY_HELP}`,
  );
}

function parseChart(raw: string): DatasetKey {
  if ((DATASET_KEYS as readonly string[]).includes(raw)) {
    return raw as DatasetKey;
  }
  throw new UsageError(
    `option '--chart' expects one of ${DATASET_KEYS.join(", ")}; got '${raw}'\n${TRY_HELP}`,
  );
}

interface ReportOptions {
  readonly output: string;
  readonly format: ReportFormat;
  readonly chart?: DatasetKey;
}

function resolveReportOptions(values: Record<string, unknown>): ReportOptions {
  const rawOutput = values["output"] as string | undefined;
  const rawFormat = values["format"] as string | undefined;
  const rawChart = values["chart"] as string | undefined;

  if (rawFormat !== undefined && rawFormat !== "html" && rawFormat !== "png") {
    throw new UsageError(
      `option '--format' expects 'html' or 'png'; got '${rawFormat}'\n${TRY_HELP}`,
    );
  }
  const chart = rawChart === undefined ? undefined : parseChart(rawChart);
  const isPngPath = rawOutput !== undefined && /\.png$/i.test(rawOutput);
  const isHtmlPath = rawOutput !== undefined && /\.html?$/i.test(rawOutput);
  const format: ReportFormat = rawFormat ?? (isPngPath ? "png" : "html");

  if (format === "html") {
    if (chart !== undefined) {
      throw new UsageError(
        `option '--chart' needs PNG output; add --format png\n${TRY_HELP}`,
      );
    }
    if (isPngPath) {
      throw new UsageError(
        `output '${rawOutput}' is a PNG file; add --format png\n${TRY_HELP}`,
      );
    }
    if (rawOutput !== undefined && /[\\/]$/.test(rawOutput)) {
      throw new UsageError(
        `output '${rawOutput}' is a directory; pass an HTML file path\n${TRY_HELP}`,
      );
    }
    return { output: rawOutput ?? DEFAULT_HTML_OUTPUT, format };
  }

  if (isHtmlPath) {
    throw new UsageError(
      `output '${rawOutput}' is an HTML file; use --format html\n${TRY_HELP}`,
    );
  }
  if (isPngPath) {
    return { output: rawOutput!, format, chart: chart ?? DEFAULT_PNG_CHART };
  }
  return {
    output: rawOutput ?? DEFAULT_PNG_DIRECTORY,
    format,
    ...(chart === undefined ? {} : { chart }),
  };
}

export async function parseCommand(argv: string[]): Promise<Command> {
  const { values, positionals, help, version, used } = tokenize(argv);
  if (help) return validate(CommandSchema, { command: "help" });
  if (version) return validate(CommandSchema, { command: "version" });

  const first = positionals[0];
  const named = first !== undefined && COMMAND_NAMES.has(first);
  const name: CommandName = named ? (first as CommandName) : "analyze";

  const allowed = COMMAND_OPTIONS[name];
  for (const [key, flag] of used) {
    if (!allowed.has(key)) {
      throw new UsageError(
        `option '${flag}' is not valid for the ${name} command\n${TRY_HELP}`,
      );
    }
  }
  if (values["noCache"] === true && values["database"] !== undefined) {
    throw new UsageError(
      `option '--no-cache' cannot be used with '--database'\n${TRY_HELP}`,
    );
  }

  if (name === "inspect") {
    const [action, ...rest] = positionals.slice(1);
    if (action === undefined) {
      throw new UsageError(
        `inspect needs a subcommand: hotspots or coupling, modules, or one of ${INSIGHT_IDS.join(", ")}\n${TRY_HELP}`,
      );
    }
    if ((INSPECT_INSIGHT_ACTIONS as readonly string[]).includes(action)) {
      const insightAction = action as InspectInsightAction;
      for (const [key, flag] of used) {
        if (!INTELLIGENCE_INSPECT_OPTIONS.has(key)) {
          throw new UsageError(
            `option '${flag}' is not valid for the inspect ${insightAction} action\n${TRY_HELP}`,
          );
        }
        if (SCOPE_KEYS.has(key) && !SCOPE_INSPECT_ACTIONS.has(insightAction)) {
          throw new UsageError(
            `option '${flag}' is not valid for the inspect ${insightAction} action\n${TRY_HELP}`,
          );
        }
        if (key === "by" && !BY_INSPECT_ACTIONS.has(insightAction)) {
          throw new UsageError(
            `option '${flag}' is not valid for the inspect ${insightAction} action\n${TRY_HELP}`,
          );
        }
      }
      const scopeKinds =
        (values["staged"] === true ? 1 : 0) +
        (values["worktree"] === true ? 1 : 0) +
        (values["base"] === undefined ? 0 : 1);
      if (scopeKinds > 1) {
        throw new UsageError(
          `options '--staged', '--worktree', and '--base' cannot be combined\n${TRY_HELP}`,
        );
      }
      if (SCOPE_INSPECT_ACTIONS.has(insightAction) && scopeKinds === 0) {
        throw new UsageError(
          `inspect ${insightAction} needs a scope: --staged, --worktree, or --base <ref>\n${TRY_HELP}`,
        );
      }
      let file: string | undefined;
      let paths: string[];
      if (insightAction === "related-files") {
        if (rest.length === 0 || rest[0] === "") {
          throw new UsageError(
            `inspect related-files needs a repo-relative file\n${TRY_HELP}`,
          );
        }
        file = rest[0]!;
        paths = rest.slice(1);
      } else {
        paths = rest;
      }
      if (paths.length > 1) {
        throw new UsageError(`unexpected argument '${paths[1]!}'\n${TRY_HELP}`);
      }
      const rawBy = values["by"] as string | undefined;
      const by = rawBy === undefined ? undefined : parseBy(rawBy);
      const rawBase = values["base"] as string | undefined;
      return validate(InspectCommandSchema, {
        command: "inspect",
        action: insightAction,
        path: paths[0] ?? DEFAULT_PATH,
        ref: values["ref"] ?? DEFAULT_REF,
        ...cacheValues(values),
        ...(values["limit"] === undefined ? {} : { limit: values["limit"] }),
        json: values["json"] ?? false,
        quiet: values["quiet"] ?? false,
        ...(file === undefined ? {} : { file }),
        include: values["include"] ?? [],
        exclude: values["exclude"] ?? [],
        ignoreWhitespace: values["ignoreWhitespace"] ?? false,
        workers: values["workers"] ?? DEFAULT_WORKERS,
        allFiles: values["allFiles"] ?? false,
        staged: values["staged"] ?? false,
        worktree: values["worktree"] ?? false,
        ...(rawBase === undefined ? {} : { base: rawBase }),
        ...(by === undefined ? {} : { by }),
        config: intelligenceConfigValues(values),
      });
    }
    if (!LEGACY_INSPECT_ACTIONS.has(action)) {
      throw new UsageError(
        `unknown inspect subcommand '${action}'\n${TRY_HELP}`,
      );
    }
    for (const [key, flag] of used) {
      if (!LEGACY_INSPECT_OPTIONS.has(key)) {
        throw new UsageError(
          `option '${flag}' is not valid for the inspect ${action} action\n${TRY_HELP}`,
        );
      }
    }
    let file: string | undefined;
    let paths: string[];
    if (action === "hotspots") {
      paths = rest;
    } else {
      if (rest.length === 0) {
        throw new UsageError(
          `inspect coupling needs a repo-relative file\n${TRY_HELP}`,
        );
      }
      file = rest[0]!;
      paths = rest.slice(1);
    }
    if (paths.length > 1) {
      throw new UsageError(`unexpected argument '${paths[1]!}'\n${TRY_HELP}`);
    }
    return validate(InspectCommandSchema, {
      command: "inspect",
      action,
      path: paths[0] ?? DEFAULT_PATH,
      ref: values["ref"] ?? DEFAULT_REF,
      ...cacheValues(values),
      ...(values["limit"] === undefined ? {} : { limit: values["limit"] }),
      json: values["json"] ?? false,
      quiet: values["quiet"] ?? false,
      ...(file === undefined ? {} : { file }),
    });
  }

  const paths = named ? positionals.slice(1) : positionals;
  if (paths.length > 1) {
    throw new UsageError(`unexpected argument '${paths[1]!}'\n${TRY_HELP}`);
  }

  const path = paths[0] ?? DEFAULT_PATH;
  if (name === "serve") {
    return validate(ServeCommandSchema, {
      command: "serve",
      path,
      ...historyValues(values),
      ...cacheValues(values),
      port: values["port"] ?? DEFAULT_PORT,
      open: values["open"] ?? true,
      watch: values["watch"] ?? true,
    });
  }
  if (name === "report") {
    return validate(ReportCommandSchema, {
      command: "report",
      path,
      ...historyValues(values),
      ...cacheValues(values),
      ...resolveReportOptions(values),
    });
  }
  return validate(AnalyzeCommandSchema, {
    command: "analyze",
    path,
    ...historyValues(values),
    ...cacheValues(values),
    ...(values["output"] === undefined ? {} : { output: values["output"] }),
  });
}
