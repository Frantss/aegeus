import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  type CollectSharedInputsOptions,
  type IntelligenceConfig,
  type SharedAnalysisInputs,
} from "../src/insights/contracts";
import { collectSharedInputs } from "../src/insights/collect-inputs";
import {
  GitError,
  Repository,
  gitCli,
  openRepository,
  type CommitQuery,
  type Repository as RepositoryType,
} from "../src/git";
import { openStore, type Store } from "../src/storage";

type Files = Record<string, string | null>;

type Author = { readonly name: string; readonly email: string };

interface CommitOptions {
  readonly files?: Files;
  readonly message?: string;
  readonly date?: string;
  readonly authorDate?: string;
  readonly committerDate?: string;
  readonly author?: Author;
  readonly allowEmpty?: boolean;
}

const DEFAULT_AUTHOR: Author = {
  name: "Test User",
  email: "test@example.org",
};

function git(
  directory: string,
  args: readonly string[],
  environment: Record<string, string> = {},
): string {
  const result = spawnSync("git", [...args], {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, TZ: "UTC", ...environment },
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function writeFiles(directory: string, files: Files): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(directory, relative);
    if (content === null) {
      await rm(absolute, { force: true });
      continue;
    }
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

async function initRepository(directory: string): Promise<void> {
  git(directory, ["init", "-q", "-b", "main"]);
  git(directory, ["config", "user.name", "Test User"]);
  git(directory, ["config", "user.email", "test@example.org"]);
  git(directory, ["config", "core.autocrlf", "false"]);
}

async function temporaryDirectory(
  callback: (root: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "aegeus-inputs-"));
  try {
    await callback(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function withRepository(
  callback: (directory: string) => Promise<void>,
): Promise<void> {
  await temporaryDirectory(async (directory) => {
    await initRepository(directory);
    await callback(directory);
  });
}

async function commit(
  directory: string,
  options: CommitOptions = {},
): Promise<string> {
  if (options.files !== undefined) await writeFiles(directory, options.files);
  git(directory, ["add", "-A"]);
  const author = options.author ?? DEFAULT_AUTHOR;
  const committedAt =
    options.committerDate ?? options.date ?? "2024-01-01T00:00:00Z";
  const authoredAt = options.authorDate ?? committedAt;
  const args = [
    "commit",
    "-q",
    "--no-gpg-sign",
    "-m",
    options.message ?? "commit",
    ...(options.allowEmpty === true ? ["--allow-empty"] : []),
  ];
  const result = spawnSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      TZ: "UTC",
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      GIT_AUTHOR_DATE: authoredAt,
      GIT_COMMITTER_DATE: committedAt,
    },
  });
  if (result.status !== 0)
    throw new Error(`git commit failed: ${result.stderr}`);
  return git(directory, ["rev-parse", "HEAD"]);
}

async function mergeBranch(
  directory: string,
  branch: string,
  options: CommitOptions = {},
): Promise<string> {
  const author = options.author ?? DEFAULT_AUTHOR;
  const committedAt = options.date ?? "2024-01-01T00:00:00Z";
  const result = spawnSync(
    "git",
    [
      "merge",
      "--no-ff",
      branch,
      "-m",
      options.message ?? "merge",
      "--no-gpg-sign",
    ],
    {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        TZ: "UTC",
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
        GIT_COMMITTER_NAME: author.name,
        GIT_COMMITTER_EMAIL: author.email,
        GIT_AUTHOR_DATE: committedAt,
        GIT_COMMITTER_DATE: committedAt,
      },
    },
  );
  if (result.status !== 0)
    throw new Error(`git merge failed: ${result.stderr}`);
  return git(directory, ["rev-parse", "HEAD"]);
}

const DEFAULT_SELECTION: CollectSharedInputsOptions["selection"] = {
  include: [],
  exclude: [],
  allFiles: false,
};

interface CollectOptions {
  readonly store?: Store;
  readonly ref?: string;
  readonly selection?: CollectSharedInputsOptions["selection"];
  readonly ignoreWhitespace?: boolean;
  readonly config?: IntelligenceConfig;
  readonly includeOwnership?: boolean;
  readonly workers?: number;
  readonly signal?: AbortSignal;
}

