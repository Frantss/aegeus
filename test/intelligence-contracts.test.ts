import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  BUILTIN_MODULE_PROVIDER_SOURCE,
  DEFAULT_INTELLIGENCE_CONFIG,
  createInsightProvenance,
  createModuleMembership,
  resolveModuleMembership,
  validateModuleMembership,
  type InsightContext,
  type ModuleProvider,
} from "../src/insights/contracts";
import type {
  FileChangeAmplificationItem,
  ModuleChangeAmplificationItem,
  ModuleCouplingItem,
  RelatedFileItem,
  UnexpectedOmissionItem,
} from "../src/insights/coupling-insights";
import type { OwnershipConcentrationItem } from "../src/insights/ownership-insights";
import { runInsight } from "../src/insights/run";
import { openStore } from "../src/storage";

const input = {
  anchor: { oid: "abc", committedAt: 1_000 },
  paths: ["a.ts", "b.ts", "c.txt"],
  cochangeEvents: [],
  config: DEFAULT_INTELLIGENCE_CONFIG,
};

test("alternate module provider supplies an exclusive partition with unassigned files", async () => {
  const provider: ModuleProvider = ({ paths }) =>
    createModuleMembership({
      modules: [
        {
          id: "ts",
          name: "TypeScript",
          files: paths.filter((path) => path.endsWith(".ts")),
        },
      ],
      unassigned: paths.filter((path) => !path.endsWith(".ts")),
    });
  const membership = await resolveModuleMembership(provider, input);
  expect(membership.modules.map((module) => module.name)).toEqual([
    "TypeScript",
  ]);
  expect(membership.modules[0]!.files).toEqual(["a.ts", "b.ts"]);
  expect(membership.unassigned).toEqual(["c.txt"]);
});

test("module membership rejects duplicate membership and incomplete coverage", async () => {
  const duplicateProvider: ModuleProvider = () =>
    createModuleMembership({
      modules: [
        { id: "one", name: "One", files: ["a.ts"] },
        { id: "two", name: "Two", files: ["a.ts"] },
      ],
    });
  await expect(
    resolveModuleMembership(duplicateProvider, input),
  ).rejects.toThrow("Duplicate module membership");
  const incompleteProvider: ModuleProvider = () =>
    createModuleMembership({
      modules: [{ id: "ts", name: "TypeScript", files: ["a.ts", "b.ts"] }],
    });
  await expect(
    resolveModuleMembership(incompleteProvider, input),
  ).rejects.toThrow("missing path: c.txt");
  expect(() =>
    validateModuleMembership(
      createModuleMembership({
        modules: [{ id: "ts", name: "TypeScript", files: ["a.ts"] }],
        unassigned: ["a.ts"],
      }),
    ),
  ).toThrow("Duplicate module membership");
});

test("provenance reports anchor skew and stable config hash without ownership", () => {
  const author = { key: "a", displayName: "A***" };
  const context: InsightContext = {
    config: DEFAULT_INTELLIGENCE_CONFIG,
    inputs: {
      anchor: { oid: "abc", committedAt: 1_000 },
      paths: ["a.ts"],
      events: {
        touch: [
          {
            commit: "one",
            committedAt: 1_200,
            author,
            isMerge: false,
            paths: ["a.ts"],
          },
          {
            commit: "two",
            committedAt: 1_800,
            author,
            isMerge: false,
            paths: ["a.ts"],
          },
        ],
        cochange: [],
        coverage: {
          totalCommits: 2,
          mergeCommits: 0,
          emptyCommits: 0,
          oversizedCommits: 0,
          touchEventCount: 2,
          cochangeEventCount: 0,
          maxCommitFiles: 50,
        },
      },
      ownership: {
        owners: new Map(),
        linesByFile: new Map(),
        coverage: {
          blameRowsReused: 0,
          blameRowsFallback: 0,
          missingFiles: [],
          unknownLines: 0,
          ignoreWhitespace: false,
        },
      },
    },
    modules: createModuleMembership({
      modules: [{ id: "ts", name: "TypeScript", files: ["a.ts"] }],
    }),
    topologySource: "test",
  };
  const provenance = createInsightProvenance(context);
  expect(provenance.anchorOid).toBe("abc");
  expect(provenance.anchorCommittedAt).toBe(1_000);
  expect(provenance.anchorSkew).toEqual({ commitCount: 2, maxMs: 800 });
  expect(provenance.membershipMode).toBe("fixed");
  expect(provenance.topologySource).toBe("test");
  expect(provenance.configHash).toMatch(/^[0-9a-f]{64}$/);
  expect(provenance.membershipFingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(createInsightProvenance(context)).toEqual(provenance);
  const changedMembership = createInsightProvenance({
    ...context,
    modules: createModuleMembership({
      modules: [{ id: "other", name: "Other", files: ["a.ts"] }],
    }),
  });
  expect(changedMembership.membershipFingerprint).not.toBe(
    provenance.membershipFingerprint,
  );
});

type Files = Record<string, string>;

async function writeFiles(root: string, files: Files): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = join(root, relative);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
}

