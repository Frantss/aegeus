import { expect, test } from "bun:test";
import { parse, parseRequest, safeParse } from "@argix/parse";
import { THEME_PREFERENCES } from "../src/charts/themes";
import { cli, type Parsed } from "../src/cli/definition";
import { resolveReportOptions } from "../src/cli/report-options";
import { DEFAULT_INTELLIGENCE_CONFIG } from "../src/insights/contracts";

type Command<Name extends Parsed["command"]> = Extract<
  Parsed,
  { command: Name }
>;

const parsed = async (argv: string[]): Promise<Parsed> =>
  (await parse(cli, argv)).data;

const issuesOf = async (argv: string[]) => {
  const result = await safeParse(cli, argv);
  if (result.success) {
    throw new Error(`Expected ${JSON.stringify(argv)} to fail`);
  }
  return result.error.issues;
};

const codesOf = async (argv: string[]) =>
  (await issuesOf(argv)).map((issue) => issue.code);

const messageOf = async (argv: string[]) =>
  (await issuesOf(argv)).map((issue) => issue.message).join("\n");

const validationPathOf = async (argv: string[]) => {
  const issue = (await issuesOf(argv)).find(
    (entry) => entry.code === "validation",
  );
  if (!issue) {
    throw new Error(`Expected a validation issue for ${argv.join(" ")}`);
  }
  return issue.path;
};

const resolveReport = async (argv: string[]) => {
  const data = await parsed(["report", ...argv]);
  if (data.command !== "report") throw new Error("Expected report data");
  return resolveReportOptions(data);
};

const shared = {
  ref: "HEAD",
  quiet: false,
  database: undefined,
  noCache: false,
};

const history = {
  ...shared,
  path: ".",
  include: [],
  exclude: [],
  ignoreWhitespace: false,
  workers: 2,
  allFiles: false,
  interval: 604800,
};

const analyze = (
  overrides: Partial<Command<"analyze">> = {},
): Command<"analyze"> => ({
  command: "analyze",
  ...history,
  output: undefined,
  ...overrides,
});

const serve = (
  overrides: Partial<Command<"serve">> = {},
): Command<"serve"> => ({
  command: "serve",
  ...history,
  theme: "system",
  port: 7272,
  open: true,
  watch: true,
  ...overrides,
});

const report = (
  overrides: Partial<Command<"report">> = {},
): Command<"report"> => ({
  command: "report",
  ...history,
  theme: "system",
  output: undefined,
  format: undefined,
  chart: undefined,
  ...overrides,
});

const hotspots = (
  overrides: Partial<Command<"inspect hotspots">> = {},
): Command<"inspect hotspots"> => ({
  command: "inspect hotspots",
  ...shared,
  path: ".",
  limit: undefined,
  json: false,
  ...overrides,
});

const insight = {
  ...shared,
  path: ".",
  limit: undefined,
  json: false,
  include: [],
  exclude: [],
  ignoreWhitespace: false,
  workers: 2,
  allFiles: false,
  ...DEFAULT_INTELLIGENCE_CONFIG,
};

test("uses defaults with no arguments", async () => {
  expect(await parsed([])).toStrictEqual(analyze());
});

test("accepts a path shorthand and an explicit analyze command", async () => {
  expect(await parsed(["src"])).toStrictEqual(analyze({ path: "src" }));
  expect(await parsed(["analyze", "src"])).toStrictEqual(
    analyze({ path: "src" }),
  );
  expect(await parsed(["analyze"])).toStrictEqual(analyze());
});

test("parses every long option", async () => {
  expect(
    await parsed([
      "analyze",
      "src",
      "--ref",
      "main",
      "--interval",
      "1d",
      "--include",
      "src",
      "--include",
      "lib",
      "--exclude",
      "dist",
      "--ignore-whitespace",
      "--workers",
      "4",
      "--output",
      "out.json",
      "--quiet",
      "--all-files",
    ]),
  ).toStrictEqual(
    analyze({
      path: "src",
      ref: "main",
      interval: 86400,
      include: ["src", "lib"],
      exclude: ["dist"],
      ignoreWhitespace: true,
      workers: 4,
      output: "out.json",
      quiet: true,
      allFiles: true,
    }),
  );
});

