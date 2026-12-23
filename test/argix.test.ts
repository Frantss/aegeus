import { describe, expect, test } from "bun:test";
import { inspect, resolveCommand, type CommandInfo } from "@argix/describe";
import { help } from "@argix/runner";
import { render } from "@argix/terminal";
import { parse, UsageError } from "@argix/parse";
import { cli } from "../src/cli/definition";
import { INSIGHT_IDS } from "../src/insights/contracts";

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

  test("insight-specific options may precede inspect", async () => {
    expect(
      await parseData(["--by", "module", "inspect", "redundancy"]),
    ).toMatchObject({ command: "inspect redundancy", by: "module" });
    expect(
      await parseData(["--staged", "inspect", "unexpected-omissions"]),
    ).toMatchObject({ command: "inspect unexpected-omissions", staged: true });
  });

  test("insight-specific options may sit between inspect and the action", async () => {
    expect(
      await parseData([
        "inspect",
        "--base",
        "origin/main",
        "--min-omission-confidence",
        "0.7",
        "reviewer-suggestions",
        "repo",
      ]),
    ).toMatchObject({
      command: "inspect reviewer-suggestions",
      base: "origin/main",
      path: "repo",
      minOmissionConfidence: 0.7,
    });
    expect(
      await parseData([
        "inspect",
        "--owner-threshold=0.6",
        "--inactivity-window",
        "30d",
        "inactive-ownership",
      ]),
    ).toMatchObject({
      command: "inspect inactive-ownership",
      ownerThreshold: 0.6,
      inactivityWindowMs: 30 * 86_400_000,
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
    expect(
      await parseData(["inspect", "related-files", "--", "--help"]),
    ).toMatchObject({ file: "--help" });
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
  test("insight data carries every default and the full config", async () => {
    const command = await parseData([
      "inspect",
      "unexpected-omissions",
      "--staged",
    ]);
    expect(command).toMatchObject({
      command: "inspect unexpected-omissions",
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
      base: undefined,
      ownerThreshold: 0.8,
      minLines: 20,
      minJoint: 5,
      maxCommitFiles: 50,
      minOmissionConfidence: 0.5,
    });
    expect(command).not.toHaveProperty("config");
    expect(Object.keys(command)).not.toContain("file");
  });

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
    const first = await parseData(["inspect", "redundancy", "--include", "a"]);
    const second = await parseData(["inspect", "redundancy"]);
    expect(second).toMatchObject({ include: [] });
    if (first.command !== "inspect redundancy")
      throw new Error("expected redundancy");
    expect(first.include).toEqual(["a"]);
    first.include.push("b");
    expect(await parseData(["inspect", "redundancy"])).toMatchObject({
      include: [],
    });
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
  await expect(parseData([...prefix, "9007199254741"])).rejects.toThrow(
    "is too large",
  );
  await expect(parseData([...prefix, "never"])).rejects.toThrow(
    "expects whole seconds",
  );
  await rejects(["inspect", "modules", "--interval", "1d"]);
});
