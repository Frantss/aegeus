import { describe, expect, test } from "bun:test";
import { inspect, resolveCommand, type CommandInfo } from "@argix/describe";
import { help } from "@argix/runner";
import { render } from "@argix/terminal";
import { parseCommand, UsageError, type InspectCommand } from "../src/cli/args";
import { cli } from "../src/cli/definition";
import { INSIGHT_IDS } from "../src/insights/contracts";

const parseInspect = async (argv: string[]): Promise<InspectCommand> => {
  const command = await parseCommand(argv);
  if (command.command !== "inspect") throw new Error("expected inspect");
  return command;
};

const rejects = async (argv: string[]): Promise<void> => {
  const error = await parseCommand(argv).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(UsageError);
};

describe("options before and around the command", () => {
  test("local options before the command, with split values, still select the command", async () => {
    const command = await parseInspect([
      "--limit",
      "5",
      "--ref",
      "main",
      "inspect",
      "hotspots",
      "repo",
    ]);
    expect(command).toMatchObject({
      action: "hotspots",
      path: "repo",
      limit: 5,
      ref: "main",
    });
    expect(
      await parseCommand(["--workers", "4", "serve", "--port=9000"]),
    ).toMatchObject({
      command: "serve",
      workers: 4,
      port: 9000,
    });
  });

  test("insight-specific options may precede inspect", async () => {
    expect(
      await parseInspect(["--by", "module", "inspect", "redundancy"]),
    ).toMatchObject({ action: "redundancy", by: "module" });
    expect(
      await parseInspect(["--staged", "inspect", "unexpected-omissions"]),
    ).toMatchObject({ action: "unexpected-omissions", staged: true });
  });

  test("insight-specific options may sit between inspect and the action", async () => {
    expect(
      await parseInspect([
        "inspect",
        "--base",
        "origin/main",
        "--min-omission-confidence",
        "0.7",
        "reviewer-suggestions",
        "repo",
      ]),
    ).toMatchObject({
      action: "reviewer-suggestions",
      base: "origin/main",
      path: "repo",
      config: { minOmissionConfidence: 0.7 },
    });
    expect(
      await parseInspect([
        "inspect",
        "--owner-threshold=0.6",
        "--inactivity-window",
        "30d",
        "inactive-ownership",
      ]),
    ).toMatchObject({
      action: "inactive-ownership",
      config: { ownerThreshold: 0.6, inactivityWindowMs: 30 * 86_400_000 },
    });
  });

  test("an option value that looks like a flag or command is still a value", async () => {
    expect(
      await parseInspect(["inspect", "hotspots", "--ref", "-odd"]),
    ).toMatchObject({
      ref: "-odd",
    });
    expect(
      await parseCommand(["--output", "inspect", "analyze"]),
    ).toMatchObject({ command: "analyze", output: "inspect" });
  });

  test("options before the command are validated against the command", async () => {
    await rejects(["--port", "80", "analyze"]);
    await rejects(["--staged", "inspect", "hotspots"]);
    await rejects([
      "--by",
      "file",
      "inspect",
      "unexpected-omissions",
      "--staged",
    ]);
  });
});

describe("end of options", () => {
  test("forwards later tokens as positionals", async () => {
    expect(
      await parseCommand(["analyze", "--", "--not-an-option"]),
    ).toMatchObject({
      command: "analyze",
      path: "--not-an-option",
    });
    expect(await parseCommand(["--", "-dash-dir"])).toMatchObject({
      command: "analyze",
      path: "-dash-dir",
    });
    expect(
      await parseInspect([
        "inspect",
        "coupling",
        "--json",
        "--",
        "-x.ts",
        "repo",
      ]),
    ).toMatchObject({ file: "-x.ts", path: "repo", json: true });
    expect(
      await parseInspect(["inspect", "related-files", "--", "--help"]),
    ).toMatchObject({ file: "--help" });
  });

  test("options after it are not parsed, even with extra positionals", async () => {
    await rejects(["analyze", "--", "a", "--quiet"]);
    expect(
      await parseCommand(["analyze", "--quiet", "--", "repo"]),
    ).toMatchObject({
      quiet: true,
      path: "repo",
    });
  });
});