test("parses short options and equals values", async () => {
  expect(
    await parsed(["-q", "-o", "out.json", "--ref=dev", "--include=src"]),
  ).toStrictEqual(
    analyze({ quiet: true, output: "out.json", ref: "dev", include: ["src"] }),
  );
});

test("accepts options anywhere around commands", async () => {
  expect(await parsed(["--port=9000", "serve"])).toStrictEqual(
    serve({ port: 9000 }),
  );
  expect(await parsed(["--quiet", "src", "--ref", "dev"])).toStrictEqual(
    analyze({ path: "src", quiet: true, ref: "dev" }),
  );
  expect(await parsed(["inspect", "--json", "hotspots", "src"])).toStrictEqual(
    hotspots({ path: "src", json: true }),
  );
});

test("treats arguments after -- as positionals", async () => {
  expect(await parsed(["--", "-weird"])).toStrictEqual(
    analyze({ path: "-weird" }),
  );
  expect(await parsed(["analyze", "--", "--quiet"])).toStrictEqual(
    analyze({ path: "--quiet" }),
  );
});

test("converts interval units and allows zero", async () => {
  const intervals: Array<[string, number]> = [
    ["0", 0],
    ["30", 30],
    ["45s", 45],
    ["2m", 120],
    ["3h", 10800],
    ["4d", 345600],
    ["1w", 604800],
    ["1W", 604800],
  ];
  for (const [raw, seconds] of intervals) {
    expect(await parsed(["--interval", raw])).toStrictEqual(
      analyze({ interval: seconds }),
    );
  }
});

test("returns generated help requests", async () => {
  for (const argv of [["--help"], ["-h"], ["analyze", "--help"]]) {
    expect((await parseRequest(cli, argv)).kind).toBe("help");
  }
  const request = await parseRequest(cli, ["serve", "--help"]);
  expect(request.kind).toBe("help");
  if (request.kind === "help") expect(request.path).toContain("serve");
});

test("returns version requests for the long name and the v alias", async () => {
  expect((await parseRequest(cli, ["--version"])).kind).toBe("version");
  expect((await parseRequest(cli, ["-v"])).kind).toBe("version");
});

test("returns data requests for ordinary arguments", async () => {
  const request = await parseRequest(cli, ["src"]);
  expect(request.kind).toBe("data");
  if (request.kind === "data") {
    expect(request.data).toStrictEqual(analyze({ path: "src" }));
  }
});

test("rejects invalid intervals", async () => {
  for (const raw of ["1.5", "1x", "-1", "abc", ""]) {
    expect(await validationPathOf(["--interval", raw])).toEqual(["interval"]);
  }
});

test("rejects invalid workers", async () => {
  for (const raw of ["2.5", "abc", "-1", "0", "65"]) {
    expect(await validationPathOf(["--workers", raw])).toEqual(["workers"]);
  }
});

test("rejects unknown options", async () => {
  expect(await codesOf(["--nope"])).toContain("unknown-option");
  expect(await codesOf(["-z"])).toContain("unknown-option");
});

test("rejects missing values", async () => {
  for (const argv of [["--ref"], ["-o"], ["--interval"]]) {
    expect(await codesOf(argv)).toContain("missing-value");
  }
});

test("rejects values on boolean options", async () => {
  expect(await codesOf(["--quiet=true"])).toContain("unexpected-value");
  expect(await codesOf(["-q=1"])).toContain("unexpected-value");
});

test("rejects extra positionals", async () => {
  expect(await codesOf(["one", "two"])).toContain("unexpected-argument");
  expect(await codesOf(["analyze", "one", "two"])).toContain(
    "unexpected-argument",
  );
});

test("uses serve defaults and accepts its options", async () => {
  expect(await parsed(["serve"])).toStrictEqual(serve());
  expect(await parsed(["serve", "src"])).toStrictEqual(serve({ path: "src" }));
  expect(
    await parsed([
      "serve",
      "src",
      "--port",
      "8080",
      "--no-open",
      "--no-watch",
      "--ref",
      "main",
      "--workers",
      "4",
    ]),
  ).toStrictEqual(
    serve({
      path: "src",
      port: 8080,
      open: false,
      watch: false,
      ref: "main",
      workers: 4,
    }),
  );
});