async function withRepository(
  callback: (fixture: {
    readonly root: string;
    readonly git: (...args: string[]) => string;
    readonly commit: (
      files: Files,
      date: string,
      author: { readonly name: string; readonly email: string },
    ) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "aegeus-insight-run-"));
  try {
    const git = (...args: string[]): string => {
      const result = spawnSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, TZ: "UTC" },
      });
      if (result.status !== 0)
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git("init", "-b", "main");
    git("config", "core.autocrlf", "false");
    const commit = async (
      files: Files,
      date: string,
      author: { readonly name: string; readonly email: string },
    ): Promise<string> => {
      await writeFiles(root, files);
      const add = spawnSync("git", ["add", "-A"], {
        cwd: root,
        encoding: "utf8",
      });
      if (add.status !== 0) throw new Error(add.stderr);
      const result = spawnSync(
        "git",
        ["commit", "-m", "fixture", "--no-gpg-sign"],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            TZ: "UTC",
            GIT_AUTHOR_NAME: author.name,
            GIT_AUTHOR_EMAIL: author.email,
            GIT_COMMITTER_NAME: author.name,
            GIT_COMMITTER_EMAIL: author.email,
            GIT_AUTHOR_DATE: date,
            GIT_COMMITTER_DATE: date,
          },
        },
      );
      if (result.status !== 0)
        throw new Error(`git commit failed: ${result.stderr}`);
      return git("rev-parse", "HEAD");
    };
    await callback({ root, git, commit });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const fixtureConfig = {
  ...DEFAULT_INTELLIGENCE_CONFIG,
  minLines: 1,
  minJoint: 1,
  ownerThreshold: 0.5,
  minOmissionConfidence: 0.5,
};

const providerOneIdA = "a::id /?#%<>&\"'\\";
const providerOneIdB = "b+c::id \u0001 weird";
const providerOne: ModuleProvider = () =>
  createModuleMembership({
    modules: [
      {
        id: providerOneIdA,
        name: 'Module α — "A"',
        files: ["src/a.ts"],
      },
      {
        id: providerOneIdB,
        name: "Module β — B+C",
        files: ["src/b.ts", "src/c.ts"],
      },
    ],
    unassigned: [],
  });
const providerTwo: ModuleProvider = () =>
  createModuleMembership({
    modules: [
      {
        id: "xz😀::2",
        name: "Combined A+B",
        files: ["src/a.ts", "src/b.ts"],
      },
    ],
    unassigned: ["src/c.ts"],
  });

