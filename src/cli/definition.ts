import {
  command,
  argument,
  flag,
  meta as commandMeta,
  option,
  validate as validationTag,
} from "@argix/describe";
import * as v from "valibot";
import packageJson from "../../package.json" with { type: "json" };
import { DEFAULT_THEME_PREFERENCE, THEME_PREFERENCES } from "../charts/themes";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  INSIGHT_IDS,
} from "../insights/contracts";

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
export const INSPECT_INSIGHT_ACTIONS = ["modules", ...INSIGHT_IDS] as const;
export type InspectInsightAction = (typeof INSPECT_INSIGHT_ACTIONS)[number];
export type ReportFormat = "html" | "png";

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

const numeric = v.pipe(
  v.string(),
  v.regex(/^(?:\d+(?:\.\d+)?|\.\d+)$/, "expects a number"),
  v.transform(Number),
  v.finite("is too large"),
);
const ratio = v.pipe(
  numeric,
  v.minValue(0, "must be between 0 and 1"),
  v.maxValue(1, "must be between 0 and 1"),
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
const duration = v.pipe(
  seconds(""),
  v.transform((seconds) => seconds * 1000),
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
      description: "Bucket size in seconds",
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

const configOptions = {
  ownerThreshold: option(
    v.optional(ratio, String(DEFAULT_INTELLIGENCE_CONFIG.ownerThreshold)),
    { name: "owner-threshold", description: "Minimum top owner share" },
  ),
  minLines: option(
    v.optional(integer(0), String(DEFAULT_INTELLIGENCE_CONFIG.minLines)),
    { name: "min-lines", description: "Minimum lines for ownership insights" },
  ),
  inactivityWindowMs: option(
    v.optional(
      duration,
      String(DEFAULT_INTELLIGENCE_CONFIG.inactivityWindowMs / 1000),
    ),
    { name: "inactivity-window", description: "Inactivity window" },
  ),
  activityWindowMs: option(
    v.optional(
      duration,
      String(DEFAULT_INTELLIGENCE_CONFIG.activityWindowMs / 1000),
    ),
    { name: "activity-window", description: "Activity window" },
  ),
  halfLifeMs: option(
    v.optional(duration, String(DEFAULT_INTELLIGENCE_CONFIG.halfLifeMs / 1000)),
    { name: "half-life", description: "Recency half-life" },
  ),
  driftWindowMs: option(
    v.optional(
      duration,
      String(DEFAULT_INTELLIGENCE_CONFIG.driftWindowMs / 1000),
    ),
    { name: "drift-window", description: "Hotspot drift window" },
  ),
  minJoint: option(
    v.optional(integer(0), String(DEFAULT_INTELLIGENCE_CONFIG.minJoint)),
    { name: "min-joint", description: "Minimum joint commit support" },
  ),
  maxCommitFiles: option(
    v.optional(integer(1), String(DEFAULT_INTELLIGENCE_CONFIG.maxCommitFiles)),
    {
      name: "max-commit-files",
      description: "Maximum files per co-change commit",
    },
  ),
  minWindowTouches: option(
    v.optional(
      integer(0),
      String(DEFAULT_INTELLIGENCE_CONFIG.minWindowTouches),
    ),
    {
      name: "min-window-touches",
      description: "Minimum touches per drift window",
    },
  ),
  minCouplingDelta: option(
    v.optional(ratio, String(DEFAULT_INTELLIGENCE_CONFIG.minCouplingDelta)),
    { name: "min-coupling-delta", description: "Minimum confidence change" },
  ),
  minOmissionConfidence: option(
    v.optional(
      ratio,
      String(DEFAULT_INTELLIGENCE_CONFIG.minOmissionConfidence),
    ),
    {
      name: "min-omission-confidence",
      description: "Minimum omission confidence",
    },
  ),
};
const path = argument(v.optional(v.string(), "."), {
  required: false,
  description: "Repository path",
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
const inspectBase = {
  path,
  limit: option(v.optional(integer(1)), {
    description: "Maximum number of results",
  }),
  json: flag({ description: "Print results as JSON" }),
};
const by = option(
  v.optional(
    v.picklist(["file", "module"], "option '--by' expects 'file' or 'module'"),
  ),
  {
    description: "Result grouping",
  },
);
const scope = {
  staged: flag({ description: "Check staged changes" }),
  worktree: flag({ description: "Check worktree changes" }),
  base: option(
    v.optional(v.pipe(v.string(), v.minLength(1, "must not be empty"))),
    {
      description: "Check changes from merge-base",
    },
  ),
};
const insightOptions = { ...inspectBase, ...filters, ...configOptions };

export const cli = command({
  ...commandMeta({
    name: "aegeus",
    version: packageJson.version,
    description: "Analyze Git repository history",
    defaultCommand: "analyze",
  }),
  [validationTag]: (parsed) => {
    if (parsed.noCache && parsed.database !== undefined) {
      throw new Error("option '--no-cache' cannot be used with '--database'");
    }
    if ("staged" in parsed) {
      const count =
        Number(parsed.staged) +
        Number(parsed.worktree) +
        Number(parsed.base !== undefined);
      if (count > 1)
        throw new Error(
          "options '--staged', '--worktree', and '--base' cannot be combined",
        );
      if (count === 0)
        throw new Error(
          `${parsed.command} needs a scope: --staged, --worktree, or --base <ref>`,
        );
    }
  },
  ...rootShared,
  analyze: command({
    ...history,
    output: option(v.optional(v.string()), {
      alias: "o",
      description: "Export datasets as JSON files",
    }),
  }),
  serve: command({
    ...history,
    theme,
    port: option(v.optional(integer(1, 65535, "port"), String(DEFAULT_PORT)), {
      description: "Port to listen on",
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
    ...history,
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
        description: "Output format",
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
        description: "PNG chart",
      },
    ),
  }),
  inspect: command({
    hotspots: command(inspectBase),
    coupling: command({
      file: argument(v.string("inspect coupling needs a repo-relative file"), {
        required: true,
        name: "file",
        description: "Repository-relative file",
      }),
      ...inspectBase,
    }),
    modules: command(insightOptions),
    "ownership-concentration": command({ ...insightOptions, by }),
    redundancy: command({ ...insightOptions, by }),
    "inactive-ownership": command({ ...insightOptions, by }),
    "active-hotspots": command(insightOptions),
    "hotspot-drift": command(insightOptions),
    "maintenance-exposure": command(insightOptions),
    "module-coupling": command(insightOptions),
    "coupling-evolution": command(insightOptions),
    "change-amplification": command({ ...insightOptions, by }),
    "related-files": command({
      file: argument(
        v.pipe(
          v.string("inspect related-files needs a repo-relative file"),
          v.nonEmpty("inspect related-files needs a repo-relative file"),
        ),
        { required: true, description: "Repository-relative file" },
      ),
      ...insightOptions,
    }),
    "unexpected-omissions": command({ ...insightOptions, ...scope }),
    "reviewer-suggestions": command({ ...insightOptions, ...scope }),
  }),
});

export type Parsed = import("@argix/describe").InferOutput<typeof cli>;