test("rejects invalid ports", async () => {
  for (const raw of ["0", "65536", "abc"]) {
    expect(await validationPathOf(["serve", "--port", raw])).toEqual(["port"]);
  }
});

test("parses report options without resolving output defaults", async () => {
  expect(await parsed(["report"])).toStrictEqual(report());
  expect(await parsed(["report", "src"])).toStrictEqual(
    report({ path: "src" }),
  );
  expect(
    await parsed([
      "report",
      "--include",
      "src",
      "--exclude",
      "dist",
      "-o",
      "out.png",
      "--format",
      "png",
      "--chart",
      "exts",
    ]),
  ).toStrictEqual(
    report({
      include: ["src"],
      exclude: ["dist"],
      output: "out.png",
      format: "png",
      chart: "exts",
    }),
  );
});

test("resolves report defaults and infers the HTML format", async () => {
  expect(await resolveReport([])).toEqual({
    output: "aegeus.html",
    format: "html",
  });
  expect(await resolveReport(["--output", "out.html"])).toEqual({
    output: "out.html",
    format: "html",
  });
  expect(await resolveReport(["-o", "out.htm"])).toEqual({
    output: "out.htm",
    format: "html",
  });
});

test("infers PNG from a .png output and defaults to the cohorts chart", async () => {
  expect(await resolveReport(["--output", "out.png"])).toEqual({
    output: "out.png",
    format: "png",
    chart: "cohorts",
  });
  expect(await resolveReport(["--output", "out.PNG"])).toEqual({
    output: "out.PNG",
    format: "png",
    chart: "cohorts",
  });
  expect(
    await resolveReport(["--output", "out.png", "--chart", "exts"]),
  ).toEqual({ output: "out.png", format: "png", chart: "exts" });
});

test("writes every chart into a directory when no chart is given", async () => {
  expect(await resolveReport(["--format", "png"])).toEqual({
    output: "aegeus-charts",
    format: "png",
  });
  expect(await resolveReport(["--format", "png", "--chart", "dirs"])).toEqual({
    output: "aegeus-charts",
    format: "png",
    chart: "dirs",
  });
  expect(
    await resolveReport(["--format", "png", "--output", "charts"]),
  ).toEqual({ output: "charts", format: "png" });
});

test("rejects report output combinations that contradict each other", async () => {
  await expect(resolveReport(["--chart", "cohorts"])).rejects.toThrow(
    "option '--chart' needs PNG output",
  );
  await expect(
    resolveReport(["--output", "out.png", "--format", "html"]),
  ).rejects.toThrow("output 'out.png' is a PNG file");
  await expect(
    resolveReport(["--output", "out.html", "--format", "png"]),
  ).rejects.toThrow("output 'out.html' is an HTML file");
  await expect(resolveReport(["--output", "charts/"])).rejects.toThrow(
    "output 'charts/' is a directory",
  );
});

test("rejects invalid report formats and charts", async () => {
  expect(await validationPathOf(["report", "--format", "yaml"])).toEqual([
    "format",
  ]);
  expect(await validationPathOf(["report", "--chart", "nope"])).toEqual([
    "chart",
  ]);
});

test("rejects options that belong to another command", async () => {
  for (const argv of [
    ["serve", "--output", "out"],
    ["report", "--port", "80"],
    ["analyze", "--chart", "cohorts"],
    ["analyze", "--format", "png"],
    ["analyze", "--limit", "5"],
    ["report", "--json"],
    ["serve", "--json"],
    ["inspect", "hotspots", "--output", "out"],
    ["inspect", "hotspots", "--interval", "1d"],
    ["inspect", "coupling", "a.ts", "--chart", "dirs"],
  ]) {
    expect(await codesOf(argv)).toContain("unknown-option");
  }
});

test("accepts shared database options on every analysis command", async () => {
  for (const prefix of [
    ["analyze", "src"],
    ["report", "src"],
    ["serve", "src"],
    ["inspect", "hotspots", "src"],
  ]) {
    expect(await parsed([...prefix, "--database", "cache.db"])).toMatchObject({
      database: "cache.db",
      noCache: false,
    });
    expect(await parsed([...prefix, "--no-cache"])).toMatchObject({
      database: undefined,
      noCache: true,
    });
  }
});

