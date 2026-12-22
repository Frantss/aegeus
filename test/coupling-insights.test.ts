import { expect, test } from "bun:test";
import {
  DAY_MS,
  DEFAULT_INTELLIGENCE_CONFIG,
  UNKNOWN_OWNER,
  UNKNOWN_OWNER_KEY,
  createModuleMembership,
  resolveModuleMembership,
  type Anchor,
  type ChangeEvent,
  type EventCoverage,
  type InsightContext,
  type IntelligenceConfig,
  type ModuleMembership,
  type ModuleProvider,
  type OwnerIdentity,
  type OwnershipCoverage,
  type OwnershipInputs,
} from "../src/insights/contracts";
import {
  changeAmplification,
  couplingEvolution,
  moduleCoupling,
  relatedFiles,
  reviewerSuggestions,
  unexpectedOmissions,
} from "../src/insights/coupling-insights";

const ANCHOR_TIME = 1_000 * DAY_MS;

const alice: OwnerIdentity = { key: "alice", displayName: "Alice" };

const ownershipCoverage: OwnershipCoverage = {
  blameRowsReused: 0,
  blameRowsFallback: 0,
  missingFiles: [],
  unknownLines: 0,
  ignoreWhitespace: false,
};

type EventOptions = {
  readonly isMerge?: boolean;
};

function changeEvent(
  committedAt: number,
  paths: readonly string[],
  options: EventOptions = {},
  author: OwnerIdentity = alice,
): ChangeEvent {
  return {
    commit: `commit-${committedAt}-${Math.random()}`,
    committedAt,
    author,
    isMerge: options.isMerge ?? false,
    paths,
  };
}

function commitEvent(
  commit: string,
  committedAt: number,
  paths: readonly string[],
  options: EventOptions = {},
  author: OwnerIdentity = alice,
): ChangeEvent {
  return {
    commit,
    committedAt,
    author,
    isMerge: options.isMerge ?? false,
    paths,
  };
}

type ContextOptions = {
  readonly anchor?: Anchor;
  readonly paths?: readonly string[];
  readonly touch?: readonly ChangeEvent[];
  readonly cochange?: readonly ChangeEvent[];
  readonly modules?: ModuleMembership;
  readonly config?: Partial<IntelligenceConfig>;
  readonly owners?: ReadonlyMap<string, OwnerIdentity>;
  readonly linesByFile?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly ownership?: "collected" | "skipped";
};

function makeContext(options: ContextOptions = {}): InsightContext {
  const paths = options.paths ?? ["a.ts"];
  const config: IntelligenceConfig = {
    ...DEFAULT_INTELLIGENCE_CONFIG,
    ...options.config,
  };
  const touch = options.touch ?? [];
  const cochange = options.cochange ?? [];
  const coverage: EventCoverage = {
    totalCommits: touch.length,
    mergeCommits: touch.filter((event) => event.isMerge).length,
    emptyCommits: 0,
    oversizedCommits: 0,
    touchEventCount: touch.length,
    cochangeEventCount: cochange.length,
    maxCommitFiles: config.maxCommitFiles,
  };
  const modules =
    options.modules ??
    createModuleMembership({ modules: [], unassigned: paths });
  return {
    config,
    inputs: {
      anchor: options.anchor ?? {
        oid: "anchor",
        committedAt: ANCHOR_TIME,
      },
      paths,
      events: { touch, cochange, coverage },
      ownership:
        options.ownership === "skipped"
          ? ({ status: "skipped" } as unknown as OwnershipInputs)
          : {
              owners: options.owners ?? new Map(),
              linesByFile: options.linesByFile ?? new Map(),
              coverage: ownershipCoverage,
            },
    },
    modules,
    topologySource: "test",
  } as InsightContext;
}

function lines(
  entries: Record<string, Record<string, number>>,
): ReadonlyMap<string, ReadonlyMap<string, number>> {
  return new Map(
    Object.entries(entries).map(([path, owners]) => [
      path,
      new Map(Object.entries(owners)),
    ]),
  );
}

