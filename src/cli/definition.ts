import {
  command,
  argument,
  flag,
  meta,
  option,
  validate,
  parser,
  version,
} from "@argix/describe";
import * as v from "valibot";
import packageJson from "../../package.json" with { type: "json" };
import { DEFAULT_THEME_PREFERENCE, THEME_PREFERENCES } from "../charts/themes";

const DEFAULT_INTERVAL = 604800;
const DEFAULT_WORKERS = 2;
const DEFAULT_PORT = 7272;
export const DATASET_KEYS = [
  "authors",
  "cohorts",
  "domains",
  "dirs",
  "exts",
  "survival",
] as const;

export type DatasetKey = (typeof DATASET_KEYS)[number];

const integer = (min: number, max = Number.MAX_SAFE_INTEGER, name?: string) =>
  v.pipe(
    v.string(),
    v.regex(
      /^\d+$/,
      name
        ? `option '--${name}' expects a whole number`
        : "expects a whole number",
    ),
    v.transform(Number),
    v.integer("expects a whole number"),
    v.minValue(
      min,
      min === 0 ? "must be 0 or more" : `must be at least ${min}`,
    ),
    v.maxValue(max, `must be at most ${max}`),
  );

const units: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
};
const seconds = (prefix: string) =>
  v.pipe(
    v.string(),
    v.regex(
      /^\d+[smhdw]?$/i,
      prefix + "expects whole seconds or a suffix s, m, h, d, w",
    ),
    v.transform(
      (raw) => parseInt(raw, 10) * (units[raw.slice(-1).toLowerCase()] ?? 1),
    ),
    v.safeInteger("is too large"),
  );
const ref = option(v.optional(v.string(), "HEAD"), {
  description: "Reference to analyze",
  defaultDescription: "HEAD",
});
const quiet = flag({ alias: "q", description: "Suppress progress output" });
const database = option(
  v.optional(v.pipe(v.string(), v.minLength(1, "must not be empty"))),
  { description: "SQLite database path" },
);
const noCache = flag({ description: "Use an in-memory database" });
const rootShared = { ref, quiet, database, noCache };
const include = option(v.array(v.string()), {
  multiple: true,
  description: "Include a path",
});
const exclude = option(v.array(v.string()), {
  multiple: true,
  description: "Exclude a path",
});
const bucket = {
  interval: option(
    v.optional(seconds("option '--interval' "), String(DEFAULT_INTERVAL)),
    {
      description: "Bucket size in seconds or with s, m, h, d, w",
      defaultDescription: String(DEFAULT_INTERVAL),
    },
  ),
};
const filters = {
  include,
  exclude,
  ignoreWhitespace: flag({ description: "Ignore whitespace changes" }),
  workers: option(
    v.optional(integer(1, 64, "workers"), String(DEFAULT_WORKERS)),
    {
      description: "Parallel workers",
      defaultDescription: String(DEFAULT_WORKERS),
    },
  ),
  allFiles: flag({ description: "Include all files" }),
};

const path = argument(v.optional(v.string(), "."), {
  required: false,
  description: "Repository path",
  defaultDescription: ".",
});
const history = { ...filters, ...bucket, path };
const theme = option(
  v.optional(
    v.picklist(
      THEME_PREFERENCES,
      `option '--theme' expects one of ${THEME_PREFERENCES.join(", ")}`,
    ),
    DEFAULT_THEME_PREFERENCE,
  ),
  { description: "Color theme", defaultDescription: DEFAULT_THEME_PREFERENCE },
);
const dashboardOptions = {
  compareRepo: option(v.array(v.pipe(v.string(), v.minLength(1))), {
    multiple: true,
    description:
      "Compare another repository at HEAD (repeatable; HTML and serve only)",
  }),
  churn: flag({ description: "Collect monthly changes (HTML and serve only)" }),
  categorySurvival: flag({
    description: "Collect category survival (HTML and serve only)",
  }),
  extended: flag({
    description: "Collect churn and category survival (HTML and serve only)",
  }),
};
const inspectBase = {
  path,
  limit: option(v.optional(integer(1)), {
    description: "Maximum number of results",
  }),
  json: flag({ description: "Print results as JSON" }),
};
export const cli = command({
  ...meta({
    name: "aegeus",
    description: "Analyze Git repository history",
    defaultCommand: "analyze",
  }),
  ...version(packageJson.version, { alias: "v" }),
  ...parser({
    unknownOptions: "reject",
    optionPlacement: "anywhere",
    optionValues: "next",
  }),
  [validate]: (parsed) => {
    if (parsed.noCache && parsed.database !== undefined) {
      throw new Error("option '--no-cache' cannot be used with '--database'");
    }
  },
  ...rootShared,
  analyze: command({
    ...meta({ description: "Analyze repository history" }),
    ...history,
    output: option(v.optional(v.string()), {
      alias: "o",
      description: "Export datasets as JSON files",
    }),
  }),
  serve: command({
    ...meta({ description: "Serve an interactive dashboard" }),
    ...history,
    ...dashboardOptions,
    theme,
    port: option(v.optional(integer(1, 65535, "port"), String(DEFAULT_PORT)), {
      description: "Port to listen on",
      defaultDescription: String(DEFAULT_PORT),
    }),
    open: flag({
      default: true,
      negatable: true,
      description: "Open the dashboard in a browser",
    }),
    watch: flag({
      default: true,
      negatable: true,
      description: "Re-analyze when the repository changes",
    }),
  }),
  report: command({
    ...meta({ description: "Write an HTML report or PNG charts" }),
    ...history,
    ...dashboardOptions,
    theme,
    output: option(v.optional(v.string()), {
      alias: "o",
      description: "Output file or directory",
    }),
    format: option(
      v.optional(
        v.picklist(
          ["html", "png"],
          "option '--format' expects 'html' or 'png'",
        ),
      ),
      {
        description: "Output format: html or png",
      },
    ),
    chart: option(
      v.optional(
        v.picklist(
          DATASET_KEYS,
          `option '--chart' expects one of ${DATASET_KEYS.join(", ")}`,
        ),
      ),
      {
        description: `PNG chart: ${DATASET_KEYS.join(", ")}`,
      },
    ),
  }),
  inspect: command({
    ...meta({ description: "Inspect repository history" }),
    hotspots: command({
      ...meta({ description: "List the files with the most changes" }),
      ...inspectBase,
    }),
    coupling: command({
      ...meta({
        description: "List files that change with a repository file",
      }),
      file: argument(v.string("inspect coupling needs a repo-relative file"), {
        required: true,
        name: "file",
        description: "Repository-relative file",
      }),
      ...inspectBase,
    }),
  }),
});

export type Parsed = import("@argix/describe").InferOutput<typeof cli>;
export type AnalyzeCommand = Extract<Parsed, { command: "analyze" }>;
export type ServeCommand = Extract<Parsed, { command: "serve" }>;