test("rejects empty or conflicting database options", async () => {
  expect(await codesOf(["--database"])).toContain("missing-value");
  for (const argv of [
    ["--database", ""],
    ["--database="],
    ["report", "--database", ""],
  ]) {
    expect(await validationPathOf(argv)).toEqual(["database"]);
  }
  for (const argv of [
    ["--no-cache", "--database", "cache.db"],
    ["inspect", "hotspots", "--no-cache", "--database=db"],
  ]) {
    expect(await messageOf(argv)).toContain(
      "option '--no-cache' cannot be used with '--database'",
    );
  }
});

test("parses inspect hotspots and coupling with defaults and options", async () => {
  expect(await parsed(["inspect", "hotspots"])).toStrictEqual(hotspots());
  expect(await parsed(["inspect", "hotspots", "src"])).toStrictEqual(
    hotspots({ path: "src" }),
  );
  expect(
    await parsed([
      "inspect",
      "hotspots",
      "src",
      "--ref",
      "main",
      "--limit",
      "5",
      "--json",
      "--database",
      "cache.db",
      "--quiet",
    ]),
  ).toStrictEqual(
    hotspots({
      path: "src",
      ref: "main",
      limit: 5,
      json: true,
      database: "cache.db",
      quiet: true,
    }),
  );
  expect(await parsed(["inspect", "coupling", "src/a.ts"])).toStrictEqual({
    command: "inspect coupling",
    ...shared,
    file: "src/a.ts",
    path: ".",
    limit: undefined,
    json: false,
  });
  expect(
    await parsed([
      "inspect",
      "coupling",
      "src/a.ts",
      "repo",
      "--limit=2",
      "--no-cache",
    ]),
  ).toStrictEqual({
    command: "inspect coupling",
    ...shared,
    noCache: true,
    file: "src/a.ts",
    path: "repo",
    limit: 2,
    json: false,
  });
});

test("rejects malformed inspect commands", async () => {
  expect(await codesOf(["inspect"])).toContain("missing-command");
  expect(await codesOf(["inspect", "unknown"])).toContain("unknown-command");
  expect(await messageOf(["inspect", "coupling"])).toContain(
    "inspect coupling needs a repo-relative file",
  );
  expect(
    await codesOf(["inspect", "coupling", "a", "repo", "extra"]),
  ).toContain("unexpected-argument");
  expect(await codesOf(["inspect", "hotspots", "repo", "extra"])).toContain(
    "unexpected-argument",
  );
  for (const raw of ["0", "-1", "abc", "1.5"]) {
    expect(
      await validationPathOf(["inspect", "hotspots", "--limit", raw]),
    ).toEqual(["limit"]);
  }
});

test("parses inspect insights with default intelligence config", async () => {
  expect(await parsed(["inspect", "modules"])).toStrictEqual({
    command: "inspect modules",
    ...insight,
  });
  expect(await parsed(["inspect", "hotspot-drift", "repo"])).toStrictEqual({
    command: "inspect hotspot-drift",
    ...insight,
    path: "repo",
  });
});

test("parses every intelligence config option", async () => {
  expect(
    await parsed([
      "inspect",
      "active-hotspots",
      "--owner-threshold",
      "0.6",
      "--min-lines",
      "10",
      "--inactivity-window",
      "30d",
      "--activity-window",
      "2w",
      "--half-life",
      "90d",
      "--drift-window",
      "60d",
      "--min-joint",
      "2",
      "--max-commit-files",
      "25",
      "--min-window-touches",
      "1",
      "--min-coupling-delta",
      "0.25",
      "--min-omission-confidence",
      "0.75",
    ]),
  ).toStrictEqual({
    command: "inspect active-hotspots",
    ...insight,
    ownerThreshold: 0.6,
    minLines: 10,
    inactivityWindowMs: 30 * 86_400_000,
    activityWindowMs: 14 * 86_400_000,
    halfLifeMs: 90 * 86_400_000,
    driftWindowMs: 60 * 86_400_000,
    minJoint: 2,
    maxCommitFiles: 25,
    minWindowTouches: 1,
    minCouplingDelta: 0.25,
    minOmissionConfidence: 0.75,
  });
});