test("runInsight reflects injected providers in module, coupling, and ownership reports", async () => {
  await withRepository(async ({ root, commit }) => {
    const first = await commit(
      { "src/a.ts": "one\ntwo\n", "src/b.ts": "alpha\nbeta\n" },
      "2024-01-01T00:00:00Z",
      { name: "Alice", email: "alice@example.org" },
    );
    await commit(
      {
        "src/a.ts": "one\ntwo\nthree\n",
        "src/b.ts": "alpha\nbeta\ngamma\n",
      },
      "2024-01-02T00:00:00Z",
      { name: "Bob", email: "bob@example.org" },
    );
    const head = await commit(
      { "src/b.ts": "alpha\nbeta\ngamma\ndelta\n", "src/c.ts": "charlie\n" },
      "2024-01-03T00:00:00Z",
      { name: "Alice", email: "alice@example.org" },
    );
    const selection = { include: [], exclude: [], allFiles: true };
    const controller = new AbortController();
    let providerSignal: AbortSignal | undefined;
    const observedProvider: ModuleProvider = (providerInput) => {
      providerSignal = providerInput.signal;
      return providerTwo(providerInput);
    };

    let providerTwoFingerprint: string | undefined;
    const store = await openStore(":memory:");
    try {
      const modulesReport = await runInsight({
        root,
        action: "modules",
        provider: observedProvider,
        ref: "main",
        selection,
        ignoreWhitespace: false,
        config: fixtureConfig,
        signal: controller.signal,
        store,
        workers: 1,
      });
      expect(providerSignal).toBe(controller.signal);
      expect(modulesReport.action).toBe("modules");
      expect(modulesReport.ownership).toEqual({ status: "skipped" });
      expect(modulesReport.providerLabel).toBeUndefined();
      expect(modulesReport.provenance.anchorOid).toBe(head);
      expect(modulesReport.provenance.anchorSkew).toEqual({
        commitCount: 0,
        maxMs: 0,
      });
      expect(modulesReport.provenance.membershipMode).toBe("fixed");
      expect(modulesReport.provenance.topologySource).toBe("custom-provider");
      expect(modulesReport.provenance.topologySource).not.toBe(
        BUILTIN_MODULE_PROVIDER_SOURCE,
      );
      expect(modulesReport.provenance.membershipFingerprint).toMatch(
        /^[0-9a-f]{64}$/,
      );
      providerTwoFingerprint = modulesReport.provenance.membershipFingerprint;
      expect(modulesReport.items).toEqual([
        {
          id: "xz😀::2" as never,
          name: "Combined A+B",
          files: ["src/a.ts", "src/b.ts"],
          unassigned: false,
        },
        {
          id: null,
          name: "(ungrouped)",
          files: ["src/c.ts"],
          unassigned: true,
        },
      ]);
    } finally {
      await store[Symbol.asyncDispose]();
    }

    const labeled = await runInsight({
      root,
      action: "modules",
      provider: providerOne,
      providerLabel: "fixture-provider",
      topologySource: "fixture-topology",
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(labeled.providerLabel).toBe("fixture-provider");
    expect(labeled.provenance.topologySource).toBe("fixture-topology");
    const arbitraryModule = labeled.items.find(
      (item) => item.id === providerOneIdA,
    );
    expect(arbitraryModule).toMatchObject({
      id: providerOneIdA,
      name: 'Module α — "A"',
      files: ["src/a.ts"],
      unassigned: false,
    });

    const builtin = await runInsight({
      root,
      action: "modules",
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(builtin.providerLabel).toBeUndefined();
    expect(builtin.provenance.topologySource).toBe(
      BUILTIN_MODULE_PROVIDER_SOURCE,
    );
    expect(builtin.provenance.membershipFingerprint).toMatch(/^[0-9a-f]{64}$/);

    const couplingOne = await runInsight<ModuleCouplingItem>({
      root,
      action: "module-coupling",
      provider: providerOne,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    const couplingTwo = await runInsight<ModuleCouplingItem>({
      root,
      action: "module-coupling",
      provider: providerTwo,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(JSON.stringify(couplingOne.items)).not.toBe(
      JSON.stringify(couplingTwo.items),
    );
    const couplingOneNames = couplingOne.items.flatMap((item) => [
      item.source.name,
      item.target.name,
    ]);
    expect(couplingOneNames).toContain('Module α — "A"');
    expect(couplingOneNames).toContain("Module β — B+C");
    expect(couplingOneNames).not.toContain("Shared infrastructure");
    const couplingTwoNames = couplingTwo.items.flatMap((item) => [
      item.source.name,
      item.target.name,
    ]);
    expect(couplingTwoNames).toContain("Combined A+B");
    expect(couplingOne.provenance.topologySource).toBe("custom-provider");
    expect(couplingOne.provenance.topologySource).not.toBe(
      BUILTIN_MODULE_PROVIDER_SOURCE,
    );
    expect(couplingOne.providerLabel).toBeUndefined();
    expect(couplingTwo.provenance.membershipFingerprint).not.toBe(
      couplingOne.provenance.membershipFingerprint,
    );
    expect(couplingTwo.provenance.membershipFingerprint).toBe(
      providerTwoFingerprint,
    );
    const couplingItemOne = couplingOne.items[0];
    expect(couplingItemOne).toBeDefined();
    expect([
      couplingItemOne!.source.name,
      couplingItemOne!.target.name,
    ]).toEqual(['Module α — "A"', "Module β — B+C"]);
    expect(couplingItemOne!.joint).toBe(2);

    const ownershipOne = await runInsight<OwnershipConcentrationItem>({
      root,
      action: "ownership-concentration",
      by: "module",
      provider: providerOne,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    const ownershipTwo = await runInsight<OwnershipConcentrationItem>({
      root,
      action: "ownership-concentration",
      by: "module",
      provider: providerTwo,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(ownershipOne.ownership.status).toBe("collected");
    expect(ownershipTwo.ownership.status).toBe("collected");
    const ownershipItemOne = ownershipOne.items.find(
      (item) => item.moduleName === 'Module α — "A"',
    );
    const ownershipItemTwo = ownershipTwo.items.find(
      (item) => item.moduleName === "Combined A+B",
    );
    expect(ownershipItemOne).toBeDefined();
    expect(ownershipItemTwo).toBeDefined();
    expect(ownershipItemOne!.by).toBe("module");
    expect(ownershipItemOne!.totalLines).toBe(3);
    expect(ownershipItemTwo!.totalLines).toBe(7);
    expect(ownershipOne.items).not.toEqual(ownershipTwo.items);

    const amplificationOne = await runInsight<ModuleChangeAmplificationItem>({
      root,
      action: "change-amplification",
      by: "module",
      provider: providerOne,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    const amplificationTwo = await runInsight<ModuleChangeAmplificationItem>({
      root,
      action: "change-amplification",
      by: "module",
      provider: providerTwo,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(amplificationOne.items.length).toBeGreaterThan(0);
    expect(amplificationTwo.items.length).toBeGreaterThan(0);
    expect(amplificationOne.items).not.toEqual(amplificationTwo.items);

    let pathOnlyCalls = 0;
    const pathOnlyProvider: ModuleProvider = () => {
      pathOnlyCalls++;
      throw new Error("provider must not be invoked for path-only work");
    };
    const related = await runInsight<RelatedFileItem>({
      root,
      action: "related-files",
      path: "src/a.ts",
      provider: pathOnlyProvider,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(related.action).toBe("related-files");
    expect(related.ownership).toEqual({ status: "skipped" });
    expect(related.provenance.topologySource).toBe("custom-provider");
    expect(related.providerLabel).toBeUndefined();
    expect(pathOnlyCalls).toBe(0);
    expect(related.items.map((item) => item.path)).toContain("src/b.ts");

    const fileAmplification = await runInsight<FileChangeAmplificationItem>({
      root,
      action: "change-amplification",
      by: "file",
      provider: pathOnlyProvider,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(fileAmplification.items.length).toBeGreaterThan(0);
    expect(pathOnlyCalls).toBe(0);

    await writeFiles(root, { "src/a.ts": "one\ntwo\nthree\nstaged\n" });
    const add = spawnSync("git", ["add", "src/a.ts"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(add.status).toBe(0);

    const staged = await runInsight<UnexpectedOmissionItem>({
      root,
      action: "unexpected-omissions",
      scope: { kind: "staged" },
      provider: pathOnlyProvider,
      ref: "HEAD",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(pathOnlyCalls).toBe(0);
    expect(staged.action).toBe("unexpected-omissions");
    expect(staged.ownership).toEqual({ status: "skipped" });
    expect(staged.scope).toEqual({
      kind: "staged",
      label: "staged",
      changedPaths: ["src/a.ts"],
      changedCount: 1,
      targetCount: 3,
    });
    expect(staged.scope && "targetPaths" in staged.scope).toBe(false);
    expect(staged.items).toContainEqual({
      path: "src/b.ts",
      seed: "src/a.ts",
      joint: 2,
      confidence: 1,
      jaccard: 2 / 3,
      flagged: true,
    });

    const refScope = await runInsight<UnexpectedOmissionItem>({
      root,
      action: "unexpected-omissions",
      scope: { kind: "ref", base: first, target: "main" },
      provider: pathOnlyProvider,
      ref: "main",
      selection,
      ignoreWhitespace: false,
      config: fixtureConfig,
    });
    expect(refScope.scope).toMatchObject({
      kind: "ref",
      base: first,
      target: "main",
      changedCount: 3,
      targetCount: 3,
    });
    expect(refScope.scope && "targetPaths" in refScope.scope).toBe(false);

    await expect(
      runInsight({
        root,
        action: "unexpected-omissions",
        scope: { kind: "ref", base: first, target: "main" },
        provider: pathOnlyProvider,
        ref: first,
        selection,
        ignoreWhitespace: false,
        config: fixtureConfig,
      }),
    ).rejects.toThrow("does not match pinned ref");

    await expect(
      runInsight({
        root,
        action: "unexpected-omissions",
        scope: { kind: "staged" },
        provider: pathOnlyProvider,
        ref: first,
        selection,
        ignoreWhitespace: false,
        config: fixtureConfig,
      }),
    ).rejects.toThrow("requires ref to resolve to HEAD");
    expect(pathOnlyCalls).toBe(0);
  });
});