describe("negations and repeated options", () => {
  test("the last of an option and its negation wins", async () => {
    const openedLast = await parseCommand(["serve", "--no-open", "--open"]);
    const closedLast = await parseCommand(["serve", "--open", "--no-open"]);
    expect(openedLast).toMatchObject({ open: true });
    expect(closedLast).toMatchObject({ open: false });
    expect(
      await parseCommand(["serve", "--no-watch", "--watch", "--no-watch"]),
    ).toMatchObject({ watch: false, open: true });
  });

  test("negations keep their defaults when absent", async () => {
    expect(await parseCommand(["serve"])).toMatchObject({
      open: true,
      watch: true,
    });
    expect(await parseCommand(["serve", "--no-watch"])).toMatchObject({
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
      await parseInspect([
        "inspect",
        "ownership-concentration",
        "--limit",
        "1",
        "--limit=2",
        "--by",
        "file",
        "--by",
        "module",
      ]),
    ).toMatchObject({ limit: 2, by: "module" });
    expect(
      await parseCommand([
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
  test("insight data carries every default and the full config", async () => {
    const command = await parseInspect([
      "inspect",
      "unexpected-omissions",
      "--staged",
    ]);
    expect(command).toEqual({
      command: "inspect",
      action: "unexpected-omissions",
      path: ".",
      ref: "HEAD",
      noCache: false,
      json: false,
      quiet: false,
      include: [],
      exclude: [],
      ignoreWhitespace: false,
      workers: 2,
      allFiles: false,
      staged: true,
      worktree: false,
      config: expect.objectContaining({
        ownerThreshold: 0.8,
        minLines: 20,
        minJoint: 5,
        maxCommitFiles: 50,
        minOmissionConfidence: 0.5,
      }),
    });
    expect(Object.keys(command)).not.toContain("base");
    expect(Object.keys(command)).not.toContain("file");
  });

  test("hotspots and coupling data stay minimal", async () => {
    const hotspots = await parseInspect(["inspect", "hotspots"]);
    expect(hotspots).toEqual({
      command: "inspect",
      action: "hotspots",
      path: ".",
      ref: "HEAD",
      noCache: false,
      json: false,
      quiet: false,
    });
    const coupling = await parseInspect([
      "inspect",
      "coupling",
      "a.ts",
      "--no-cache",
    ]);
    expect(coupling).toEqual({
      ...hotspots,
      action: "coupling",
      file: "a.ts",
      noCache: true,
    });
  });

  test("results do not share mutable arrays between parses", async () => {
    const first = await parseInspect([
      "inspect",
      "redundancy",
      "--include",
      "a",
    ]);
    const second = await parseInspect(["inspect", "redundancy"]);
    expect(second.include).toEqual([]);
    expect(first.include).toEqual(["a"]);
    (first.include as string[]).push("b");
    expect((await parseInspect(["inspect", "redundancy"])).include).toEqual([]);
  });

  test("scope options are only accepted where the action supports them", async () => {
    await rejects(["inspect", "hotspots", "--staged"]);
    await rejects(["inspect", "redundancy", "--worktree"]);
    await rejects(["inspect", "hotspots", "--by", "file"]);
    await rejects(["inspect", "unexpected-omissions"]);
    await rejects([
      "inspect",
      "unexpected-omissions",
      "--staged",
      "--worktree",
    ]);
    await rejects(["inspect", "related-files"]);
  });
});

const CANONICAL_ACTIONS = ["hotspots", "coupling", "modules", ...INSIGHT_IDS];

const plain = (text: Parameters<typeof render>[0]): string => render(text);

const subcommands = async (info: CommandInfo): Promise<CommandInfo[]> =>
  Promise.all(
    info.commands.map((entry) =>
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
    expect([...actions].sort()).toEqual([...CANONICAL_ACTIONS].sort());
  });

  test("scoped flags appear only on the actions that accept them", async () => {
    const omissions = plain(
      await help(cli, ["inspect", "unexpected-omissions"]),
    );
    expect(omissions).toContain("inspect unexpected-omissions");
    for (const flag of ["--staged", "--worktree", "--base"]) {
      expect(omissions).toContain(flag);
    }
    expect(omissions).not.toContain("--by");

    const ownership = plain(
      await help(cli, ["inspect", "ownership-concentration"]),
    );
    expect(ownership).toContain("--by");
    expect(ownership).toContain("--owner-threshold");
    for (const flag of ["--staged", "--worktree", "--base"]) {
      expect(ownership).not.toContain(flag);
    }
  });

  test("aliases and the file argument show in help", async () => {
    const related = plain(await help(cli, ["inspect", "related-files"]));
    expect(related).toContain("inspect related-files");
    expect(related).toMatch(/file/i);
    const hotspots = plain(await help(cli, ["inspect", "hotspots"]));
    expect(hotspots).toContain("--quiet");
    expect(hotspots).toContain("-q");
    expect(hotspots).toContain("--limit");
    expect(hotspots).not.toContain("--owner-threshold");
  });
});

test("inspect durations reject overflow and identify the affected field", async () => {
  const prefix = ["inspect", "modules", "--half-life"];
  await expect(parseCommand([...prefix, "9007199254741"])).rejects.toThrow(
    "is too large",
  );
  await expect(parseCommand([...prefix, "never"])).rejects.toThrow(
    "halfLifeMs: expects whole seconds",
  );
  await rejects(["inspect", "modules", "--interval", "1d"]);
});