test("moduleCoupling uses an alternate provider partition, includes unassigned, deduplicates per commit, and ranks directions", async () => {
  const paths = ["src/a.ts", "src/b.ts", "lib/c.ts", "notes/d.md"];
  const anchor = { oid: "anchor", committedAt: ANCHOR_TIME };
  const config = { ...DEFAULT_INTELLIGENCE_CONFIG, minJoint: 3 };
  const provider: ModuleProvider = ({ paths: selected }) =>
    createModuleMembership({
      modules: [
        {
          id: "core",
          name: "Core",
          files: selected.filter((path) => path.startsWith("src/")),
        },
        {
          id: "library",
          name: "Library",
          files: selected.filter((path) => path.startsWith("lib/")),
        },
      ],
      unassigned: selected.filter((path) => path.startsWith("notes/")),
    });
  const membership = await resolveModuleMembership(provider, {
    anchor,
    paths,
    cochangeEvents: [],
    config,
  });
  const context = makeContext({
    paths,
    modules: membership,
    config,
    cochange: [
      commitEvent("c1", ANCHOR_TIME, ["src/a.ts", "lib/c.ts", "notes/d.md"]),
      commitEvent("c2", ANCHOR_TIME, [
        "src/a.ts",
        "src/b.ts",
        "lib/c.ts",
        "notes/d.md",
      ]),
      commitEvent("c3", ANCHOR_TIME, ["src/a.ts", "src/a.ts", "lib/c.ts"]),
      commitEvent("c4", ANCHOR_TIME, ["src/b.ts"]),
      commitEvent("c5", ANCHOR_TIME, ["lib/c.ts"]),
      commitEvent("c6", ANCHOR_TIME, ["notes/d.md"]),
      commitEvent("c7", ANCHOR_TIME, ["src/a.ts", "notes/d.md"]),
    ],
  });
  const report = moduleCoupling(context);
  expect(report.insight).toBe("module-coupling");
  expect(report.config).toEqual(context.config);
  expect(report.provenance.anchorOid).toBe("anchor");
  expect(report.items).toHaveLength(4);
  const find = (source: string, target: string) =>
    report.items.find(
      (item) => item.source.id === source && item.target.id === target,
    );
  const coreToLibrary = find("core", "library");
  expect(coreToLibrary).toMatchObject({
    source: { id: "core", name: "Core", unassigned: false },
    target: { id: "library", name: "Library", unassigned: false },
    joint: 3,
    sourceTouches: 5,
    targetTouches: 4,
    confidence: 0.6,
    reverseConfidence: 0.75,
  });
  expect(coreToLibrary!.asymmetry).toBeCloseTo(0.15, 12);
  expect(find("core", "library")?.reverseConfidence).toBe(
    find("library", "core")?.confidence,
  );
  const unassignedToCore = find("(ungrouped)", "core");
  expect(unassignedToCore).toMatchObject({
    source: { id: "(ungrouped)", name: "(ungrouped)", unassigned: true },
    target: { id: "core", name: "Core", unassigned: false },
    joint: 3,
    sourceTouches: 4,
    targetTouches: 5,
    confidence: 0.75,
    reverseConfidence: 0.6,
  });
  expect(unassignedToCore!.asymmetry).toBeCloseTo(0.15, 12);
  expect(find("library", "(ungrouped)")).toBeUndefined();
  expect(find("(ungrouped)", "library")).toBeUndefined();
  for (let index = 1; index < report.items.length; index += 1) {
    const previous = report.items[index - 1]!;
    const current = report.items[index]!;
    expect(
      previous.confidence > current.confidence ||
        (previous.confidence === current.confidence &&
          previous.joint >= current.joint),
    ).toBe(true);
  }
});

