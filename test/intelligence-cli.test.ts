import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  INSPECT_INSIGHT_ACTIONS,
  USAGE,
  parseCommand,
  UsageError,
} from "../src/cli/args";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  INSIGHT_IDS,
  type InsightRunReport,
} from "../src/insights/contracts";
import { formatInsightCoverage } from "../src/cli/intelligence";

const root = join(import.meta.dir, "..");
const cli = join(root, "src", "cli", "main.ts");
const defaultCacheHome = mkdtempSync(join(tmpdir(), "aegeus-intel-cache-"));
afterAll(() => rm(defaultCacheHome, { recursive: true, force: true }));

const runCli = (args: string[], environment: Record<string, string> = {}) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      XDG_CACHE_HOME: defaultCacheHome,
      ...environment,
    },
  });

const messageOf = async (argv: string[]): Promise<string> => {
  try {
    await parseCommand(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as UsageError).message;
  }
  throw new Error(`Expected ${JSON.stringify(argv)} to fail`);
};

type Files = Record<string, string>;

async function writeFiles(directory: string, files: Files): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(directory, relative);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

async function withRepository(
  callback: (fixture: {
    readonly path: string;
    readonly git: (...args: string[]) => string;
    readonly commit: (
      files: Files,
      message: string,
      date: string,
    ) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-intel-cli-"));
  try {
    const git = (...args: string[]): string => {
      const result = spawnSync("git", args, {
        cwd: directory,
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC" },
      });
      if (result.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
      }
      return result.stdout.trim();
    };
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Secret Person");
    git("config", "user.email", "very.secret@example.com");
    git("config", "core.autocrlf", "false");

    const commit = async (
      files: Files,
      message: string,
      date: string,
    ): Promise<void> => {
      await writeFiles(directory, files);
      git("add", "-A");
      const result = spawnSync(
        "git",
        ["commit", "-q", "-m", message, "--date", date, "--no-gpg-sign"],
        {
          cwd: directory,
          encoding: "utf8",
          env: {
            ...process.env,
            TZ: "UTC",
            GIT_AUTHOR_DATE: date,
            GIT_COMMITTER_DATE: date,
          },
        },
      );
      if (result.status !== 0) {
        throw new Error(`git commit failed: ${result.stderr}`);
      }
    };

    const lines =
      Array.from({ length: 25 }, (_, index) => `line ${index + 1}`).join("\n") +
      "\n";
    await commit(
      {
        "src/a.ts": lines,
        "lib/b.ts": "export const b = 1;\n",
      },
      "base",
      "2024-01-01T00:00:00Z",
    );
    await commit(
      {
        "src/a.ts": lines + "line 26\n",
        "lib/b.ts": "export const b = 2;\n",
      },
      "update",
      "2024-01-02T00:00:00Z",
    );
    await callback({ path: directory, git, commit });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("help documents modules, every insight id, and the new inspect options", () => {
  expect(USAGE).toContain("aegeus inspect modules");
  for (const action of INSPECT_INSIGHT_ACTIONS) expect(USAGE).toContain(action);
  for (const flag of [
    "--by",
    "--staged",
    "--worktree",
    "--base",
    "--include",
    "--exclude",
    "--all-files",
    "--ignore-whitespace",
    "--workers",
    "--owner-threshold",
    "--min-lines",
    "--inactivity-window",
    "--activity-window",
    "--half-life",
    "--drift-window",
    "--min-joint",
    "--max-commit-files",
    "--min-window-touches",
    "--min-coupling-delta",
    "--min-omission-confidence",
  ]) {
    expect(USAGE).toContain(flag);
  }
});

test("parses modules with defaults and every insight action", async () => {
  expect(INSIGHT_IDS).toHaveLength(12);
  expect(await parseCommand(["inspect", "modules"])).toEqual({
    command: "inspect",
    action: "modules",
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
    staged: false,
    worktree: false,
    config: DEFAULT_INTELLIGENCE_CONFIG,
  });

  for (const action of INSIGHT_IDS) {
    const scopeAction =
      action === "unexpected-omissions" || action === "reviewer-suggestions";
    const argv =
      action === "related-files"
        ? ["inspect", action, "src/a.ts", "repo"]
        : scopeAction
          ? ["inspect", action, "repo", "--worktree"]
          : ["inspect", action, "repo"];
    const command = await parseCommand(argv);
    expect(command.command).toBe("inspect");
    if (command.command !== "inspect") throw new Error("unreachable");
    expect(command.action).toBe(action);
    expect(command.path).toBe("repo");
    if (action === "related-files") expect(command.file).toBe("src/a.ts");
    if (scopeAction) expect(command.worktree).toBe(true);
  }
});

test("parses insight filters, grouping, caching, scope, and thresholds", async () => {
  const command = await parseCommand([
    "inspect",
    "ownership-concentration",
    "repo",
    "--ref",
    "main",
    "--limit",
    "5",
    "--json",
    "--quiet",
    "--include",
    "src",
    "--exclude",
    "dist",
    "--ignore-whitespace",
    "--all-files",
    "--workers",
    "4",
    "--by",
    "module",
    "--database",
    "cache.db",
    "--owner-threshold",
    "0.9",
    "--min-lines",
    "10",
    "--inactivity-window",
    "30d",
    "--activity-window",
    "2w",
    "--half-life",
    "1d",
    "--drift-window",
    "12h",
    "--min-joint",
    "7",
    "--max-commit-files",
    "20",
    "--min-window-touches",
    "4",
    "--min-coupling-delta",
    "0.2",
    "--min-omission-confidence",
    "0.6",
  ]);
  if (command.command !== "inspect") throw new Error("unreachable");
  expect(command).toMatchObject({
    action: "ownership-concentration",
    path: "repo",
    ref: "main",
    limit: 5,
    json: true,
    quiet: true,
    include: ["src"],
    exclude: ["dist"],
    ignoreWhitespace: true,
    allFiles: true,
    workers: 4,
    by: "module",
    database: "cache.db",
    noCache: false,
  });
  expect(command.config).toEqual({
    ownerThreshold: 0.9,
    minLines: 10,
    inactivityWindowMs: 30 * 86_400_000,
    activityWindowMs: 14 * 86_400_000,
    halfLifeMs: 86_400_000,
    driftWindowMs: 12 * 3_600_000,
    minJoint: 7,
    maxCommitFiles: 20,
    minWindowTouches: 4,
    minCouplingDelta: 0.2,
    minOmissionConfidence: 0.6,
  });

  const scoped = await parseCommand([
    "inspect",
    "unexpected-omissions",
    "repo",
    "--base",
    "main",
    "--ref",
    "feature",
  ]);
  if (scoped.command !== "inspect") throw new Error("unreachable");
  expect(scoped.base).toBe("main");
  expect(scoped.ref).toBe("feature");
  expect(scoped.staged).toBe(false);
  expect(scoped.worktree).toBe(false);
});

test("rejects invalid insight options and validates --by, scope, and thresholds", async () => {
  expect(
    await messageOf(["inspect", "active-hotspots", "--by", "module"]),
  ).toContain("is not valid for the inspect active-hotspots action");
  expect(await messageOf(["inspect", "modules", "--staged"])).toContain(
    "is not valid for the inspect modules action",
  );
  expect(
    await messageOf(["inspect", "unexpected-omissions", "--by", "module"]),
  ).toContain("is not valid for the inspect unexpected-omissions action");
  expect(
    await messageOf(["inspect", "unexpected-omissions", "repo"]),
  ).toContain("needs a scope");
  expect(
    await messageOf([
      "inspect",
      "reviewer-suggestions",
      "--staged",
      "--worktree",
    ]),
  ).toContain("cannot be combined");
  expect(await messageOf(["inspect", "related-files"])).toContain(
    "inspect related-files needs a repo-relative file",
  );
  expect(await messageOf(["inspect", "related-files", ""])).toContain(
    "inspect related-files needs a repo-relative file",
  );
  expect(
    await messageOf(["inspect", "ownership-concentration", "--by", "nope"]),
  ).toContain("option '--by' expects 'file' or 'module'");
  expect(
    await messageOf([
      "inspect",
      "ownership-concentration",
      "--owner-threshold",
      "1.5",
    ]),
  ).toContain("must be between 0 and 1");
  expect(
    await messageOf([
      "inspect",
      "ownership-concentration",
      "--owner-threshold",
      "abc",
    ]),
  ).toContain("expects a number");
  expect(
    await messageOf([
      "inspect",
      "ownership-concentration",
      "--min-lines",
      "2.5",
    ]),
  ).toContain("expects a whole number");
  expect(
    await messageOf(["inspect", "module-coupling", "--max-commit-files", "0"]),
  ).toContain("must be at least 1");
  expect(
    await messageOf(["inspect", "active-hotspots", "--half-life", "soon"]),
  ).toContain("expects whole seconds");

  expect(
    await messageOf(["inspect", "hotspots", "--include", "src"]),
  ).toContain("is not valid for the inspect hotspots action");
  expect(
    await messageOf(["inspect", "coupling", "a.ts", "--worktree"]),
  ).toContain("is not valid for the inspect coupling action");
  expect(await messageOf(["inspect", "modules", "--output", "out"])).toContain(
    "is not valid for the inspect command",
  );
  expect(await messageOf(["analyze", "--by", "module"])).toContain(
    "is not valid for the analyze command",
  );
});

test("modules prints grouped names with full file lists and JSON without email leaks", async () => {
  await withRepository(async ({ path }) => {
    const json = runCli(["inspect", "modules", path, "--json"]);
    expect(json.status).toBe(0);
    expect(json.stderr).toBe("");
    expect(json.stdout).not.toContain("very.secret@example.com");
    const report = JSON.parse(json.stdout) as {
      action: string;
      items: { name: string; files: string[] }[];
    };
    expect(report.action).toBe("modules");
    expect(report.items.some((item) => item.files.includes("src/a.ts"))).toBe(
      true,
    );
    expect(report.items.some((item) => item.files.includes("lib/b.ts"))).toBe(
      true,
    );

    const text = runCli(["inspect", "modules", path]);
    expect(text.status).toBe(0);
    expect(text.stderr).toBe("");
    expect(text.stdout).not.toContain("very.secret@example.com");
    expect(text.stdout).toContain("src\n  src/a.ts");
    expect(text.stdout).toContain("lib\n  lib/b.ts");
    expect(text.stdout).not.toMatch(/\b\d+\s+files?\b/i);
    expect(text.stdout).not.toContain("config");
    expect(text.stdout).not.toContain("provenance");
    expect(text.stdout).not.toContain("coverage");

    const limitedJson = runCli([
      "inspect",
      "modules",
      path,
      "--json",
      "--limit",
      "1",
    ]);
    expect(limitedJson.status).toBe(0);
    const limitedReport = JSON.parse(limitedJson.stdout) as {
      items: unknown[];
    };
    expect(limitedReport.items).toHaveLength(1);

    const limitedText = runCli(["inspect", "modules", path, "--limit", "1"]);
    expect(limitedText.status).toBe(0);
    expect(limitedText.stdout).toContain("lib\n  lib/b.ts");
    expect(limitedText.stdout).not.toContain("src/a.ts");
  });
}, 30000);

test("insights print JSON and concise text without email leaks", async () => {
  await withRepository(async ({ path }) => {
    const ownershipJson = runCli([
      "inspect",
      "ownership-concentration",
      path,
      "--json",
      "--min-lines",
      "1",
      "--owner-threshold",
      "0.5",
    ]);
    expect(ownershipJson.status).toBe(0);
    expect(ownershipJson.stderr).toBe("");
    expect(ownershipJson.stdout).not.toContain("very.secret@example.com");
    const ownership = JSON.parse(ownershipJson.stdout) as {
      action: string;
      items: unknown[];
    };
    expect(ownership.action).toBe("ownership-concentration");
    expect(ownership.items.length).toBeGreaterThan(0);
    const report = JSON.parse(
      ownershipJson.stdout,
    ) as InsightRunReport<unknown>;
    if (report.ownership.status !== "collected")
      throw new Error("missing ownership");
    const coverageNotice = formatInsightCoverage({
      ...report,
      provenance: {
        ...report.provenance,
        anchorSkew: { commitCount: 2, maxMs: 1000 },
      },
      ownership: {
        status: "collected",
        coverage: {
          ...report.ownership.coverage,
          missingFiles: ["lost.ts"],
          unknownLines: 7,
        },
      },
    });
    expect(coverageNotice).toContain("missing files: 1; unknown lines: 7");
    expect(coverageNotice).toContain("Clock skew: 2 commits");

    const ownershipText = runCli([
      "inspect",
      "ownership-concentration",
      path,
      "--min-lines",
      "1",
      "--owner-threshold",
      "0.5",
    ]);
    expect(ownershipText.status).toBe(0);
    expect(ownershipText.stdout).not.toContain("very.secret@example.com");
    expect(ownershipText.stdout).toContain("src/a.ts");
    expect(ownershipText.stderr).toContain("Anchor:");
    expect(ownershipText.stderr).toContain("first-parent touch events:");
    expect(ownershipText.stderr).toContain("missing files");
    expect(ownershipText.stderr).toContain("unknown lines");
    expect(ownershipText.stderr).toContain("Module membership: fixed");

    const quietOwnership = runCli([
      "inspect",
      "ownership-concentration",
      path,
      "--min-lines",
      "1",
      "--owner-threshold",
      "0.5",
      "--quiet",
    ]);
    expect(quietOwnership.status).toBe(0);
    expect(quietOwnership.stderr).toBe("");
    expect(quietOwnership.stdout).toBe(ownershipText.stdout);

    const relatedJson = runCli([
      "inspect",
      "related-files",
      "src/a.ts",
      path,
      "--json",
      "--min-joint",
      "1",
    ]);
    expect(relatedJson.status).toBe(0);
    expect(relatedJson.stderr).toBe("");
    expect(relatedJson.stdout).not.toContain("very.secret@example.com");
    const related = JSON.parse(relatedJson.stdout) as {
      action: string;
      items: { path: string }[];
    };
    expect(related.action).toBe("related-files");
    expect(related.items.map((item) => item.path)).toContain("lib/b.ts");

    const relatedText = runCli([
      "inspect",
      "related-files",
      "src/a.ts",
      path,
      "--min-joint",
      "1",
    ]);
    expect(relatedText.status).toBe(0);
    expect(relatedText.stdout).toContain("lib/b.ts");
    expect(relatedText.stderr).toContain("Co-change events:");
    expect(relatedText.stderr).toContain("merges excluded");
    expect(relatedText.stderr).toContain("oversized commits excluded:");
    expect(relatedText.stderr).not.toContain("Blame rows:");

    const emptyRelated = runCli([
      "inspect",
      "related-files",
      "missing.ts",
      path,
      "--min-joint",
      "1",
    ]);
    expect(emptyRelated.status).toBe(0);
    expect(emptyRelated.stdout).toBe("");
    expect(emptyRelated.stderr).toContain("Co-change events:");

    await writeFiles(path, { "src/a.ts": "changed in worktree\n" });
    const reviewerJson = runCli([
      "inspect",
      "reviewer-suggestions",
      path,
      "--worktree",
      "--json",
    ]);
    expect(reviewerJson.status).toBe(0);
    expect(reviewerJson.stderr).toBe("");
    expect(reviewerJson.stdout).not.toContain("very.secret@example.com");
    const reviewer = JSON.parse(reviewerJson.stdout) as {
      action: string;
      scope?: { kind: string };
    };
    expect(reviewer.action).toBe("reviewer-suggestions");
    expect(reviewer.scope?.kind).toBe("worktree");

    const reviewerText = runCli([
      "inspect",
      "reviewer-suggestions",
      path,
      "--worktree",
    ]);
    expect(reviewerText.status).toBe(0);
    expect(reviewerText.stdout).not.toContain("very.secret@example.com");
  });
}, 30000);

test("email-like file paths and @ author names are preserved without leaking emails", async () => {
  await withRepository(async ({ path, git, commit }) => {
    const emailFile = "src/contact@example.com [draft].ts";
    const atFile = "src/@handle (notes).ts";
    await commit(
      {
        [emailFile]: "export const contact = 1;\n",
        [atFile]: "notes\n",
      },
      "special paths",
      "2024-01-03T00:00:00Z",
    );
    git("config", "user.name", "@handle");
    await commit(
      { [emailFile]: "export const contact = 2;\n" },
      "at handle one",
      "2024-01-04T00:00:00Z",
    );
    await commit(
      { [emailFile]: "export const contact = 3;\n" },
      "at handle two",
      "2024-01-05T00:00:00Z",
    );

    const modulesJson = runCli(["inspect", "modules", path, "--json"]);
    expect(modulesJson.status).toBe(0);
    expect(modulesJson.stderr).toBe("");
    expect(modulesJson.stdout).not.toContain("very.secret@example.com");
    const modules = JSON.parse(modulesJson.stdout) as {
      items: { files: string[] }[];
    };
    const allFiles = modules.items.flatMap((item) => item.files);
    expect(allFiles).toContain(emailFile);
    expect(allFiles).toContain(atFile);

    const modulesText = runCli(["inspect", "modules", path]);
    expect(modulesText.status).toBe(0);
    expect(modulesText.stdout).toContain(`  ${emailFile}`);
    expect(modulesText.stdout).toContain(`  ${atFile}`);
    expect(modulesText.stdout).not.toContain("[redacted]");

    const relatedJson = runCli([
      "inspect",
      "related-files",
      emailFile,
      path,
      "--json",
      "--min-joint",
      "1",
    ]);
    expect(relatedJson.status).toBe(0);
    expect(relatedJson.stderr).toBe("");
    expect(relatedJson.stdout).not.toContain("very.secret@example.com");
    const related = JSON.parse(relatedJson.stdout) as {
      items: { path: string }[];
    };
    expect(related.items.map((item) => item.path)).toContain(atFile);

    const ownershipJson = runCli([
      "inspect",
      "ownership-concentration",
      path,
      "--json",
      "--min-lines",
      "1",
      "--owner-threshold",
      "0.5",
    ]);
    expect(ownershipJson.status).toBe(0);
    expect(ownershipJson.stderr).toBe("");
    expect(ownershipJson.stdout).not.toContain("very.secret@example.com");
    expect(ownershipJson.stdout).toContain("@handle");
    const ownership = JSON.parse(ownershipJson.stdout) as {
      items: { path: string; owner: string }[];
    };
    expect(ownership.items.map((item) => item.path)).toContain(emailFile);
    expect(
      ownership.items.every((item) => !item.owner.includes("very.secret")),
    ).toBe(true);

    const ownershipText = runCli([
      "inspect",
      "ownership-concentration",
      path,
      "--min-lines",
      "1",
      "--owner-threshold",
      "0.5",
    ]);
    expect(ownershipText.status).toBe(0);
    expect(ownershipText.stdout).not.toContain("very.secret@example.com");
    expect(ownershipText.stdout).toContain("@handle");
  });
}, 30000);

test("legacy inspect hotspots and coupling keep their text and JSON shape", async () => {
  await withRepository(async ({ path }) => {
    const hotspots = runCli(["inspect", "hotspots", path, "--json"]);
    expect(hotspots.status).toBe(0);
    const entries = JSON.parse(hotspots.stdout) as {
      path: string;
      count: number;
    }[];
    expect(entries.map((entry) => entry.path).sort()).toEqual([
      "lib/b.ts",
      "src/a.ts",
    ]);
    const text = runCli(["inspect", "hotspots", path]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("2\tsrc/a.ts");
    const coupling = runCli([
      "inspect",
      "coupling",
      "src/a.ts",
      path,
      "--json",
    ]);
    expect(coupling.status).toBe(0);
    expect(JSON.parse(coupling.stdout)).toEqual([
      { path: "lib/b.ts", count: 2 },
    ]);
  });
}, 30000);
