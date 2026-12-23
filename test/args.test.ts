import { expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import {
  parseCommand,
  UsageError,
  validate,
  type AnalyzeCommand,
  type InspectCommand,
  type ReportCommand,
  type ServeCommand,
} from "../src/cli/args";

const messageOf = async (argv: string[]): Promise<string> => {
  try {
    await parseCommand(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as UsageError).message;
  }
  throw new Error(`Expected ${JSON.stringify(argv)} to fail`);
};

const analyze = (
  overrides: Partial<Omit<AnalyzeCommand, "command">> = {},
): AnalyzeCommand => ({
  command: "analyze",
  path: ".",
  ref: "HEAD",
  interval: 604800,
  include: [],
  exclude: [],
  ignoreWhitespace: false,
  workers: 2,
  quiet: false,
  allFiles: false,
  noCache: false,
  ...overrides,
});

test("uses defaults with no arguments", async () => {
  expect(await parseCommand([])).toEqual(analyze());
});

test("accepts a path shorthand and an explicit analyze command", async () => {
  expect(await parseCommand(["src"])).toEqual(analyze({ path: "src" }));
  expect(await parseCommand(["analyze", "src"])).toEqual(
    analyze({ path: "src" }),
  );
  expect(await parseCommand(["analyze"])).toEqual(analyze());
});

test("parses every long option", async () => {
  expect(
    await parseCommand([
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
  ).toEqual(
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
    await parseCommand(["-q", "-o", "out.json", "--ref=dev", "--include=src"]),
  ).toEqual(
    analyze({ quiet: true, output: "out.json", ref: "dev", include: ["src"] }),
  );
  expect(await parseCommand(["-o=out.json"])).toEqual(
    analyze({ output: "out.json" }),
  );
});

test("treats arguments after -- as positionals", async () => {
  expect(await parseCommand(["--", "-weird"])).toEqual(
    analyze({ path: "-weird" }),
  );
  expect(await parseCommand(["analyze", "--", "--quiet"])).toEqual(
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
    expect(await parseCommand(["--interval", raw])).toEqual(
      analyze({ interval: seconds }),
    );
  }
});

test("help wins over version and other arguments", async () => {
  expect(await parseCommand(["--help"])).toEqual({ command: "help" });
  expect(await parseCommand(["-h"])).toEqual({ command: "help" });
  expect(await parseCommand(["analyze", "--help"])).toEqual({
    command: "help",
  });
  expect(await parseCommand(["--version", "--help"])).toEqual({
    command: "help",
  });
});

test("parses version", async () => {
  expect(await parseCommand(["--version"])).toEqual({ command: "version" });
  expect(await parseCommand(["-v"])).toEqual({ command: "version" });
});

test("rejects invalid intervals", async () => {
  for (const raw of ["1.5", "1x", "-1", "abc", ""]) {
    expect(await messageOf(["--interval", raw])).toContain(
      `option '--interval' expects whole seconds`,
    );
  }
});

test("rejects invalid workers", async () => {
  for (const raw of ["2.5", "abc", "-1"]) {
    expect(await messageOf(["--workers", raw])).toContain(
      `option '--workers' expects a whole number`,
    );
  }
  expect(await messageOf(["--workers", "0"])).toContain(
    "workers: must be at least 1",
  );
  expect(await messageOf(["--workers", "65"])).toContain(
    "workers: must be at most 64",
  );
});

test("rejects unknown options", async () => {
  expect(await messageOf(["--nope"])).toContain("unknown option '--nope'");
  expect(await messageOf(["-z"])).toContain("unknown option '-z'");
});

test("rejects missing values", async () => {
  expect(await messageOf(["--ref"])).toContain("option '--ref' needs a value");
  expect(await messageOf(["-o"])).toContain("option '-o' needs a value");
  expect(await messageOf(["--interval"])).toContain(
    "option '--interval' needs a value",
  );
});

test("rejects values on boolean options", async () => {
  expect(await messageOf(["--quiet=true"])).toContain(
    "option '--quiet' does not take a value",
  );
  expect(await messageOf(["-q=1"])).toContain(
    "option '-q' does not take a value",
  );
});

test("rejects extra positionals", async () => {
  expect(await messageOf(["one", "two"])).toContain(
    "unexpected argument 'two'",
  );
  expect(await messageOf(["analyze", "one", "two"])).toContain(
    "unexpected argument 'two'",
  );
});

test("supports async standard schemas", async () => {
  const asyncSchema: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      async validate(value) {
        return typeof value === "string"
          ? { value }
          : { issues: [{ message: "expected a string" }] };
      },
    },
  };

  await expect(validate(asyncSchema, "ok")).resolves.toBe("ok");
  await expect(validate(asyncSchema, 1)).rejects.toThrow("expected a string");
});

const serve = (
  overrides: Partial<Omit<ServeCommand, "command">> = {},
): ServeCommand => ({
  command: "serve",
  path: ".",
  ref: "HEAD",
  interval: 604800,
  include: [],
  exclude: [],
  ignoreWhitespace: false,
  workers: 2,
  quiet: false,
  allFiles: false,
  port: 7272,
  open: true,
  watch: true,
  theme: "system",
  noCache: false,
  ...overrides,
});

const report = (
  overrides: Partial<Omit<ReportCommand, "command">> = {},
): ReportCommand => ({
  command: "report",
  path: ".",
  ref: "HEAD",
  interval: 604800,
  include: [],
  exclude: [],
  ignoreWhitespace: false,
  workers: 2,
  quiet: false,
  allFiles: false,
  output: "aegeus.html",
  format: "html",
  theme: "system",
  noCache: false,
  ...overrides,
});

const inspect = (
  overrides: Partial<Omit<InspectCommand, "command">> = {},
): InspectCommand => ({
  command: "inspect",
  action: "hotspots",
  path: ".",
  ref: "HEAD",
  json: false,
  quiet: false,
  noCache: false,
  ...overrides,
});

test("uses serve defaults and accepts its options", async () => {
  expect(await parseCommand(["serve"])).toEqual(serve());
  expect(await parseCommand(["serve", "src"])).toEqual(serve({ path: "src" }));
  expect(
    await parseCommand([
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
  ).toEqual(
    serve({
      path: "src",
      port: 8080,
      open: false,
      watch: false,
      ref: "main",
      workers: 4,
    }),
  );
  expect(await parseCommand(["--port=9000", "serve"])).toEqual(
    serve({ port: 9000 }),
  );
});

test("uses report defaults and infers the HTML format", async () => {
  expect(await parseCommand(["report"])).toEqual(report());
  expect(await parseCommand(["report", "src"])).toEqual(
    report({ path: "src" }),
  );
  expect(await parseCommand(["report", "--output", "out.html"])).toEqual(
    report({ output: "out.html" }),
  );
  expect(await parseCommand(["report", "-o", "out.htm"])).toEqual(
    report({ output: "out.htm" }),
  );
  expect(
    await parseCommand(["report", "--include", "src", "--exclude", "dist"]),
  ).toEqual(report({ include: ["src"], exclude: ["dist"] }));
});

test("infers PNG from a .png output and defaults to the cohorts chart", async () => {
  expect(await parseCommand(["report", "--output", "out.png"])).toEqual(
    report({ output: "out.png", format: "png", chart: "cohorts" }),
  );
  expect(await parseCommand(["report", "--output", "out.PNG"])).toEqual(
    report({ output: "out.PNG", format: "png", chart: "cohorts" }),
  );
  expect(
    await parseCommand(["report", "--output", "out.png", "--chart", "exts"]),
  ).toEqual(report({ output: "out.png", format: "png", chart: "exts" }));
});

test("writes every chart into a directory when no chart is given", async () => {
  expect(await parseCommand(["report", "--format", "png"])).toEqual(
    report({ output: "aegeus-charts", format: "png" }),
  );
  expect(
    await parseCommand(["report", "--format", "png", "--chart", "dirs"]),
  ).toEqual(report({ output: "aegeus-charts", format: "png", chart: "dirs" }));
  expect(
    await parseCommand(["report", "--format", "png", "--output", "charts"]),
  ).toEqual(report({ output: "charts", format: "png" }));
});

test("rejects options that belong to another command", async () => {
  expect(await messageOf(["serve", "--output", "out"])).toContain(
    "option '--output' is not valid for the serve command",
  );
  expect(await messageOf(["report", "--port", "80"])).toContain(
    "option '--port' is not valid for the report command",
  );
  expect(await messageOf(["analyze", "--chart", "cohorts"])).toContain(
    "option '--chart' is not valid for the analyze command",
  );
  expect(await messageOf(["analyze", "--format", "png"])).toContain(
    "option '--format' is not valid for the analyze command",
  );
});

test("rejects invalid ports", async () => {
  for (const raw of ["0", "65536"]) {
    expect(await messageOf(["serve", "--port", raw])).toContain(
      raw === "0" ? "port: must be at least 1" : "port: must be at most 65535",
    );
  }
  expect(await messageOf(["serve", "--port", "abc"])).toContain(
    "option '--port' expects a whole number",
  );
});

test("accepts shared database options on every analysis command", async () => {
  for (const commandName of ["analyze", "report", "serve", "inspect"]) {
    const prefix =
      commandName === "inspect"
        ? ["inspect", "hotspots", "src"]
        : [commandName, "src"];
    const withDatabase = await parseCommand([
      ...prefix,
      "--database",
      "cache.db",
    ]);
    expect("database" in withDatabase && withDatabase.database).toBe(
      "cache.db",
    );
    expect("noCache" in withDatabase && withDatabase.noCache).toBe(false);
    const withNoCache = await parseCommand([...prefix, "--no-cache"]);
    expect("database" in withNoCache).toBe(false);
    expect("noCache" in withNoCache && withNoCache.noCache).toBe(true);
  }
});

test("rejects empty or conflicting database options", async () => {
  for (const argv of [
    ["--database"],
    ["--database", ""],
    ["--database="],
    ["report", "--database", ""],
  ]) {
    expect(await messageOf(argv)).toContain("database");
  }
  expect(await messageOf(["--no-cache", "--database", "cache.db"])).toContain(
    "option '--no-cache' cannot be used with '--database'",
  );
  expect(
    await messageOf(["inspect", "hotspots", "--no-cache", "--database=db"]),
  ).toContain("option '--no-cache' cannot be used with '--database'");
});

test("parses inspect hotspots and coupling with defaults and options", async () => {
  expect(await parseCommand(["inspect", "hotspots"])).toEqual(inspect());
  expect(await parseCommand(["inspect", "hotspots", "src"])).toEqual(
    inspect({ path: "src" }),
  );
  expect(
    await parseCommand([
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
  ).toEqual(
    inspect({
      path: "src",
      ref: "main",
      limit: 5,
      json: true,
      database: "cache.db",
      quiet: true,
    }),
  );
  expect(await parseCommand(["inspect", "coupling", "src/a.ts"])).toEqual(
    inspect({ action: "coupling", file: "src/a.ts" }),
  );
  expect(
    await parseCommand([
      "inspect",
      "coupling",
      "src/a.ts",
      "repo",
      "--limit=2",
      "--no-cache",
    ]),
  ).toEqual(
    inspect({
      action: "coupling",
      file: "src/a.ts",
      path: "repo",
      limit: 2,
      noCache: true,
    }),
  );
});

test("rejects malformed inspect commands", async () => {
  expect(await messageOf(["inspect"])).toContain(
    "inspect needs a subcommand: hotspots or coupling",
  );
  expect(await messageOf(["inspect", "unknown"])).toContain(
    "unknown inspect subcommand 'unknown'",
  );
  expect(await messageOf(["inspect", "coupling"])).toContain(
    "inspect coupling needs a repo-relative file",
  );
  expect(
    await messageOf(["inspect", "coupling", "a", "repo", "extra"]),
  ).toContain("unexpected argument 'extra'");
  expect(await messageOf(["inspect", "hotspots", "repo", "extra"])).toContain(
    "unexpected argument 'extra'",
  );
  for (const raw of ["0", "-1", "abc", "1.5"]) {
    expect(await messageOf(["inspect", "hotspots", "--limit", raw])).toMatch(
      /option '--limit'|limit:/,
    );
  }
});

test("rejects inspect-only options on other commands and vice versa", async () => {
  for (const argv of [
    ["analyze", "--limit", "5"],
    ["report", "--json"],
    ["serve", "--json"],
    ["inspect", "hotspots", "--output", "out"],
    ["inspect", "hotspots", "--interval", "1d"],
    ["inspect", "coupling", "a.ts", "--chart", "dirs"],
  ]) {
    expect(await messageOf(argv)).toContain("is not valid for the");
  }
});

test("rejects invalid report formats and charts", async () => {
  expect(await messageOf(["report", "--format", "yaml"])).toContain(
    "option '--format' expects 'html' or 'png'",
  );
  expect(await messageOf(["report", "--chart", "nope"])).toContain(
    "option '--chart' expects one of authors, cohorts, domains, dirs, exts, survival",
  );
  expect(await messageOf(["report", "--chart", "cohorts"])).toContain(
    "option '--chart' needs PNG output",
  );
  expect(
    await messageOf(["report", "--output", "out.png", "--format", "html"]),
  ).toContain("output 'out.png' is a PNG file");
  expect(
    await messageOf(["report", "--output", "out.html", "--format", "png"]),
  ).toContain("output 'out.html' is an HTML file");
  expect(await messageOf(["report", "--output", "charts/"])).toContain(
    "output 'charts/' is a directory",
  );
});

test("parses --theme for report and serve and rejects unknown themes", async () => {
  expect(await parseCommand(["report", "--theme", "dark"])).toEqual(
    report({ theme: "dark" }),
  );
  expect(await parseCommand(["serve", "--theme=light"])).toEqual(
    serve({ theme: "light" }),
  );
  expect(await messageOf(["report", "--theme", "neon"])).toContain(
    "theme: must be one of system, light, dark",
  );
  expect(await messageOf(["analyze", "--theme", "dark"])).toContain(
    "option '--theme' is not valid for the analyze command",
  );
});
