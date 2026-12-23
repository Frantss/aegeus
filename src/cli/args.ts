import {
  inspect,
  type CommandInfo,
  type OptionLikeInfo,
} from "@argix/describe";
import { parseRequest, UsageError as ArgixError } from "@argix/parse";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { IntelligenceConfig } from "../insights/contracts";
import {
  cli,
  type Parsed,
  type DatasetKey,
  type ReportFormat,
  type InspectInsightAction,
} from "./definition";
export {
  DATASET_KEYS,
  INSPECT_INSIGHT_ACTIONS,
  type DatasetKey,
  type ReportFormat,
  type InspectInsightAction,
} from "./definition";

const DEFAULT_HTML_OUTPUT = "aegeus.html";
const DEFAULT_PNG_DIRECTORY = "aegeus-charts";
const DEFAULT_PNG_CHART = "cohorts";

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
  --workers <count>      Parallel workers, 1-64 (default: 2)
  --all-files            Include all files
  -q, --quiet            Suppress progress output

Analyze options:
  -o, --output <dir>     Export datasets as JSON files to a directory

Report options:
  -o, --output <path>    Output file or directory (default: ${DEFAULT_HTML_OUTPUT})
  --format <format>      Output format: html or png
  --chart <name>         PNG chart: authors, cohorts, domains, dirs, exts, survival
  --theme <name>         Color theme: system, light, dark (PNG uses light for system)

Serve options:
  --port <port>          Port to listen on, 1-65535 (default: 7272)
  --open, --no-open      Open the dashboard in a browser (default: open)
  --watch, --no-watch    Re-analyze when the repository changes (default: watch)
  --theme <name>         Color theme: system, light, dark (default: system)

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

export class UsageError extends ArgixError {
  constructor(message: string) {
    super([{ severity: "error", code: "usage", message }]);
  }
}

type WithOptionalFields<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: T[K];
};

export type AnalyzeCommand = WithOptionalFields<
  Extract<Parsed, { command: "analyze" }>
>;
export type ServeCommand = WithOptionalFields<
  Extract<Parsed, { command: "serve" }>
>;
type ReportInput = Extract<Parsed, { command: "report" }>;
export type ReportCommand = Omit<
  WithOptionalFields<ReportInput>,
  "format" | "output"
> &
  ReportOptions;
export interface InspectCommand {
  readonly command: "inspect";
  readonly action: "hotspots" | "coupling" | InspectInsightAction;
  readonly path: string;
  readonly ref: string;
  readonly database?: string;
  readonly noCache: boolean;
  readonly limit?: number;
  readonly json: boolean;
  readonly quiet: boolean;
  readonly file?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly ignoreWhitespace?: boolean;
  readonly workers?: number;
  readonly allFiles?: boolean;
  readonly staged?: boolean;
  readonly worktree?: boolean;
  readonly base?: string;
  readonly by?: "file" | "module";
  readonly config?: IntelligenceConfig;
}

type Executable =
  AnalyzeCommand | ServeCommand | ReportCommand | InspectCommand;
export type Command = Executable | { command: "help" | "version" };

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

const root = inspect(cli);
const switches = new Map<string, OptionLikeInfo>();
const allowed = new Map<CommandInfo, Set<string>>();

function indexOptions(scope: CommandInfo, inherited: readonly string[] = []) {
  const names = new Set(inherited);
  for (const option of scope.options) {
    const spellings = [option.name, ...option.aliases];
    if (option.kind === "flag" && option.negatable)
      spellings.push(`no-${option.name}`);
    for (const name of spellings) {
      const spelling = name.length === 1 ? `-${name}` : `--${name}`;
      switches.set(spelling, option);
      names.add(spelling);
    }
  }
  allowed.set(scope, names);
  for (const child of scope.commands)
    if (child.kind === "command") indexOptions(child, [...names]);
}
indexOptions(root);

function childOf(scope: CommandInfo, name: string | undefined) {
  return scope.commands.find(
    (entry): entry is CommandInfo =>
      entry.kind === "command" && entry.name === name,
  );
}

