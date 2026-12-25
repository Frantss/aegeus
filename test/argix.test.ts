import { describe, expect, test } from "vite-plus/test";
import { inspect, resolveCommand, type CommandInfo } from "@argix/describe";
import { help } from "@argix/runner";
import { render } from "@argix/terminal";
import { parse, UsageError } from "@argix/parse";
import { cli } from "../src/cli/definition";

const parseData = async (argv: string[]) => (await parse(cli, argv)).data;

const rejects = async (argv: string[]) => {
  await expect(parseData(argv)).rejects.toBeInstanceOf(UsageError);
};

describe("options before and around the command", () => {
  test("local options before the command, with split values, still select the command", async () => {
    const command = await parseData([
      "--limit",
      "5",
      "--ref",
      "main",
      "inspect",
      "hotspots",
      "repo",
    ]);
    expect(command).toMatchObject({
      command: "inspect hotspots",
      path: "repo",
      limit: 5,
      ref: "main",
    });
    expect(
      await parseData(["--workers", "4", "serve", "--port=9000"]),
    ).toMatchObject({
      command: "serve",
      workers: 4,
      port: 9000,
    });
  });

  test("an option value that looks like a flag or command is still a value", async () => {
    expect(
      await parseData(["inspect", "hotspots", "--ref", "-odd"]),
    ).toMatchObject({
      ref: "-odd",
    });
    expect(await parseData(["--output", "inspect", "analyze"])).toMatchObject({
      command: "analyze",
      output: "inspect",
    });
  });

  test("options before the command are validated against the command", async () => {
    await rejects(["--port", "80", "analyze"]);
    await rejects(["--staged", "inspect", "hotspots"]);
  });
});

describe("end of options", () => {
  test("forwards later tokens as positionals", async () => {
    expect(await parseData(["analyze", "--", "--not-an-option"])).toMatchObject(
      {
        command: "analyze",
        path: "--not-an-option",
      },
    );
    expect(await parseData(["--", "-dash-dir"])).toMatchObject({
      command: "analyze",
      path: "-dash-dir",
    });
    expect(
      await parseData(["inspect", "coupling", "--json", "--", "-x.ts", "repo"]),
    ).toMatchObject({ file: "-x.ts", path: "repo", json: true });
  });

  test("options after it are not parsed, even with extra positionals", async () => {
    await rejects(["analyze", "--", "a", "--quiet"]);
    expect(await parseData(["analyze", "--quiet", "--", "repo"])).toMatchObject(
      {
        quiet: true,
        path: "repo",
      },
    );
  });
});

describe("negations and repeated options", () => {
  test("the last of an option and its negation wins", async () => {
    const openedLast = await parseData(["serve", "--no-open", "--open"]);
    const closedLast = await parseData(["serve", "--open", "--no-open"]);
    expect(openedLast).toMatchObject({ open: true });
    expect(closedLast).toMatchObject({ open: false });
    expect(
      await parseData(["serve", "--no-watch", "--watch", "--no-watch"]),
    ).toMatchObject({ watch: false, open: true });
  });

  test("negations keep their defaults when absent", async () => {
    expect(await parseData(["serve"])).toMatchObject({
      open: true,
      watch: true,
    });
    expect(await parseData(["serve", "--no-watch"])).toMatchObject({
      open: true,
      watch: false,
    });
  });

  test("negations and flags reject attached values", async () => {
    await rejects(["serve", "--no-open=true"]);
    await rejects(["analyze", "--quiet=false"]);
  });

  test("single-value options use the last value and lists accumulate", async () => {
    expect(
      await parseData([
        "analyze",
        "--include",
        "a",
        "--include=b",
        "--exclude",
        "c",
        "-o",
        "x",
        "--output",
        "y",
      ]),
    ).toMatchObject({ include: ["a", "b"], exclude: ["c"], output: "y" });
  });
});

describe("parsed data shape", () => {
  test("hotspots and coupling data stay minimal", async () => {
    const hotspots = await parseData(["inspect", "hotspots"]);
    if (hotspots.command !== "inspect hotspots")
      throw new Error("expected hotspots");
    expect(hotspots).toEqual({
      database: undefined,
      limit: undefined,
      command: "inspect hotspots",
      path: ".",
      ref: "HEAD",
      noCache: false,
      json: false,
      quiet: false,
    });
    const coupling = await parseData([
      "inspect",
      "coupling",
      "a.ts",
      "--no-cache",
    ]);
    expect(coupling).toEqual({
      ...hotspots,
      command: "inspect coupling",
      file: "a.ts",
      noCache: true,
    });
  });

  test("results do not share mutable arrays between parses", async () => {
    const first = await parseData(["analyze", "--include", "a"]);
    const second = await parseData(["analyze"]);
    expect(second).toMatchObject({ include: [] });
    if (first.command !== "analyze") throw new Error("expected analyze");
    expect(first.include).toEqual(["a"]);
    first.include.push("b");
    expect(await parseData(["analyze"])).toMatchObject({
      include: [],
    });
  });
});

const CANONICAL_ACTIONS = ["hotspots", "coupling"];

const plain = (text: Parameters<typeof render>[0]): string => render(text);

const subcommands = async (info: CommandInfo): Promise<CommandInfo[]> =>
  Promise.all(
    info.commands.map(async (entry) =>
      entry.kind === "lazy" ? resolveCommand(entry) : entry,
    ),
  );

describe("cli definition", () => {
  test("exposes the canonical command tree", async () => {
    const root = inspect(cli);
    const top = await subcommands(root);
    expect(top.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["analyze", "serve", "report", "inspect"]),
    );
    const inspectInfo = top.find((entry) => entry.name === "inspect")!;
    const actions = (await subcommands(inspectInfo)).map((entry) => entry.name);
    expect(actions).toHaveLength(CANONICAL_ACTIONS.length);
    expect(actions).toEqual(expect.arrayContaining(CANONICAL_ACTIONS));
  });

  test("aliases and the file argument show in help", async () => {
    const coupling = plain(await help(cli, ["inspect", "coupling"]));
    expect(coupling).toContain("inspect coupling");
    expect(coupling).toMatch(/file/i);
    const hotspots = plain(await help(cli, ["inspect", "hotspots"]));
    expect(hotspots).toContain("--quiet");
    expect(hotspots).toContain("-q");
    expect(hotspots).toContain("--limit");
    expect(hotspots).not.toContain("--owner-threshold");
  });
});