function collect(
  repository: RepositoryType,
  options: CollectOptions = {},
): Promise<SharedAnalysisInputs> {
  return collectSharedInputs({
    repository,
    ref: options.ref ?? "main",
    selection: options.selection ?? DEFAULT_SELECTION,
    ignoreWhitespace: options.ignoreWhitespace ?? false,
    config: options.config ?? DEFAULT_INTELLIGENCE_CONFIG,
    ...(options.store === undefined ? {} : { store: options.store }),
    ...(options.includeOwnership === undefined
      ? {}
      : { includeOwnership: options.includeOwnership }),
    ...(options.workers === undefined ? {} : { workers: options.workers }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  } as unknown as CollectSharedInputsOptions & {
    readonly includeOwnership?: boolean;
    readonly workers?: number;
  });
}

function sortedCounts(
  counts: ReadonlyMap<string, number> | undefined,
): readonly (readonly [string, number])[] | null {
  if (counts === undefined) return null;
  return [...counts].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function expectedCounts(
  entries: readonly (readonly [string, number])[],
): readonly (readonly [string, number])[] {
  return [...entries].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function comparable(result: SharedAnalysisInputs) {
  return {
    anchor: result.anchor,
    paths: result.paths,
    events: result.events,
    ownership: {
      owners: [...result.ownership.owners].sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
      linesByFile: result.paths.map((path) => [
        path,
        sortedCounts(result.ownership.linesByFile.get(path)),
      ]),
      coverage: {
        missingFiles: result.ownership.coverage.missingFiles,
        unknownLines: result.ownership.coverage.unknownLines,
        ignoreWhitespace: result.ownership.coverage.ignoreWhitespace,
      },
    },
  };
}

function guardedRepository(
  repository: RepositoryType,
  overrides: Partial<{
    supportsDiffTrees: boolean;
    blame: (
      revision: string,
      path: string,
    ) => ReturnType<RepositoryType["blame"]>;
    diffTrees: RepositoryType["diffTrees"];
    forbid: ReadonlySet<string>;
  }>,
): RepositoryType {
  return new Proxy(repository, {
    get(target, property) {
      if (typeof property === "string" && overrides.forbid?.has(property)) {
        return () => {
          throw new Error(`Unexpected repository call: ${property}`);
        };
      }
      if (
        property === "supportsDiffTrees" &&
        overrides.supportsDiffTrees !== undefined
      )
        return overrides.supportsDiffTrees;
      if (property === "blame" && overrides.blame !== undefined)
        return overrides.blame;
      if (property === "diffTrees" && overrides.diffTrees !== undefined)
        return overrides.diffTrees;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function blameOriginLines(
  repository: RepositoryType,
  revision: string,
  path: string,
): Promise<Map<string, number>> {
  const lines = new Map<string, number>();
  for await (const group of repository.blame(revision, path).resolved()) {
    lines.set(group.commit, (lines.get(group.commit) ?? 0) + group.lineCount);
  }
  return lines;
}

test("collects anchor paths events and masked ownership with millisecond timestamps", async () => {
  await withRepository(async (directory) => {
    const alice = { name: "Alice Smith", email: "Alice@Alpha.Example" };
    const bob = { name: "Bob Jones", email: "bob@beta.example" };
    const carol = { name: "Carol Gamma", email: "carol@gamma.example" };
    const first = await commit(directory, {
      message: "base",
      date: "2024-01-01T00:00:00Z",
      authorDate: "2018-01-01T00:00:00Z",
      author: alice,
      files: {
        "a.ts": "a1\na2\na3\n",
        "b.ts": "b1\n",
        "notes.md": "doc\n",
      },
    });
    const second = await commit(directory, {
      message: "edit",
      date: "2024-01-02T00:00:00Z",
      authorDate: "2018-02-01T00:00:00Z",
      author: bob,
      files: {
        "a.ts": "A1\na2\na3\n",
        "c.ts": "c1\nc2\n",
      },
    });
    const third = await commit(directory, {
      message: "more",
      date: "2024-01-03T00:00:00Z",
      author: { name: "Alice Smith", email: "ALICE@ALPHA.EXAMPLE" },
      files: { "b.ts": "b1\nb2\n" },
    });
    const tip = await commit(directory, {
      message: "docs",
      date: "2024-01-04T00:00:00Z",
      authorDate: "2017-06-01T00:00:00Z",
      author: carol,
      files: { "notes.md": "doc2\n" },
    });

    await using repo = await openRepository(directory, { driver: gitCli() });
    const result = await collect(repo);

    expect(result.anchor).toEqual({
      oid: tip,
      committedAt: Date.parse("2024-01-04T00:00:00Z"),
    });
    expect(result.anchor.committedAt).toBeGreaterThan(1_000_000_000_000);
    expect(result.paths).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect([...result.ownership.linesByFile.keys()]).toEqual([...result.paths]);
    expect(result.events.coverage).toEqual({
      totalCommits: 4,
      mergeCommits: 0,
      emptyCommits: 1,
      oversizedCommits: 0,
      touchEventCount: 3,
      cochangeEventCount: 3,
      maxCommitFiles: DEFAULT_INTELLIGENCE_CONFIG.maxCommitFiles,
    });
    expect(result.events.touch.map((event) => event.commit)).toEqual([
      first,
      second,
      third,
    ]);
    expect(result.events.cochange.map((event) => event.commit)).toEqual([
      first,
      second,
      third,
    ]);
    expect(result.events.touch.map((event) => event.committedAt)).toEqual([
      Date.parse("2024-01-01T00:00:00Z"),
      Date.parse("2024-01-02T00:00:00Z"),
      Date.parse("2024-01-03T00:00:00Z"),
    ]);
    expect(result.events.touch.map((event) => event.paths)).toEqual([
      ["a.ts", "b.ts"],
      ["a.ts", "c.ts"],
      ["b.ts"],
    ]);
    const aliceIdentity = result.events.touch[0]!.author;
    const bobIdentity = result.events.touch[1]!.author;
    expect(result.events.touch[2]!.author).toEqual(aliceIdentity);
    expect(aliceIdentity.key).toMatch(/^[0-9a-f]{64}$/);
    expect(bobIdentity.key).toMatch(/^[0-9a-f]{64}$/);
    expect(aliceIdentity.key).not.toBe(bobIdentity.key);
    expect(aliceIdentity.displayName).toBe("Alice Smith");
    expect(bobIdentity.displayName).toBe("Bob Jones");
    expect(sortedCounts(result.ownership.linesByFile.get("a.ts"))).toEqual(
      expectedCounts([
        [aliceIdentity.key, 2],
        [bobIdentity.key, 1],
      ]),
    );
    expect(sortedCounts(result.ownership.linesByFile.get("b.ts"))).toEqual([
      [aliceIdentity.key, 2],
    ]);
    expect(sortedCounts(result.ownership.linesByFile.get("c.ts"))).toEqual([
      [bobIdentity.key, 2],
    ]);
    expect(result.ownership.owners.get(aliceIdentity.key)).toBeDefined();
    expect(result.ownership.coverage).toEqual({
      blameRowsReused: 0,
      blameRowsFallback: 3,
      missingFiles: [],
      unknownLines: 0,
      ignoreWhitespace: false,
    });

    const exposed = [
      ...result.events.touch.flatMap((event) => [
        event.author.key,
        event.author.displayName,
      ]),
      ...[...result.ownership.owners].flatMap(([key, identity]) => [
        key,
        identity.displayName,
      ]),
    ]
      .join(" ")
      .toLowerCase();
    for (const raw of [
      "alice@alpha.example",
      "bob@beta.example",
      "carol@gamma.example",
    ]) {
      expect(exposed).not.toContain(raw);
    }
  });
});

test("uses most frequent intact names, keeps aliases and initials distinct, and redacts email names", async () => {
  await withRepository(async (directory) => {
    const aliceEmail = { name: "Alice Smith", email: "alice@alpha.example" };
    const aliceAlias = { name: "Alicia Stone", email: "ALICE@ALPHA.EXAMPLE" };
    const aaron = { name: "Aaron Stone", email: "aaron@alpha.example" };
    const bobNameEmail = {
      name: "Bob <bob@beta.example>",
      email: "bob@beta.example",
    };
    const carolEmailName = {
      name: "carol@gamma.example",
      email: "carol@gamma.example",
    };
    const commits: string[] = [];
    commits.push(
      await commit(directory, {
        date: "2024-01-01T00:00:00Z",
        author: aliceEmail,
        files: { "a.ts": "a1\n" },
      }),
    );
    commits.push(
      await commit(directory, {
        date: "2024-01-02T00:00:00Z",
        author: aliceAlias,
        files: { "a.ts": "a1\na2\n" },
      }),
    );
    commits.push(
      await commit(directory, {
        date: "2024-01-03T00:00:00Z",
        author: aliceEmail,
        files: { "a.ts": "a1\na2\na3\n" },
      }),
    );
    commits.push(
      await commit(directory, {
        date: "2024-01-04T00:00:00Z",
        author: aaron,
        files: { "a.ts": "a1\na2\na3\na4\n" },
      }),
    );
    commits.push(
      await commit(directory, {
        date: "2024-01-05T00:00:00Z",
        author: bobNameEmail,
        files: { "a.ts": "a1\na2\na3\na4\na5\n" },
      }),
    );
    commits.push(
      await commit(directory, {
        date: "2024-01-06T00:00:00Z",
        author: carolEmailName,
        files: { "a.ts": "a1\na2\na3\na4\na5\na6\n" },
      }),
    );
    const emptyNameCommit = await commit(directory, {
      date: "2024-01-07T00:00:00Z",
      author: { name: "Dave Delta", email: "dave@delta.example" },
      files: { "a.ts": "a1\na2\na3\na4\na5\na6\na7\n" },
    });
    commits.push(emptyNameCommit);
    const connection = await gitCli().open(directory);
    const override = new Map<string, Author>([
      [emptyNameCommit, { name: "", email: "dave@delta.example" }],
    ]);
    const overriddenConnection = new Proxy(connection, {
      get(target, property) {
        if (property === "commits") {
          return async function* (query: CommitQuery) {
            for await (const item of target.commits(query)) {
              const author = override.get(item.oid);
              yield author === undefined ? item : { ...item, author };
            }
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await using repo = new Repository(overriddenConnection);
    const result = await collect(repo);
    const byCommit = new Map(
      result.events.touch.map((event) => [event.commit, event.author]),
    );
    const alice = byCommit.get(commits[0]!)!;
    const alias = byCommit.get(commits[1]!)!;
    const aaronIdentity = byCommit.get(commits[3]!)!;
    const bobIdentity = byCommit.get(commits[4]!)!;
    const carolIdentity = byCommit.get(commits[5]!)!;
    const daveIdentity = byCommit.get(commits[6]!)!;

    expect(alias).toEqual(alice);
    expect(alice.displayName).toBe("Alice Smith");
    expect(aaronIdentity.displayName).toBe("Aaron Stone");
    expect(aaronIdentity.key).not.toBe(alice.key);
    expect(bobIdentity.displayName).toContain("Bob");
    expect(bobIdentity.displayName).toContain("[redacted]");
    expect(bobIdentity.displayName).not.toContain("@");
    expect(carolIdentity.displayName).toBe(
      `Unknown (${carolIdentity.key.slice(0, 8)})`,
    );
    expect(carolIdentity.key).not.toBe("unknown");
    expect(daveIdentity.displayName).toBe(
      `Unknown (${daveIdentity.key.slice(0, 8)})`,
    );
    expect(daveIdentity.key).not.toBe("unknown");
    expect([...result.ownership.linesByFile.keys()]).toEqual([...result.paths]);
    expect(result.ownership.linesByFile.size).toBe(1);
    const exposed = [
      ...result.events.touch.flatMap((event) => [
        event.author.key,
        event.author.displayName,
      ]),
      ...[...result.ownership.owners].flatMap(([key, identity]) => [
        key,
        identity.displayName,
      ]),
    ]
      .join(" ")
      .toLowerCase();
    for (const rawEmail of [
      "alice@alpha.example",
      "aaron@alpha.example",
      "bob@beta.example",
      "carol@gamma.example",
      "dave@delta.example",
    ]) {
      expect(exposed).not.toContain(rawEmail);
    }
    expect(exposed).toContain("alice smith");
    expect(exposed).toContain("aaron stone");
  });
});

test("includeOwnership false skips attribution and returns empty ownership", async () => {
  await withRepository(async (directory) => {
    const base = await commit(directory, {
      files: { "a.ts": "one\n" },
    });
    await commit(directory, {
      files: { "a.ts": "two\n" },
      date: "2024-01-02T00:00:00Z",
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const guarded = guardedRepository(repo, {
      forbid: new Set(["blame", "diffTrees"]),
    });
    const result = await collect(guarded, {
      includeOwnership: false,
      ignoreWhitespace: true,
      workers: 1,
    });
    expect(result.paths).toEqual(["a.ts"]);
    expect(result.events.touch).toHaveLength(2);
    expect(result.events.touch[0]!.commit).toBe(base);
    expect(result.ownership.owners.size).toBe(0);
    expect(result.ownership.linesByFile.size).toBe(0);
    expect(result.ownership.coverage).toEqual({
      blameRowsReused: 0,
      blameRowsFallback: 0,
      missingFiles: [],
      unknownLines: 0,
      ignoreWhitespace: true,
    });
  });
});

test("applies path filters to current paths while retaining historical selected paths", async () => {
  await withRepository(async (directory) => {
    await commit(directory, {
      message: "base",
      date: "2024-01-01T00:00:00Z",
      files: {
        "src/a.ts": "a1\n",
        "src/old.ts": "o1\no2\no3\n",
        "src/generated/g.ts": "g1\n",
        "tests/skip.ts": "t1\n",
        "docs/README.md": "readme\n",
      },
    });
    await mkdir(join(directory, "src"), { recursive: true });
    await rename(
      join(directory, "src", "old.ts"),
      join(directory, "src", "new.ts"),
    );
    await commit(directory, {
      message: "rename and edit",
      date: "2024-01-02T00:00:00Z",
      files: {
        "src/a.ts": "a1\na2\n",
        "src/generated/g.ts": "g1\ng2\n",
        "tests/skip.ts": null,
        "docs/README.md": "readme2\n",
      },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });

    const unfiltered = await collect(repo);
    expect(unfiltered.paths).toEqual([
      "src/a.ts",
      "src/generated/g.ts",
      "src/new.ts",
    ]);
    expect(unfiltered.events.touch.map((event) => event.paths)).toEqual([
      ["src/a.ts", "src/generated/g.ts", "src/old.ts", "tests/skip.ts"],
      [
        "src/a.ts",
        "src/generated/g.ts",
        "src/new.ts",
        "src/old.ts",
        "tests/skip.ts",
      ],
    ]);

    const filtered = await collect(repo, {
      selection: {
        include: ["src/**"],
        exclude: ["src/generated/**"],
        allFiles: false,
      },
    });
    expect(filtered.paths).toEqual(["src/a.ts", "src/new.ts"]);
    expect(filtered.events.touch.map((event) => event.paths)).toEqual([
      ["src/a.ts", "src/old.ts"],
      ["src/a.ts", "src/new.ts", "src/old.ts"],
    ]);

    const allFiles = await collect(repo, {
      selection: { include: [], exclude: [], allFiles: true },
    });
    expect(allFiles.paths).toEqual([
      "docs/README.md",
      "src/a.ts",
      "src/generated/g.ts",
      "src/new.ts",
    ]);
    expect(allFiles.events.touch[0]!.paths).toContain("docs/README.md");
    expect(allFiles.events.touch[1]!.paths).toContain("docs/README.md");
    expect(allFiles.events.touch[1]!.paths).toContain("tests/skip.ts");
  });
});

test("includes merges in touch but excludes merges and oversized commits from cochange", async () => {
  await withRepository(async (directory) => {
    const base = await commit(directory, {
      message: "base",
      date: "2024-01-01T00:00:00Z",
      files: {
        "a.ts": "a1\n",
        "b.ts": "b1\n",
      },
    });
    git(directory, ["checkout", "-q", "-b", "feature"]);
    await commit(directory, {
      message: "feature",
      date: "2024-01-02T00:00:00Z",
      author: { name: "Bob Jones", email: "bob@beta.example" },
      files: { "feature.ts": "f1\nf2\n" },
    });
    git(directory, ["checkout", "-q", "main"]);
    const main = await commit(directory, {
      message: "main",
      date: "2024-01-03T00:00:00Z",
      files: { "a.ts": "a1\na2\n" },
    });
    const merge = await mergeBranch(directory, "feature", {
      message: "merge feature",
      date: "2024-01-04T00:00:00Z",
      author: { name: "Carol Gamma", email: "carol@gamma.example" },
    });
    await commit(directory, {
      message: "empty",
      date: "2024-01-05T00:00:00Z",
      allowEmpty: true,
    });
    const oversized = await commit(directory, {
      message: "oversized",
      date: "2024-01-06T00:00:00Z",
      author: { name: "Dave Delta", email: "dave@delta.example" },
      files: {
        "a.ts": "a1\na2\na3\n",
        "b.ts": "b1\nb2\n",
        "feature.ts": "f1\nf2\nf3\n",
      },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const result = await collect(repo, {
      config: { ...DEFAULT_INTELLIGENCE_CONFIG, maxCommitFiles: 2 },
    });

    expect(result.anchor.oid).toBe(oversized);
    expect(result.paths).toEqual(["a.ts", "b.ts", "feature.ts"]);
    expect(result.events.coverage).toEqual({
      totalCommits: 5,
      mergeCommits: 1,
      emptyCommits: 1,
      oversizedCommits: 1,
      touchEventCount: 4,
      cochangeEventCount: 2,
      maxCommitFiles: 2,
    });
    expect(result.events.touch.map((event) => event.commit)).toEqual([
      base,
      main,
      merge,
      oversized,
    ]);
    expect(result.events.touch.map((event) => event.isMerge)).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(result.events.touch[2]!.paths).toEqual(["feature.ts"]);
    expect(result.events.touch[3]!.paths).toEqual([
      "a.ts",
      "b.ts",
      "feature.ts",
    ]);
    expect(result.events.cochange.map((event) => event.commit)).toEqual([
      base,
      main,
    ]);
    expect(result.events.cochange[1]!.paths).toEqual(["a.ts"]);
  });
});

test("cached and uncached collections match, and partial blame or change caches fall back safely", async () => {
  await withRepository(async (directory) => {
    const first = await commit(directory, {
      files: {
        "a.ts": "a1\na2\na3\n",
        "b.ts": "b1\nb2\n",
      },
    });
    const second = await commit(directory, {
      date: "2024-01-02T00:00:00Z",
      author: { name: "Bob Jones", email: "bob@beta.example" },
      files: {
        "a.ts": "A1\na2\na3\n",
        "c.ts": "c1\nc2\n",
      },
    });
    const tip = await commit(directory, {
      date: "2024-01-03T00:00:00Z",
      files: { "b.ts": "b1\nb2\nb3\n" },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const baseline = await collect(repo);

    await temporaryDirectory(async (storeRoot) => {
      await using store = await openStore(join(storeRoot, "cache.sqlite"));
      const fresh = await collect(repo, { store, workers: 2 });
      expect(comparable(fresh)).toEqual(comparable(baseline));
      expect(fresh.ownership.coverage.blameRowsReused).toBe(0);
      expect(fresh.ownership.coverage.blameRowsFallback).toBe(3);
      expect(store.getCommit(first)).toBeDefined();
      expect(store.hasChanges(first)).toBe(true);
      expect(store.hasChanges(second)).toBe(true);
      expect(store.hasChanges(tip)).toBe(true);
      expect(store.hasBlameForCommit(tip, false, "insights-v1")).toBe(true);
      expect(store.hasBlameForCommit(tip, false)).toBe(false);

      const warm = await collect(repo, { store });
      expect(comparable(warm)).toEqual(comparable(baseline));
      expect(warm.ownership.coverage).toEqual({
        blameRowsReused: 3,
        blameRowsFallback: 0,
        missingFiles: [],
        unknownLines: 0,
        ignoreWhitespace: false,
      });
    });

    await temporaryDirectory(async (storeRoot) => {
      await using partial = await openStore(join(storeRoot, "partial.sqlite"));
      const commits = await repo.commits().from(tip).all();
      partial.putCommits(commits);
      partial.putChanges([{ commit: tip, paths: ["a.ts"] }]);
      partial.putBlame(
        tip,
        "a.ts",
        false,
        await blameOriginLines(repo, tip, "a.ts"),
        "insights-v1",
      );

      const result = await collect(repo, { store: partial });
      expect(comparable(result)).toEqual(comparable(baseline));
      expect(result.ownership.coverage).toEqual({
        blameRowsReused: 1,
        blameRowsFallback: 2,
        missingFiles: [],
        unknownLines: 0,
        ignoreWhitespace: false,
      });
      expect(partial.hasBlameForCommit(tip, false, "insights-v1")).toBe(true);
      expect(partial.hasChanges(first)).toBe(true);
      expect(partial.hasChanges(second)).toBe(true);
    });
  });
});

test("competing renames match Git blame with fresh partial warm and absent stores", async () => {
  await withRepository(async (directory) => {
    const original =
      Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n") +
      "\n";
    const first = await commit(directory, { files: { "old.ts": original } });
    await rename(join(directory, "old.ts"), join(directory, "renamed.ts"));
    const tip = await commit(directory, {
      date: "2024-01-02T00:00:00Z",
      author: { name: "Second Author", email: "second@example.org" },
      files: { "new.ts": original.replace("line 2\n", "changed\n") },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const direct = await blameOriginLines(repo, tip, "new.ts");
    expect(direct.get(first)).toBe(29);
    expect(direct.get(tip)).toBe(1);
    const selection = {
      include: ["new.ts"],
      exclude: ["old.ts", "renamed.ts"],
      allFiles: true,
    };
    const baseline = await collect(
      guardedRepository(repo, { supportsDiffTrees: false }),
      { selection },
    );
    const noStore = await collect(repo, { selection });
    expect(comparable(noStore)).toEqual(comparable(baseline));

    await temporaryDirectory(async (root) => {
      await using fresh = await openStore(join(root, "fresh.sqlite"));
      expect(
        comparable(await collect(repo, { selection, store: fresh })),
      ).toEqual(comparable(baseline));
      expect(fresh.getBlame(tip, "new.ts", false, "insights-v1")).toEqual(
        direct,
      );
      expect(
        comparable(await collect(repo, { selection, store: fresh })),
      ).toEqual(comparable(baseline));
      await using partial = await openStore(join(root, "partial.sqlite"));
      partial.putCommits(await repo.commits().from(tip).all());
      partial.putBlame(
        tip,
        "renamed.ts",
        false,
        await blameOriginLines(repo, tip, "renamed.ts"),
        "insights-v1",
      );
      expect(
        comparable(await collect(repo, { selection, store: partial })),
      ).toEqual(comparable(baseline));
      expect(partial.getBlame(tip, "new.ts", false, "insights-v1")).toEqual(
        direct,
      );

      await using legacy = await openStore(join(root, "legacy.sqlite"));
      legacy.putCommits(await repo.commits().from(tip).all());
      legacy.putBlame(tip, "new.ts", false, new Map([[tip, 30]]));
      expect(
        comparable(await collect(repo, { selection, store: legacy })),
      ).toEqual(comparable(baseline));
      expect(legacy.getBlame(tip, "new.ts", false)).toEqual(
        new Map([[tip, 30]]),
      );
      expect(legacy.getBlame(tip, "new.ts", false, "insights-v1")).toEqual(
        direct,
      );
      expect(legacy.getBlamesForCommit(tip, false)?.get("new.ts")).toEqual(
        new Map([[tip, 30]]),
      );
    });
  });
});

test("competing rename sources are resolved independently for each destination", async () => {
  await withRepository(async (directory) => {
    const common = Array.from(
      { length: 20 },
      (_, index) => `shared ${index}\n`,
    ).join("");
    const a =
      common +
      Array.from({ length: 10 }, (_, index) => `a ${index}\n`).join("");
    const b =
      common +
      Array.from({ length: 10 }, (_, index) => `b ${index}\n`).join("");
    const first = await commit(directory, { files: { "old-a.ts": a } });
    await commit(directory, {
      date: "2024-01-02T00:00:00Z",
      author: { name: "Second Author", email: "second@example.org" },
      files: { "old-b.ts": b },
    });
    const tip = await commit(directory, {
      date: "2024-01-03T00:00:00Z",
      author: { name: "Third Author", email: "third@example.org" },
      files: {
        "old-a.ts": null,
        "old-b.ts": null,
        "x.ts": a.replace("a 0\n", "x\n"),
        "y.ts": a.replace("a 1\n", "y1\n").replace("a 2\n", "y2\n"),
      },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const direct = await blameOriginLines(repo, tip, "y.ts");
    expect(direct.get(first)).toBe(28);
    const selection = {
      include: ["y.ts"],
      exclude: ["old-*.ts"],
      allFiles: true,
    };
    const baseline = await collect(
      guardedRepository(repo, { supportsDiffTrees: false }),
      { selection },
    );
    expect(comparable(await collect(repo, { selection }))).toEqual(
      comparable(baseline),
    );
  });
});

test("shallow repositories bypass the store and still collect parity ownership", async () => {
  await temporaryDirectory(async (root) => {
    const origin = join(root, "origin");
    await mkdir(origin, { recursive: true });
    await initRepository(origin);
    await commit(origin, {
      files: { "a.ts": "a1\na2\n" },
    });
    await commit(origin, {
      date: "2024-01-02T00:00:00Z",
      files: { "a.ts": "a1\nA2\n", "b.ts": "b1\n" },
    });
    await commit(origin, {
      date: "2024-01-03T00:00:00Z",
      files: { "b.ts": "b1\nb2\n" },
    });
    const shallow = join(root, "shallow");
    const clone = spawnSync(
      "git",
      ["clone", "-q", "--depth", "1", `file://${origin}`, shallow],
      { encoding: "utf8" },
    );
    if (clone.status !== 0)
      throw new Error(`git clone failed: ${clone.stderr}`);

    await using repo = await openRepository(shallow, { driver: gitCli() });
    expect(await repo.isHistoryCacheable()).toBe(false);
    await using store = await openStore(join(root, "cache.sqlite"));
    const untouched = new Proxy(store, {
      get() {
        throw new Error("Store must not be accessed for uncached history");
      },
    });
    const withStore = await collect(repo, { store: untouched, workers: 1 });
    const withoutStore = await collect(repo);
    expect(comparable(withStore)).toEqual(comparable(withoutStore));
    expect(withStore.paths).toEqual(["a.ts", "b.ts"]);
    expect(withStore.ownership.linesByFile.size).toBe(2);
  });
});

test("reports missing blame files, propagates missing refs and honors cancellation", async () => {
  await withRepository(async (directory) => {
    await commit(directory, {
      files: {
        "a.ts": "a1\na2\n",
        "broken.ts": "x1\n",
      },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });
    const broken = guardedRepository(repo, {
      supportsDiffTrees: false,
      blame(revision, path) {
        if (path === "broken.ts")
          throw new GitError(128, "fatal: no such path broken.ts in HEAD");
        return repo.blame(revision, path);
      },
    });
    const result = await collect(broken);
    expect(result.paths).toEqual(["a.ts", "broken.ts"]);
    expect(result.ownership.linesByFile.has("a.ts")).toBe(true);
    expect(result.ownership.linesByFile.has("broken.ts")).toBe(false);
    expect(result.ownership.coverage.missingFiles).toEqual(["broken.ts"]);
    expect(result.ownership.coverage.blameRowsReused).toBe(0);
    expect(result.ownership.coverage.blameRowsFallback).toBe(1);

    await expect(collect(repo, { ref: "missing" })).rejects.toBeInstanceOf(
      GitError,
    );
    await expect(collect(repo, { workers: 0 })).rejects.toThrow(
      "at least one worker",
    );

    const stopped = new AbortController();
    stopped.abort(new Error("stopped before collection"));
    await expect(collect(repo, { signal: stopped.signal })).rejects.toThrow(
      "stopped before collection",
    );

    const cancelled = new AbortController();
    const reason = new Error("worker cancelled");
    const cancelling = guardedRepository(repo, {
      diffTrees(query) {
        cancelled.abort(reason);
        return repo.diffTrees(query);
      },
    });
    await expect(
      collect(cancelling, { signal: cancelled.signal, workers: 1 }),
    ).rejects.toThrow("worker cancelled");

    let blameCalls = 0;
    const fallbackCancelled = new AbortController();
    const fallbackReason = new Error("fallback cancelled");
    const fallbackCancelling = guardedRepository(repo, {
      supportsDiffTrees: false,
      blame(revision, path) {
        blameCalls++;
        if (blameCalls === 3) fallbackCancelled.abort(fallbackReason);
        if (path === "broken.ts")
          throw new GitError(128, "fatal: no such path broken.ts in HEAD");
        return repo.blame(revision, path);
      },
    });
    await expect(
      collect(fallbackCancelling, {
        signal: fallbackCancelled.signal,
        workers: 1,
      }),
    ).rejects.toThrow("fallback cancelled");
  });
});

test("propagates unexpected blame and store failures instead of falling back", async () => {
  await withRepository(async (directory) => {
    await commit(directory, {
      files: {
        "a.ts": "a1\n",
        "b.ts": "b1\n",
      },
    });
    await using repo = await openRepository(directory, { driver: gitCli() });

    const unexpectedBlame = guardedRepository(repo, {
      supportsDiffTrees: false,
      blame() {
        throw new Error("unexpected blame failure");
      },
    });
    await expect(collect(unexpectedBlame, { workers: 2 })).rejects.toThrow(
      "unexpected blame failure",
    );

    const unexpectedSnapshotBlame = guardedRepository(repo, {
      supportsDiffTrees: false,
      blame(revision, path) {
        if (path === "b.ts") throw new Error("unexpected second blame failure");
        return repo.blame(revision, path);
      },
    });
    await expect(
      collect(unexpectedSnapshotBlame, { workers: 1 }),
    ).rejects.toThrow("unexpected second blame failure");

    await temporaryDirectory(async (storeRoot) => {
      await using store = await openStore(join(storeRoot, "cache.sqlite"));
      const failingStore = new Proxy(store, {
        get(target, property) {
          if (property === "putBlames" || property === "putBlame") {
            return () => {
              throw new Error("store corruption");
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await expect(collect(repo, { store: failingStore })).rejects.toThrow(
        "store corruption",
      );
    });
  });
});