test("module aggregation excludes absent paths but keeps explicitly unassigned paths", () => {
  const membership = createModuleMembership({
    modules: [
      { id: "alpha", name: "Alpha", files: ["one.ts"] },
      { id: "beta", name: "Beta", files: ["two.ts"] },
    ],
    unassigned: ["loose.ts"],
  });
  const context = makeContext({
    paths: ["one.ts", "two.ts", "loose.ts"],
    modules: membership,
    config: { minJoint: 2 },
    cochange: [
      commitEvent("c1", ANCHOR_TIME, ["one.ts", "two.ts"]),
      commitEvent("c2", ANCHOR_TIME, ["one.ts", "two.ts"]),
      commitEvent("c3", ANCHOR_TIME, ["one.ts", "ghost.ts"]),
      commitEvent("c4", ANCHOR_TIME, ["one.ts", "ghost.ts"]),
      commitEvent("c5", ANCHOR_TIME, ["one.ts", "loose.ts"]),
      commitEvent("c6", ANCHOR_TIME, ["one.ts", "loose.ts"]),
    ],
  });
  const items = moduleCoupling(context).items;
  expect(items).toHaveLength(4);
  const alphaBeta = items.find(
    (item) => item.source.id === "alpha" && item.target.id === "beta",
  )!;
  expect(alphaBeta.joint).toBe(2);
  expect(alphaBeta.sourceTouches).toBe(6);
  expect(alphaBeta.targetTouches).toBe(2);
  expect(alphaBeta.confidence).toBe(2 / 6);
  expect(alphaBeta.reverseConfidence).toBe(1);
  const alphaUnassigned = items.find(
    (item) => item.source.id === "alpha" && item.target.id === "(ungrouped)",
  )!;
  expect(alphaUnassigned.target).toEqual({
    id: "(ungrouped)",
    name: "(ungrouped)",
    unassigned: true,
  });
  expect(alphaUnassigned.joint).toBe(2);
  expect(alphaUnassigned.sourceTouches).toBe(6);
  expect(alphaUnassigned.targetTouches).toBe(2);
  expect(alphaUnassigned.confidence).toBe(2 / 6);
  expect(alphaUnassigned.reverseConfidence).toBe(1);
  const amplification = changeAmplification(context, "module").items;
  expect(
    amplification.find((item) => item.module.id === "(ungrouped)"),
  ).toMatchObject({ touches: 2, amplification: 2 });
  const evolution = couplingEvolution(context).items;
  expect(
    evolution.find(
      (item) => item.source.id === "alpha" && item.target.unassigned,
    ),
  ).toMatchObject({ recent: { joint: 2, touches: 6 } });
});

test("reviewer suggestions exclude unknown while retaining its score denominator", () => {
  const context = makeContext({
    owners: new Map([
      [alice.key, alice],
      [UNKNOWN_OWNER_KEY, UNKNOWN_OWNER],
    ]),
    linesByFile: lines({ "a.ts": { alice: 10, [UNKNOWN_OWNER_KEY]: 30 } }),
    cochange: [
      commitEvent("known", ANCHOR_TIME, ["a.ts"], {}, alice),
      commitEvent("unknown", ANCHOR_TIME, ["a.ts"], {}, UNKNOWN_OWNER),
    ],
  });
  expect(reviewerSuggestions(context, ["a.ts"]).items).toEqual([
    {
      author: "Alice",
      ownerScore: 0.25,
      activityScore: 0.5,
      reviewerScore: 0.375,
      touchedFiles: ["a.ts"],
    },
  ]);
});

test("historical-only paths remain available to path-level insights", () => {
  const context = makeContext({
    paths: ["current.ts"],
    config: { minJoint: 1 },
    cochange: [commitEvent("old", ANCHOR_TIME, ["current.ts", "deleted.ts"])],
  });
  expect(relatedFiles(context, "deleted.ts").items).toMatchObject([
    { path: "current.ts", joint: 1, presentAtAnchor: true },
  ]);
  expect(moduleCoupling(context).items).toEqual([]);
  expect(changeAmplification(context, "module").items).toMatchObject([
    { module: { unassigned: true }, touches: 1, amplification: 1 },
  ]);
  expect(changeAmplification(context, "file").items).toMatchObject([
    { path: "current.ts", amplification: 2 },
  ]);
});