test("rejects invalid intelligence config values", async () => {
  const cases: Array<[string, string, string]> = [
    ["--owner-threshold", "1.5", "ownerThreshold"],
    ["--owner-threshold", "abc", "ownerThreshold"],
    ["--min-lines", "-1", "minLines"],
    ["--inactivity-window", "1x", "inactivityWindowMs"],
    ["--max-commit-files", "0", "maxCommitFiles"],
    ["--min-coupling-delta", "2", "minCouplingDelta"],
    ["--min-omission-confidence", "-0.1", "minOmissionConfidence"],
  ];
  for (const [flag, raw, key] of cases) {
    expect(await validationPathOf(["inspect", "modules", flag, raw])).toEqual([
      key,
    ]);
  }
});

test("accepts the by grouping only for insights that support it", async () => {
  for (const action of [
    "ownership-concentration",
    "redundancy",
    "inactive-ownership",
    "change-amplification",
  ]) {
    expect(await parsed(["inspect", action, "--by", "module"])).toMatchObject({
      command: `inspect ${action}`,
      by: "module",
    });
    expect(await parsed(["inspect", action])).toMatchObject({ by: undefined });
  }
  expect(
    await validationPathOf(["inspect", "redundancy", "--by", "dir"]),
  ).toEqual(["by"]);
  expect(await codesOf(["inspect", "modules", "--by", "file"])).toContain(
    "unknown-option",
  );
});

test("parses related-files with its required file", async () => {
  expect(
    await parsed([
      "inspect",
      "related-files",
      "src/a.ts",
      "repo",
      "--limit",
      "3",
    ]),
  ).toStrictEqual({
    command: "inspect related-files",
    ...insight,
    file: "src/a.ts",
    path: "repo",
    limit: 3,
  });
  expect(await messageOf(["inspect", "related-files"])).toContain(
    "inspect related-files needs a repo-relative file",
  );
  expect(await messageOf(["inspect", "related-files", ""])).toContain(
    "inspect related-files needs a repo-relative file",
  );
});

test("parses change scopes for scoped insights", async () => {
  for (const action of [
    "unexpected-omissions",
    "reviewer-suggestions",
  ] as const) {
    expect(await parsed(["inspect", action, "--staged"])).toStrictEqual({
      command: `inspect ${action}`,
      ...insight,
      staged: true,
      worktree: false,
      base: undefined,
    });
    expect(await parsed(["inspect", action, "--worktree"])).toMatchObject({
      staged: false,
      worktree: true,
      base: undefined,
    });
    expect(
      await parsed(["inspect", action, "--base", "main", "--ref", "feature"]),
    ).toMatchObject({
      staged: false,
      worktree: false,
      base: "main",
      ref: "feature",
    });
  }
});

test("requires exactly one change scope", async () => {
  for (const action of [
    "unexpected-omissions",
    "reviewer-suggestions",
  ] as const) {
    expect(await messageOf(["inspect", action])).toContain(
      `inspect ${action} needs a scope: --staged, --worktree, or --base <ref>`,
    );
    for (const extra of [
      ["--staged", "--worktree"],
      ["--staged", "--base", "main"],
      ["--worktree", "--base", "main"],
    ]) {
      expect(await messageOf(["inspect", action, ...extra])).toContain(
        "options '--staged', '--worktree', and '--base' cannot be combined",
      );
    }
  }
  expect(
    await validationPathOf(["inspect", "unexpected-omissions", "--base", ""]),
  ).toEqual(["base"]);
  expect(await codesOf(["inspect", "modules", "--staged"])).toContain(
    "unknown-option",
  );
});

test("parses every theme for report and serve", async () => {
  for (const theme of THEME_PREFERENCES) {
    expect(await parsed(["report", "--theme", theme])).toStrictEqual(
      report({ theme }),
    );
    expect(await parsed(["serve", `--theme=${theme}`])).toStrictEqual(
      serve({ theme }),
    );
  }
});

test("rejects invalid themes and themes on other commands", async () => {
  expect(await validationPathOf(["report", "--theme", "neon"])).toEqual([
    "theme",
  ]);
  expect(await validationPathOf(["serve", "--theme", "neon"])).toEqual([
    "theme",
  ]);
  expect(await codesOf(["analyze", "--theme", "dark"])).toContain(
    "unknown-option",
  );
  expect(await codesOf(["inspect", "modules", "--theme", "dark"])).toContain(
    "unknown-option",
  );
});
