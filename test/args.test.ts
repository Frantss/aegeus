import { expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import {
  parseCommand,
  UsageError,
  validate,
  type AnalyzeCommand,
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