test("couplingEvolution uses drift windows, singleton touches, boundary ages, clamped future ages, flags, and null denominators", () => {
  const paths = ["a.ts", "b.ts", "u.txt"];
  const modules = createModuleMembership({
    modules: [
      { id: "a", name: "A", files: ["a.ts"] },
      { id: "b", name: "B", files: ["b.ts"] },
    ],
    unassigned: ["u.txt"],
  });
  const atAge = (ageMs: number) => ANCHOR_TIME - ageMs;
  const context = makeContext({
    paths,
    modules,
    cochange: [
      commitEvent("r1", atAge(-5 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("r2", atAge(50 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("r3", atAge(180 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("r4", atAge(10 * DAY_MS), ["a.ts"]),
      commitEvent("r5", atAge(20 * DAY_MS), ["b.ts"]),
      commitEvent("r6", atAge(30 * DAY_MS), ["a.ts", "u.txt"]),
      commitEvent("r7", atAge(40 * DAY_MS), ["u.txt"]),
      commitEvent("p1", atAge(180 * DAY_MS + 1), ["a.ts", "b.ts"]),
      commitEvent("p2", atAge(360 * DAY_MS - 1), ["a.ts", "b.ts"]),
      commitEvent("p3", atAge(180 * DAY_MS + 2), ["a.ts"]),
      commitEvent("p4", atAge(180 * DAY_MS + 3), ["a.ts", "u.txt"]),
      commitEvent("p5", atAge(180 * DAY_MS + 4), ["b.ts"]),
      commitEvent("p6", atAge(180 * DAY_MS + 5), ["u.txt"]),
      commitEvent("edge-360", atAge(360 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("too-old", atAge(361 * DAY_MS), ["a.ts", "b.ts"]),
    ],
  });
  const report = couplingEvolution(context);
  expect(report.insight).toBe("coupling-evolution");
  expect(report.items).toHaveLength(2);
  const forward = report.items.find(
    (item) => item.source.id === "a" && item.target.id === "b",
  )!;
  expect(forward.recent).toEqual({
    touches: 5,
    joint: 3,
    confidence: 0.6,
  });
  expect(forward.prior).toEqual({
    touches: 4,
    joint: 2,
    confidence: 0.5,
  });
  expect(forward.totalJoint).toBe(5);
  expect(forward.deltaConfidence).toBeCloseTo(0.1, 12);
  expect(forward.flagged).toBe(true);
  const reverse = report.items.find(
    (item) => item.source.id === "b" && item.target.id === "a",
  )!;
  expect(reverse.recent).toEqual({
    touches: 4,
    joint: 3,
    confidence: 0.75,
  });
  expect(reverse.prior).toEqual({
    touches: 3,
    joint: 2,
    confidence: 2 / 3,
  });
  expect(reverse.deltaConfidence).toBeCloseTo(0.75 - 2 / 3, 12);
  expect(reverse.flagged).toBe(false);
  expect(report.items[0]).toEqual(forward);

  const nullContext = makeContext({
    paths,
    modules,
    config: { minJoint: 2, minCouplingDelta: 0.1 },
    cochange: [
      commitEvent("r1", atAge(0), ["a.ts", "b.ts"]),
      commitEvent("r2", atAge(DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("p1", atAge(200 * DAY_MS), ["b.ts"]),
    ],
  });
  const nullReport = couplingEvolution(nullContext);
  const nullForward = nullReport.items.find(
    (item) => item.source.id === "a" && item.target.id === "b",
  )!;
  expect(nullForward.recent).toEqual({
    touches: 2,
    joint: 2,
    confidence: 1,
  });
  expect(nullForward.prior).toEqual({
    touches: 0,
    joint: 0,
    confidence: null,
  });
  expect(nullForward.deltaConfidence).toBeNull();
  expect(nullForward.flagged).toBe(false);
  const nullReverse = nullReport.items.find(
    (item) => item.source.id === "b" && item.target.id === "a",
  )!;
  expect(nullReverse.recent).toEqual({
    touches: 2,
    joint: 2,
    confidence: 1,
  });
  expect(nullReverse.prior).toEqual({
    touches: 1,
    joint: 0,
    confidence: 0,
  });
  expect(nullReverse.deltaConfidence).toBe(1);
  expect(nullReverse.flagged).toBe(true);

  const boundaryContext = makeContext({
    paths,
    modules,
    config: { minJoint: 2, minCouplingDelta: 0.1 },
    cochange: [
      commitEvent("recent-1", atAge(0), ["a.ts", "b.ts"]),
      commitEvent("recent-2", atAge(DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("edge-180", atAge(180 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("edge-360", atAge(360 * DAY_MS), ["a.ts", "b.ts"]),
      commitEvent("too-old", atAge(361 * DAY_MS), ["a.ts", "b.ts"]),
    ],
  });
  const boundaryReport = couplingEvolution(boundaryContext);
  expect(boundaryReport.items).toHaveLength(2);
  for (const item of boundaryReport.items) {
    expect(item.recent).toEqual({
      touches: 3,
      joint: 3,
      confidence: 1,
    });
    expect(item.prior).toEqual({
      touches: 0,
      joint: 0,
      confidence: null,
    });
    expect(item.totalJoint).toBe(3);
    expect(item.deltaConfidence).toBeNull();
    expect(item.flagged).toBe(false);
  }
});

test("changeAmplification computes file amplification with singleton commits, medians, current-file scope, support floor, and exclusions", () => {
  const paths = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
  const oversizedPaths = [
    "a.ts",
    ...Array.from({ length: 50 }, (_, index) => `bulk/${index}.ts`),
  ];
  const cochange = [
    commitEvent("c1", ANCHOR_TIME, ["a.ts"]),
    commitEvent("c2", ANCHOR_TIME, ["a.ts", "b.ts"]),
    commitEvent("c3", ANCHOR_TIME, ["a.ts", "b.ts", "c.ts"]),
    commitEvent("c4", ANCHOR_TIME, ["a.ts", "b.ts", "c.ts", "d.ts"]),
    commitEvent("c5", ANCHOR_TIME, [
      "a.ts",
      "a.ts",
      "b.ts",
      "c.ts",
      "d.ts",
      "e.ts",
    ]),
    commitEvent("old-1", ANCHOR_TIME, ["old.ts"]),
    commitEvent("old-2", ANCHOR_TIME, ["old.ts"]),
    commitEvent("old-3", ANCHOR_TIME, ["old.ts"]),
    commitEvent("old-4", ANCHOR_TIME, ["old.ts"]),
    commitEvent("old-5", ANCHOR_TIME, ["old.ts"]),
  ];
  const touch = [
    ...cochange,
    changeEvent(ANCHOR_TIME, ["a.ts"], { isMerge: true }),
    changeEvent(ANCHOR_TIME, oversizedPaths),
  ];
  const context = makeContext({
    paths,
    touch,
    cochange,
  });
  const report = changeAmplification(context);
  expect(report.insight).toBe("change-amplification");
  expect(report.items).toEqual([
    {
      kind: "file",
      path: "a.ts",
      touches: 5,
      amplification: 3,
      median: 3,
      excludedTouches: 2,
    },
  ]);
  expect(
    changeAmplification(context).items.some((item) => item.path === "old.ts"),
  ).toBe(false);
});

test("changeAmplification groups by modules, deduplicates paths within a commit, uses group breadth, includes unassigned, and reports median and exclusions", () => {
  const paths = ["a1.ts", "a2.ts", "b.ts", "u.ts"];
  const modules = createModuleMembership({
    modules: [
      { id: "module-a", name: "Module A", files: ["a1.ts", "a2.ts"] },
      { id: "module-b", name: "Module B", files: ["b.ts"] },
    ],
    unassigned: ["u.ts"],
  });
  const cochange = [
    commitEvent("m1", ANCHOR_TIME, ["a1.ts", "a2.ts"]),
    commitEvent("m2", ANCHOR_TIME, ["a1.ts", "b.ts"]),
    commitEvent("m3", ANCHOR_TIME, ["a2.ts", "u.ts"]),
    commitEvent("m4", ANCHOR_TIME, ["u.ts"]),
    commitEvent("m5", ANCHOR_TIME, ["a1.ts", "b.ts", "u.ts"]),
    commitEvent("m6", ANCHOR_TIME, ["a1.ts"]),
  ];
  const touch = [
    ...cochange,
    changeEvent(ANCHOR_TIME, ["a2.ts"], { isMerge: true }),
  ];
  const context = makeContext({
    paths,
    modules,
    config: { minJoint: 2 },
    touch,
    cochange,
  });
  const report = changeAmplification(context, "module");
  expect(report.insight).toBe("change-amplification");
  expect(report.items).toEqual([
    {
      kind: "module",
      module: { id: "module-b", name: "Module B", unassigned: false },
      touches: 2,
      amplification: 2.5,
      median: 2.5,
      excludedTouches: 0,
    },
    {
      kind: "module",
      module: { id: "(ungrouped)", name: "(ungrouped)", unassigned: true },
      touches: 3,
      amplification: 2,
      median: 2,
      excludedTouches: 0,
    },
    {
      kind: "module",
      module: { id: "module-a", name: "Module A", unassigned: false },
      touches: 5,
      amplification: 9 / 5,
      median: 2,
      excludedTouches: 1,
    },
  ]);
});

test("relatedFiles reports directional confidence, jaccard, reverse confidence, current presence, non-anchor paths, and support thresholds", () => {
  const cochange: ChangeEvent[] = [];
  for (let index = 0; index < 5; index += 1) {
    cochange.push(
      commitEvent(`ab-${index}`, ANCHOR_TIME, ["a.ts", "a.ts", "b.ts"]),
    );
  }
  for (let index = 0; index < 3; index += 1) {
    cochange.push(commitEvent(`ad-${index}`, ANCHOR_TIME, ["a.ts", "d.ts"]));
  }
  for (let index = 0; index < 2; index += 1) {
    cochange.push(commitEvent(`ac-${index}`, ANCHOR_TIME, ["a.ts", "c.ts"]));
  }
  cochange.push(commitEvent("solo-a", ANCHOR_TIME, ["a.ts"]));
  cochange.push(commitEvent("solo-s", ANCHOR_TIME, ["solo.ts"]));
  const context = makeContext({
    paths: ["a.ts", "c.ts", "d.ts"],
    config: { minJoint: 3 },
    cochange,
  });
  const report = relatedFiles(context, "a.ts");
  expect(report.insight).toBe("related-files");
  expect(report.items).toEqual([
    {
      path: "b.ts",
      joint: 5,
      confidence: 5 / 11,
      reverseConfidence: 1,
      jaccard: 5 / 11,
      presentAtAnchor: false,
    },
    {
      path: "d.ts",
      joint: 3,
      confidence: 3 / 11,
      reverseConfidence: 1,
      jaccard: 3 / 11,
      presentAtAnchor: true,
    },
  ]);
  expect(relatedFiles(context, "b.ts").items).toEqual([
    {
      path: "a.ts",
      joint: 5,
      confidence: 1,
      reverseConfidence: 5 / 11,
      jaccard: 5 / 11,
      presentAtAnchor: true,
    },
  ]);
  expect(relatedFiles(context, "solo.ts").items).toEqual([]);
  expect(relatedFiles(context, "missing.ts").items).toEqual([]);
});

test("unexpectedOmissions scores target candidates, excludes changed paths and absent targets, applies the flag threshold, and ranks seeds", () => {
  const cochange: ChangeEvent[] = [];
  let commitIndex = 0;
  const add = (count: number, paths: readonly string[]) => {
    for (let index = 0; index < count; index += 1) {
      commitIndex += 1;
      cochange.push(commitEvent(`omission-${commitIndex}`, ANCHOR_TIME, paths));
    }
  };
  add(7, ["a.ts", "q1.ts"]);
  add(3, ["a.ts", "q2.ts"]);
  add(3, ["b.ts", "q1.ts"]);
  add(2, ["b.ts"]);
  add(5, ["b.ts", "q3.ts"]);
  const context = makeContext({
    paths: ["other.ts"],
    config: { minJoint: 3, minOmissionConfidence: 0.5 },
    cochange,
  });
  const target = new Set([
    "a.ts",
    "b.ts",
    "q1.ts",
    "q2.ts",
    "q3.ts",
    "untouched.ts",
  ]);
  const report = unexpectedOmissions(context, ["a.ts", "a.ts", "b.ts"], target);
  expect(report.insight).toBe("unexpected-omissions");
  expect(report.items).toEqual([
    {
      path: "q1.ts",
      seed: "a.ts",
      joint: 7,
      confidence: 0.7,
      jaccard: 7 / 13,
      flagged: true,
    },
    {
      path: "q3.ts",
      seed: "b.ts",
      joint: 5,
      confidence: 0.5,
      jaccard: 0.5,
      flagged: true,
    },
    {
      path: "q2.ts",
      seed: "a.ts",
      joint: 3,
      confidence: 0.3,
      jaccard: 0.3,
      flagged: false,
    },
  ]);
  const narrowed = unexpectedOmissions(
    context,
    ["a.ts", "b.ts"],
    new Set(["a.ts", "b.ts", "q1.ts", "q2.ts"]),
  );
  expect(narrowed.items.map((item) => item.path)).toEqual(["q1.ts", "q2.ts"]);
  expect(unexpectedOmissions(context, [], target).items).toEqual([]);
});

test("reviewerSuggestions combines ownership and weighted activity, shows touched changed files, sanitizes identities, and ranks", () => {
  const aliceEmail: OwnerIdentity = {
    key: "alice@example.com",
    displayName: "Alice",
  };
  const bobEmail: OwnerIdentity = {
    key: "bob@corp.test",
    displayName: "Bob",
  };
  const daveEmail: OwnerIdentity = {
    key: "dave@example.org",
    displayName: "dave@example.org",
  };
  const carolLocal: OwnerIdentity = { key: "carol", displayName: "Carol" };
  const owners = new Map<string, OwnerIdentity>([
    [aliceEmail.key, aliceEmail],
    [bobEmail.key, bobEmail],
    [carolLocal.key, carolLocal],
    [daveEmail.key, daveEmail],
  ]);
  const cochange = [
    commitEvent("e1", ANCHOR_TIME, ["a.ts"], {}, aliceEmail),
    commitEvent(
      "e2",
      ANCHOR_TIME - 180 * DAY_MS,
      ["a.ts", "b.ts"],
      {},
      aliceEmail,
    ),
    commitEvent("e3", ANCHOR_TIME + 180 * DAY_MS, ["b.ts"], {}, aliceEmail),
    commitEvent("e4", ANCHOR_TIME - 90 * DAY_MS, ["b.ts"], {}, bobEmail),
    commitEvent(
      "e5",
      ANCHOR_TIME - 360 * DAY_MS,
      ["a.ts", "b.ts"],
      {},
      bobEmail,
    ),
    commitEvent("e6", ANCHOR_TIME, ["b.ts"], {}, daveEmail),
    commitEvent("e7", ANCHOR_TIME, ["c.ts"], {}, bobEmail),
  ];
  const context = makeContext({
    paths: ["a.ts", "b.ts", "c.ts"],
    owners,
    linesByFile: lines({
      "a.ts": { [aliceEmail.key]: 60, [bobEmail.key]: 40 },
      "b.ts": { [aliceEmail.key]: 80, [carolLocal.key]: 20 },
      "c.ts": { [carolLocal.key]: 100 },
    }),
    cochange,
  });
  const report = reviewerSuggestions(context, ["a.ts", "b.ts", "a.ts"]);
  expect(report.insight).toBe("reviewer-suggestions");
  const bobWeight = 2 ** -0.5 + 0.25 + 0.25;
  const totalWeight = 3 + bobWeight + 1;
  const expected = [
    {
      author: "Alice",
      reviewerScore: (0.7 + 3 / totalWeight) / 2,
      ownerScore: 0.7,
      activityScore: 3 / totalWeight,
      touchedFiles: ["a.ts", "b.ts"],
    },
    {
      author: "Bob",
      reviewerScore: (0.2 + bobWeight / totalWeight) / 2,
      ownerScore: 0.2,
      activityScore: bobWeight / totalWeight,
      touchedFiles: ["a.ts", "b.ts"],
    },
    {
      author: "<redacted>",
      reviewerScore: (0 + 1 / totalWeight) / 2,
      ownerScore: 0,
      activityScore: 1 / totalWeight,
      touchedFiles: ["b.ts"],
    },
    {
      author: "Carol",
      reviewerScore: (0.1 + 0) / 2,
      ownerScore: 0.1,
      activityScore: 0,
      touchedFiles: [],
    },
  ];
  expect(report.items).toHaveLength(expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    const actual = report.items[index]!;
    const wanted = expected[index]!;
    expect(actual.author).toBe(wanted.author);
    expect(actual.reviewerScore).toBeCloseTo(wanted.reviewerScore, 12);
    expect(actual.ownerScore).toBeCloseTo(wanted.ownerScore!, 12);
    expect(actual.activityScore).toBeCloseTo(wanted.activityScore!, 12);
    expect(actual.touchedFiles).toEqual(wanted.touchedFiles);
  }
  const serialized = JSON.stringify(report);
  expect(serialized).not.toContain("alice@example.com");
  expect(serialized).not.toContain("bob@corp.test");
  expect(serialized).not.toContain("dave@example.org");
});

test("reviewerSuggestions falls back when ownership or activity is unavailable and orders ties by author key", () => {
  const ann: OwnerIdentity = { key: "a@example.org", displayName: "Ann" };
  const zed: OwnerIdentity = { key: "z@example.org", displayName: "Zed" };
  const activityOnly = makeContext({
    paths: ["p.ts"],
    cochange: [
      commitEvent("tie-z", ANCHOR_TIME, ["p.ts"], {}, zed),
      commitEvent("tie-a", ANCHOR_TIME, ["p.ts"], {}, ann),
    ],
  });
  const activityReport = reviewerSuggestions(activityOnly, ["p.ts"]);
  expect(
    activityReport.items.map((item) => ({
      author: item.author,
      reviewerScore: item.reviewerScore,
      ownerScore: item.ownerScore,
      activityScore: item.activityScore,
      touchedFiles: item.touchedFiles,
    })),
  ).toEqual([
    {
      author: "Ann",
      reviewerScore: 0.5,
      ownerScore: null,
      activityScore: 0.5,
      touchedFiles: ["p.ts"],
    },
    {
      author: "Zed",
      reviewerScore: 0.5,
      ownerScore: null,
      activityScore: 0.5,
      touchedFiles: ["p.ts"],
    },
  ]);
  expect(JSON.stringify(activityReport)).not.toContain("@example.org");

  const skippedOwnership = makeContext({
    paths: ["p.ts"],
    ownership: "skipped",
    cochange: [commitEvent("skipped-owner", ANCHOR_TIME, ["p.ts"], {}, ann)],
  });
  expect(reviewerSuggestions(skippedOwnership, ["p.ts"]).items).toEqual([
    {
      author: "Ann",
      reviewerScore: 1,
      ownerScore: null,
      activityScore: 1,
      touchedFiles: ["p.ts"],
    },
  ]);

  const ownershipOnly = makeContext({
    paths: ["p.ts"],
    owners: new Map<string, OwnerIdentity>([
      [ann.key, ann],
      [zed.key, zed],
    ]),
    linesByFile: lines({
      "p.ts": { [ann.key]: 30, [zed.key]: 10 },
    }),
  });
  const ownershipReport = reviewerSuggestions(ownershipOnly, ["p.ts"]);
  expect(ownershipReport.items).toEqual([
    {
      author: "Ann",
      reviewerScore: 0.75,
      ownerScore: 0.75,
      activityScore: null,
      touchedFiles: [],
    },
    {
      author: "Zed",
      reviewerScore: 0.25,
      ownerScore: 0.25,
      activityScore: null,
      touchedFiles: [],
    },
  ]);
  expect(reviewerSuggestions(ownershipOnly, []).items).toEqual([]);
});
