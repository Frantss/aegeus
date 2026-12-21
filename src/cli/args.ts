import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as v from "valibot";

const DEFAULT_PATH = ".";
const DEFAULT_REF = "HEAD";
const DEFAULT_INTERVAL = 604800;
const DEFAULT_WORKERS = 2;
const MIN_WORKERS = 1;
const MAX_WORKERS = 64;
const TRY_HELP = "Try 'theseus --help'.";

export const USAGE = `Usage: theseus [analyze] [path] [options]

Analyze the history of a Git repository.

Options:
  --ref <ref>            Reference to analyze (default: HEAD)
  --interval <duration>  Bucket size in seconds or with s, m, h, d, w (default: 604800)
  --include <path>       Include a path (repeatable)
  --exclude <path>       Exclude a path (repeatable)
  --ignore-whitespace    Ignore whitespace changes
  --workers <count>      Parallel workers, ${MIN_WORKERS}-${MAX_WORKERS} (default: ${DEFAULT_WORKERS})
  -o, --output <dir>     Export datasets as JSON files to a directory
  -q, --quiet            Suppress the summary
  --all-files            Include all files
  -h, --help             Show this help
  -v, --version          Show the version`;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

const AnalyzeCommandSchema = v.object({
  command: v.literal("analyze"),
  path: v.string(),
  ref: v.string(),
  interval: v.pipe(
    v.number(),
    v.integer("must be a whole number of seconds"),
    v.minValue(0, "must be 0 or more"),
  ),
  include: v.array(v.string()),
  exclude: v.array(v.string()),
  ignoreWhitespace: v.boolean(),
  workers: v.pipe(
    v.number(),
    v.integer("must be a whole number"),
    v.minValue(MIN_WORKERS, `must be at least ${MIN_WORKERS}`),
    v.maxValue(MAX_WORKERS, `must be at most ${MAX_WORKERS}`),
  ),
  output: v.optional(v.string()),
  quiet: v.boolean(),
  allFiles: v.boolean(),
});

const CommandSchema = v.variant("command", [
  v.object({ command: v.literal("help") }),
  v.object({ command: v.literal("version") }),
  AnalyzeCommandSchema,
]);

export type Command = v.InferOutput<typeof CommandSchema>;
export type AnalyzeCommand = Extract<Command, { command: "analyze" }>;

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

type OptionKind = "boolean" | "value" | "list" | "integer" | "interval";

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
];

const OPTIONS_BY_NAME = new Map(
  OPTIONS.flatMap((option) => option.names.map((name) => [name, option])),
);
const HELP_NAMES = new Set(["--help", "-h"]);
const VERSION_NAMES = new Set(["--version", "-v"]);

interface Tokenized {
  readonly values: Record<string, unknown>;
  readonly positionals: string[];
  readonly help: boolean;
  readonly version: boolean;
}

function tokenize(argv: readonly string[]): Tokenized {
  const values: Record<string, unknown> = {};
  const positionals: string[] = [];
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
    if (option.kind === "boolean") {
      rejectInlineValue(name, inlineValue);
      values[option.key] = true;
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

  return { values, positionals, help, version };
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
  kind: "value" | "integer" | "interval",
  raw: string,
  name: string,
): unknown {
  switch (kind) {
    case "value":
      return raw;
    case "integer":
      return parseInteger(raw, name);
    case "interval":
      return parseInterval(raw, name);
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

export async function parseCommand(argv: string[]): Promise<Command> {
  const { values, positionals, help, version } = tokenize(argv);
  if (help) return validate(CommandSchema, { command: "help" });
  if (version) return validate(CommandSchema, { command: "version" });

  const analyze = positionals[0] === "analyze";
  const paths = analyze ? positionals.slice(1) : positionals;
  if (paths.length > 1) {
    throw new UsageError(`unexpected argument '${paths[1]!}'\n${TRY_HELP}`);
  }

  const candidate = {
    command: "analyze",
    path: paths[0] ?? DEFAULT_PATH,
    ref: values["ref"] ?? DEFAULT_REF,
    interval: values["interval"] ?? DEFAULT_INTERVAL,
    include: values["include"] ?? [],
    exclude: values["exclude"] ?? [],
    ignoreWhitespace: values["ignoreWhitespace"] ?? false,
    workers: values["workers"] ?? DEFAULT_WORKERS,
    ...(values["output"] === undefined ? {} : { output: values["output"] }),
    quiet: values["quiet"] ?? false,
    allFiles: values["allFiles"] ?? false,
  };
  return validate(CommandSchema, candidate);
}