export function prepare(argv: readonly string[]): string[] {
  const flags: string[] = [];
  const names = new Set<string>();
  const words: string[] = [];
  let help = false;
  let version = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--") {
      words.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-" || !token.startsWith("-")) {
      words.push(token);
      continue;
    }
    const equal = token.indexOf("=");
    const name = equal < 0 ? token : token.slice(0, equal);
    const option = switches.get(name);
    const isHelp = name === "--help" || name === "-h";
    const isVersion = name === "--version" || name === "-v" || name === "-V";
    if (!option && !isHelp && !isVersion)
      throw new UsageError(`unknown option '${name}'`);
    if (equal >= 0 && option?.kind !== "option")
      throw new UsageError(`option '${name}' does not take a value`);
    if (isHelp) {
      help = true;
      continue;
    }
    if (isVersion) {
      version = true;
      continue;
    }
    names.add(name);
    if (option?.kind === "option" && equal < 0) {
      const value = argv[++i];
      if (value === undefined)
        throw new UsageError(`option '${name}' needs a value`);
      flags.push(`${name}=${value}`);
    } else flags.push(token);
  }
  const explicit = childOf(root, words[0]);
  if (explicit) words.shift();
  const command = explicit ?? childOf(root, root.defaultCommand)!;
  const action = childOf(command, words[0]);
  if (action) words.shift();
  const path = action ? [command.name!, action.name!] : [command.name!];
  if (help)
    return !explicit || command.name === "analyze"
      ? ["--help"]
      : [...path, "--help"];
  if (version) return ["--version"];
  if (command.name === "inspect" && !action) {
    if (!words.length)
      throw new UsageError(
        `inspect needs a subcommand: ${command.commands.map((c) => c.name).join(" or ")}`,
      );
    throw new UsageError(`unknown inspect subcommand '${words[0]}'`);
  }
  for (const name of names) {
    if (allowed.get(action ?? command)?.has(name)) continue;
    const actionOnly =
      action &&
      command.commands.some(
        (c) => c.kind === "command" && allowed.get(c)?.has(name),
      );
    const where = actionOnly
      ? `inspect ${action.name} action`
      : `${command.name} command`;
    throw new UsageError(`option '${name}' is not valid for the ${where}`);
  }
  return [...path, ...flags, "--", ...words];
}

interface ReportOptions {
  readonly output: string;
  readonly format: ReportFormat;
  readonly chart?: DatasetKey;
}

function resolveReportOptions({
  output: rawOutput,
  format: rawFormat,
  chart,
}: ReportInput): ReportOptions {
  const isPngPath = rawOutput !== undefined && /\.png$/i.test(rawOutput);
  const isHtmlPath = rawOutput !== undefined && /\.html?$/i.test(rawOutput);
  const format: ReportFormat = rawFormat ?? (isPngPath ? "png" : "html");

  if (format === "html") {
    if (chart !== undefined) {
      throw new UsageError(
        `option '--chart' needs PNG output; add --format png`,
      );
    }
    if (isPngPath) {
      throw new UsageError(
        `output '${rawOutput}' is a PNG file; add --format png`,
      );
    }
    if (rawOutput !== undefined && /[\\/]$/.test(rawOutput)) {
      throw new UsageError(
        `output '${rawOutput}' is a directory; pass an HTML file path`,
      );
    }
    return { output: rawOutput ?? DEFAULT_HTML_OUTPUT, format };
  }

  if (isHtmlPath) {
    throw new UsageError(
      `output '${rawOutput}' is an HTML file; use --format html`,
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

export function toCommand(input: Parsed): Executable {
  const data = { ...input };
  for (const key of Object.keys(data))
    if (Reflect.get(data, key) === undefined) Reflect.deleteProperty(data, key);
  switch (data.command) {
    case "analyze":
    case "serve":
      return data;
    case "report":
      return { ...data, ...resolveReportOptions(data) };
  }
  const action = data.command.slice(
    "inspect ".length,
  ) as InspectCommand["action"];
  if (!("ownerThreshold" in data))
    return { ...data, command: "inspect", action };
  const {
    ownerThreshold,
    minLines,
    inactivityWindowMs,
    activityWindowMs,
    halfLifeMs,
    driftWindowMs,
    minJoint,
    maxCommitFiles,
    minWindowTouches,
    minCouplingDelta,
    minOmissionConfidence,
    ...values
  } = data;
  return {
    staged: false,
    worktree: false,
    ...values,
    command: "inspect",
    action,
    config: {
      ownerThreshold,
      minLines,
      inactivityWindowMs,
      activityWindowMs,
      halfLifeMs,
      driftWindowMs,
      minJoint,
      maxCommitFiles,
      minWindowTouches,
      minCouplingDelta,
      minOmissionConfidence,
    },
  };
}

export async function parseCommand(argv: readonly string[]): Promise<Command> {
  try {
    const request = await parseRequest(cli, prepare(argv));
    return request.kind === "data"
      ? toCommand(request.data)
      : { command: request.kind };
  } catch (error) {
    if (!(error instanceof ArgixError) || error instanceof UsageError)
      throw error;
    throw new UsageError(
      error.issues
        .map((issue) => {
          if (issue.code === "unexpected-argument")
            return issue.message.replace(/^Unexpected/, "unexpected");
          return formatIssue(issue);
        })
        .join("\n"),
    );
  }
}
