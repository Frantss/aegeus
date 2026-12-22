import { expect, test } from "bun:test";
import {
  DAY_MS,
  DEFAULT_INTELLIGENCE_CONFIG,
  UNASSIGNED_MODULE_NAME,
  UNKNOWN_OWNER,
  UNKNOWN_OWNER_KEY,
  createModuleMembership,
  resolveModuleMembership,
  type ChangeEvent,
  type EventCoverage,
  type InsightContext,
  type IntelligenceConfig,
  type ModuleMembership,
  type ModuleProvider,
  type OwnerIdentity,
} from "../src/insights/contracts";
import {
  activeHotspots,
  hotspotDrift,
  inactiveOwnership,
  maintenanceExposure,
  ownershipConcentration,
  redundancy,
} from "../src/insights/ownership-insights";

const ANCHOR_TIME = Date.UTC(2025, 0, 1);

type Fixture = {
  readonly anchorAt?: number;
  readonly config?: Partial<IntelligenceConfig>;
  readonly paths: readonly string[];
  readonly linesByFile: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly owners: readonly OwnerIdentity[];
  readonly modules: ModuleMembership;
  readonly touch?: readonly ChangeEvent[];
  readonly missingFiles?: readonly string[];
  readonly unknownLines?: number;
};

function owner(key: string, displayName = key): OwnerIdentity {
  return { key, displayName };
}

function lines(entries: readonly [string, number][]): Map<string, number> {
  return new Map(entries);
}

function createContext(fixture: Fixture): InsightContext {
  const touch = fixture.touch ?? [];
  const cochange = touch.filter(
    (event) =>
      !event.isMerge &&
      event.paths.length >= 1 &&
      event.paths.length <= DEFAULT_INTELLIGENCE_CONFIG.maxCommitFiles,
  );
  const coverage: EventCoverage = {
    totalCommits: touch.length,
    mergeCommits: touch.filter((event) => event.isMerge).length,
    emptyCommits: 0,
    oversizedCommits: 0,
    touchEventCount: touch.length,
    cochangeEventCount: cochange.length,
    maxCommitFiles: DEFAULT_INTELLIGENCE_CONFIG.maxCommitFiles,
  };
  const linesByFile = new Map(
    [...fixture.linesByFile].map(([path, owners]) => [path, new Map(owners)]),
  );
  const config = { ...DEFAULT_INTELLIGENCE_CONFIG, ...fixture.config };
  const context: InsightContext = {
    config,
    inputs: {
      anchor: {
        oid: "anchor-oid",
        committedAt: fixture.anchorAt ?? ANCHOR_TIME,
      },
      paths: [...fixture.paths],
      events: { touch, cochange, coverage },
      ownership: {
        owners: new Map(
          fixture.owners.map((identity) => [identity.key, identity]),
        ),
        linesByFile,
        coverage: {
          blameRowsReused: 0,
          blameRowsFallback: 0,
          missingFiles: [...(fixture.missingFiles ?? [])],
          unknownLines: fixture.unknownLines ?? 0,
          ignoreWhitespace: false,
        },
      },
    },
    modules: fixture.modules,
    topologySource: "test-topology",
  };
  return context;
}

function touch(
  commit: string,
  committedAt: number,
  author: OwnerIdentity,
  paths: readonly string[],
  isMerge = false,
): ChangeEvent {
  return { commit, committedAt, author, isMerge, paths };
}

test("ownership concentration ranks top owners, normalizes identities, and redacts emails", () => {
  const context = createContext({
    anchorAt: ANCHOR_TIME,
    paths: ["src/b.ts", "docs/readme.md", "src/missing.ts", "src/a.ts"],
    owners: [
      owner(" Alice@Example.com ", "Alice Smith"),
      owner("bob", "Bob"),
      UNKNOWN_OWNER,
    ],
    modules: createModuleMembership({
      modules: [
        {
          id: "src",
          name: "Source",
          files: ["src/a.ts", "src/b.ts", "src/missing.ts"],
        },
        { id: "docs", name: "Docs", files: ["docs/readme.md"] },
      ],
    }),
    linesByFile: new Map([
      [
        "src/a.ts",
        lines([
          [" Alice@Example.com ", 80],
          ["bob", 20],
        ]),
      ],
      [
        "src/b.ts",
        lines([
          ["alice@example.com", 10],
          ["bob", 10],
        ]),
      ],
      ["docs/readme.md", lines([["bob", 30]])],
    ]),
    missingFiles: ["src/missing.ts"],
  });

  const fileReport = ownershipConcentration(context);
  expect(fileReport.insight).toBe("ownership-concentration");
  expect(
    fileReport.items.map((item) => (item.by === "file" ? item.path : null)),
  ).toEqual(["src/a.ts", "docs/readme.md", "src/b.ts"]);
  expect(fileReport.items[0]).toMatchObject({
    by: "file",
    path: "src/a.ts",
    moduleId: "src",
    moduleName: "Source",
    ownerKey: "a***@example.com",
    owner: "Alice Smith",
    topOwnerLines: 80,
    share: 0.8,
    totalLines: 100,
    concentrated: true,
    hasUnknown: false,
    unknownLines: 0,
  });
  expect(fileReport.items[1]).toMatchObject({
    path: "docs/readme.md",
    moduleId: "docs",
    moduleName: "Docs",
    ownerKey: "bob",
    owner: "Bob",
    topOwnerLines: 30,
    share: 1,
    totalLines: 30,
    concentrated: true,
  });
  expect(fileReport.items[2]).toMatchObject({
    path: "src/b.ts",
    ownerKey: "a***@example.com",
    owner: "Alice Smith",
    topOwnerLines: 10,
    share: 0.5,
    totalLines: 20,
    concentrated: false,
  });
  expect(
    fileReport.items.some(
      (item) => item.by === "file" && item.path === "src/missing.ts",
    ),
  ).toBe(false);
  expect(JSON.stringify(fileReport).toLowerCase()).not.toContain(
    "alice@example.com",
  );

  const moduleReport = ownershipConcentration(context, "module");
  expect(
    moduleReport.items.map((item) => ({
      by: item.by,
      moduleId: item.moduleId === null ? null : String(item.moduleId),
      moduleName: item.moduleName,
      fileCount: item.by === "module" ? item.fileCount : undefined,
    })),
  ).toEqual([
    {
      by: "module",
      moduleId: "src",
      moduleName: "Source",
      fileCount: 2,
    },
    {
      by: "module",
      moduleId: "docs",
      moduleName: "Docs",
      fileCount: 1,
    },
  ]);
  expect(moduleReport.items[0]).toMatchObject({
    ownerKey: "a***@example.com",
    owner: "Alice Smith",
    topOwnerLines: 90,
    totalLines: 120,
    share: 0.75,
    concentrated: false,
  });
});

test("redundancy computes 50/80/90 coverage, flags Unknown, and applies minLines", () => {
  const context = createContext({
    paths: ["small.ts", "b.ts", "a.ts", "missing.ts"],
    owners: [
      owner("alice", "Alice"),
      owner("bob", "Bob"),
      owner("carol", "Carol"),
      UNKNOWN_OWNER,
    ],
    modules: createModuleMembership({
      modules: [
        {
          id: "all",
          name: "All",
          files: ["a.ts", "b.ts", "small.ts", "missing.ts"],
        },
      ],
    }),
    linesByFile: new Map([
      [
        "a.ts",
        lines([
          ["alice", 10],
          ["bob", 6],
          ["carol", 4],
        ]),
      ],
      [
        "b.ts",
        lines([
          ["alice", 12],
          [UNKNOWN_OWNER_KEY, 8],
        ]),
      ],
      [
        "small.ts",
        lines([
          ["alice", 18],
          ["bob", 1],
        ]),
      ],
    ]),
    missingFiles: ["missing.ts"],
    unknownLines: 8,
  });

  const fileReport = redundancy(context);
  expect(
    fileReport.items.map((item) => (item.by === "file" ? item.path : null)),
  ).toEqual(["a.ts", "b.ts"]);
  expect(fileReport.items[0]).toMatchObject({
    by: "file",
    path: "a.ts",
    totalLines: 20,
    ownerCount: 3,
    coverage50: 1,
    coverage80: 2,
    coverage90: 3,
    hasUnknown: false,
    unknownLines: 0,
  });
  expect(fileReport.items[1]).toMatchObject({
    path: "b.ts",
    totalLines: 20,
    ownerCount: 2,
    coverage50: 1,
    coverage80: 2,
    coverage90: 2,
    hasUnknown: true,
    unknownLines: 8,
  });
  for (const item of fileReport.items) {
    expect(item.coverage50).toBeLessThanOrEqual(item.coverage80);
    expect(item.coverage80).toBeLessThanOrEqual(item.coverage90);
  }

  const moduleReport = redundancy(context, "module");
  expect(moduleReport.items).toHaveLength(1);
  expect(moduleReport.items[0]).toMatchObject({
    by: "module",
    moduleId: "all",
    moduleName: "All",
    fileCount: 3,
    totalLines: 59,
    ownerCount: 4,
    coverage50: 1,
    coverage80: 2,
    coverage90: 3,
    hasUnknown: true,
    unknownLines: 8,
  });

  const strictContext = createContext({
    paths: ["a.ts"],
    config: { minLines: 21 },
    owners: [owner("alice", "Alice")],
    modules: createModuleMembership({
      modules: [{ id: "all", name: "All", files: ["a.ts"] }],
    }),
    linesByFile: new Map([["a.ts", lines([["alice", 20]])]]),
  });
  expect(redundancy(strictContext).items).toEqual([]);
});

test("inactive ownership excludes absent paths from group activity but preserves explicit unassigned activity", () => {
  const alice = owner("alice", "Alice");
  const bob = owner("bob", "Bob");
  const context = createContext({
    paths: ["loose.ts"],
    owners: [alice, bob],
    modules: createModuleMembership({ modules: [], unassigned: ["loose.ts"] }),
    linesByFile: new Map([
      [
        "loose.ts",
        lines([
          ["alice", 10],
          ["bob", 10],
        ]),
      ],
    ]),
    touch: [
      touch("deleted", ANCHOR_TIME, alice, ["deleted.ts"]),
      touch("unassigned", ANCHOR_TIME, bob, ["loose.ts"]),
    ],
  });
  expect(inactiveOwnership(context).items).toMatchObject([
    { path: "loose.ts", repoInactiveLines: 0, groupInactiveLines: 10 },
  ]);
});

test("inactive ownership uses E_touch merges and inclusive windows, separating repo and group activity", () => {
  const alice = owner("alice", "Alice");
  const bob = owner("bob", "Bob");
  const carol = owner("carol", "Carol");
  const context = createContext({
    paths: ["u.ts", "b.ts", "a.ts"],
    owners: [alice, bob, carol],
    modules: createModuleMembership({
      modules: [
        { id: "A", name: "Alpha", files: ["a.ts"] },
        { id: "B", name: "Beta", files: ["b.ts"] },
      ],
      unassigned: ["u.ts"],
    }),
    linesByFile: new Map([
      [
        "a.ts",
        lines([
          ["alice", 50],
          ["bob", 30],
          ["carol", 20],
        ]),
      ],
      [
        "b.ts",
        lines([
          ["bob", 25],
          ["carol", 75],
        ]),
      ],
      ["u.ts", lines([["alice", 100]])],
    ]),
    touch: [
      touch(
        "merge-at-limit",
        ANCHOR_TIME - 180 * DAY_MS,
        alice,
        ["a.ts", "u.ts"],
        true,
      ),
      touch("just-outside", ANCHOR_TIME - 180 * DAY_MS - 1, bob, [
        "a.ts",
        "b.ts",
      ]),
      touch("in-group", ANCHOR_TIME - 100 * DAY_MS, carol, ["a.ts", "a.ts"]),
    ],
  });

  const fileReport = inactiveOwnership(context);
  expect(
    fileReport.items.map((item) => (item.by === "file" ? item.path : null)),
  ).toEqual(["a.ts", "b.ts", "u.ts"]);
  expect(fileReport.items[0]).toMatchObject({
    by: "file",
    path: "a.ts",
    moduleId: "A",
    moduleName: "Alpha",
    totalLines: 100,
    repoInactiveLines: 30,
    repoInactiveShare: 0.3,
    groupInactiveLines: 30,
    groupInactiveShare: 0.3,
  });
  expect(fileReport.items[1]).toMatchObject({
    path: "b.ts",
    moduleId: "B",
    moduleName: "Beta",
    totalLines: 100,
    repoInactiveLines: 25,
    repoInactiveShare: 0.25,
    groupInactiveLines: 100,
    groupInactiveShare: 1,
  });
  expect(fileReport.items[2]).toMatchObject({
    path: "u.ts",
    moduleId: null,
    moduleName: UNASSIGNED_MODULE_NAME,
    totalLines: 100,
    repoInactiveLines: 0,
    repoInactiveShare: 0,
    groupInactiveLines: 0,
    groupInactiveShare: 0,
  });

  const moduleReport = inactiveOwnership(context, "module");
  expect(
    moduleReport.items.map((item) => ({
      moduleId: item.moduleId === null ? null : String(item.moduleId),
      moduleName: item.moduleName,
      fileCount: item.by === "module" ? item.fileCount : undefined,
      repoInactiveShare: item.repoInactiveShare,
      groupInactiveShare: item.groupInactiveShare,
    })),
  ).toEqual([
    {
      moduleId: "A",
      moduleName: "Alpha",
      fileCount: 1,
      repoInactiveShare: 0.3,
      groupInactiveShare: 0.3,
    },
    {
      moduleId: "B",
      moduleName: "Beta",
      fileCount: 1,
      repoInactiveShare: 0.25,
      groupInactiveShare: 1,
    },
    {
      moduleId: null,
      moduleName: UNASSIGNED_MODULE_NAME,
      fileCount: 1,
      repoInactiveShare: 0,
      groupInactiveShare: 0,
    },
  ]);
});

test("active hotspots deduplicate commits, include merges, clamp skew, and honor the 90d boundary", () => {
  const alice = owner("alice", "Alice");
  const bob = owner("bob", "Bob");
  const carol = owner("carol", "Carol");
  const context = createContext({
    paths: ["none.ts", "c.ts", "b.ts", "a.ts"],
    owners: [alice, bob, carol],
    modules: createModuleMembership({ modules: [] }),
    linesByFile: new Map(),
    touch: [
      touch("c1", ANCHOR_TIME, alice, ["a.ts", "a.ts"], true),
      touch("c2", ANCHOR_TIME - 90 * DAY_MS, bob, ["a.ts", "b.ts"]),
      touch("c2", ANCHOR_TIME - 90 * DAY_MS, bob, ["b.ts", "a.ts"]),
      touch("c3", ANCHOR_TIME - 90 * DAY_MS - 1, bob, ["a.ts"]),
      touch("c4", ANCHOR_TIME + 5000, carol, ["c.ts"]),
      touch("c5", ANCHOR_TIME - 200 * DAY_MS, alice, ["a.ts"]),
    ],
  });

  const report = activeHotspots(context);
  expect(report.items.map((item) => item.path)).toEqual([
    "a.ts",
    "c.ts",
    "b.ts",
  ]);
  expect(report.items[0]).not.toHaveProperty("moduleId");
  expect(report.items[0]).not.toHaveProperty("moduleName");
  expect(report.items[0]).toMatchObject({
    path: "a.ts",
    recentTouches90: 2,
    touchCount: 4,
    mergeTouches: 1,
    lastTouch: {
      commit: "c1",
      committedAt: ANCHOR_TIME,
      ageMs: 0,
    },
  });
  expect(report.items[0]!.recencyWeight).toBeCloseTo(
    1 + 2 * Math.SQRT1_2 + Math.pow(2, -200 / 180),
    10,
  );
  expect(report.items[1]).toMatchObject({
    path: "c.ts",
    recencyWeight: 1,
    recentTouches90: 1,
    touchCount: 1,
    mergeTouches: 0,
    lastTouch: {
      commit: "c4",
      committedAt: ANCHOR_TIME + 5000,
      ageMs: 0,
    },
  });
  expect(report.items[2]).toMatchObject({
    path: "b.ts",
    recentTouches90: 1,
    touchCount: 1,
    mergeTouches: 0,
    lastTouch: {
      commit: "c2",
      committedAt: ANCHOR_TIME - 90 * DAY_MS,
      ageMs: 90 * DAY_MS,
    },
  });
  expect(report.items[2]!.recencyWeight).toBeCloseTo(Math.SQRT1_2, 10);
  expect(report.items.some((item) => item.path === "none.ts")).toBe(false);
});

test("hotspot drift uses recent [0,180d] and prior (180d,360d) windows", () => {
  const alice = owner("alice", "Alice");
  const events: ChangeEvent[] = [];
  let counter = 0;
  const add = (path: string, ageMs: number): void => {
    counter++;
    events.push(touch(`d${counter}`, ANCHOR_TIME - ageMs, alice, [path]));
  };

  for (const age of [0, 10 * DAY_MS, 20 * DAY_MS]) add("emerging.ts", age);
  for (const age of [DAY_MS, 100 * DAY_MS, 180 * DAY_MS]) {
    add("boundary.ts", age);
  }
  for (const age of [180 * DAY_MS + 1, 360 * DAY_MS, 360 * DAY_MS + 1]) {
    add("boundary.ts", age);
  }
  add("declining.ts", 10 * DAY_MS);
  for (const age of [190 * DAY_MS, 220 * DAY_MS, 280 * DAY_MS]) {
    add("declining.ts", age);
  }
  for (const age of [200 * DAY_MS, 250 * DAY_MS, 300 * DAY_MS, 360 * DAY_MS]) {
    add("old-only.ts", age);
  }
  for (const age of [
    0,
    DAY_MS,
    2 * DAY_MS,
    200 * DAY_MS,
    201 * DAY_MS,
    202 * DAY_MS,
  ]) {
    add("flat.ts", age);
  }
  for (const age of [0, DAY_MS]) add("few.ts", age);
  for (let index = 0; index < 3; index++) {
    add("exact360.ts", 360 * DAY_MS);
  }

  const paths = [
    "untouched.ts",
    "exact360.ts",
    "flat.ts",
    "few.ts",
    "old-only.ts",
    "declining.ts",
    "boundary.ts",
    "emerging.ts",
  ];
  const context = createContext({
    paths,
    owners: [alice],
    modules: createModuleMembership({ modules: [] }),
    linesByFile: new Map(),
    touch: events,
  });

  const report = hotspotDrift(context);
  expect(report.items.map((item) => item.path)).toEqual([
    "emerging.ts",
    "old-only.ts",
    "boundary.ts",
    "declining.ts",
  ]);
  expect(report.items[0]).not.toHaveProperty("moduleId");
  expect(report.items[0]).not.toHaveProperty("moduleName");
  expect(report.items[0]).toMatchObject({
    path: "emerging.ts",
    recent180: 3,
    prior180: 0,
    delta: 3,
    trend: "emerging",
  });
  expect(report.items[1]).toMatchObject({
    path: "old-only.ts",
    recent180: 0,
    prior180: 3,
    delta: -3,
    trend: "declining",
  });
  expect(report.items[2]).toMatchObject({
    path: "boundary.ts",
    recent180: 3,
    prior180: 1,
    delta: 2,
    trend: "emerging",
  });
  expect(report.items[3]).toMatchObject({
    path: "declining.ts",
    recent180: 1,
    prior180: 3,
    delta: -2,
    trend: "declining",
  });
  expect(report.items[0]!.recencyWeight).toBeGreaterThan(
    report.items[1]!.recencyWeight,
  );
  expect(report.items[2]!.recencyWeight).toBeGreaterThan(
    report.items[3]!.recencyWeight,
  );
});

test("maintenance exposure applies concentration, size, and 90d activity gates", () => {
  const alice = owner("alice", "Alice");
  const bob = owner("bob", "Bob");
  const context = createContext({
    paths: [
      "old.ts",
      "split.ts",
      "small.ts",
      "boundary90.ts",
      "unknown.ts",
      "hot.ts",
      "missing.ts",
    ],
    owners: [alice, bob, UNKNOWN_OWNER],
    modules: createModuleMembership({ modules: [] }),
    linesByFile: new Map([
      [
        "hot.ts",
        lines([
          ["alice", 80],
          ["bob", 20],
        ]),
      ],
      [
        "boundary90.ts",
        lines([
          ["alice", 16],
          ["bob", 4],
        ]),
      ],
      ["unknown.ts", lines([[UNKNOWN_OWNER_KEY, 30]])],
      ["old.ts", lines([["alice", 100]])],
      ["small.ts", lines([["alice", 19]])],
      [
        "split.ts",
        lines([
          ["alice", 15],
          ["bob", 15],
        ]),
      ],
    ]),
    missingFiles: ["missing.ts"],
    unknownLines: 30,
    touch: [
      touch("hot-1", ANCHOR_TIME, alice, ["hot.ts"], true),
      touch("hot-2", ANCHOR_TIME - 90 * DAY_MS, bob, ["hot.ts"]),
      touch("boundary", ANCHOR_TIME - 90 * DAY_MS, alice, ["boundary90.ts"]),
      touch("unknown", ANCHOR_TIME, UNKNOWN_OWNER, ["unknown.ts"]),
      touch("old", ANCHOR_TIME - 90 * DAY_MS - 1, alice, ["old.ts"]),
      touch("small", ANCHOR_TIME, alice, ["small.ts"]),
      touch("split", ANCHOR_TIME, alice, ["split.ts"]),
    ],
  });

  const report = maintenanceExposure(context);
  expect(report.items.map((item) => item.path)).toEqual([
    "hot.ts",
    "unknown.ts",
    "boundary90.ts",
  ]);
  expect(report.items[0]).not.toHaveProperty("moduleId");
  expect(report.items[0]).not.toHaveProperty("moduleName");
  expect(report.items[0]).toMatchObject({
    path: "hot.ts",
    ownerKey: "alice",
    owner: "Alice",
    topOwnerLines: 80,
    share: 0.8,
    totalLines: 100,
    recentTouches90: 2,
    hasUnknown: false,
    unknownLines: 0,
  });
  expect(report.items[0]!.recencyWeight).toBeCloseTo(1 + Math.SQRT1_2, 10);
  expect(report.items[0]!.exposure).toBeCloseTo(80 * (1 + Math.SQRT1_2), 10);
  expect(report.items[1]).toMatchObject({
    path: "unknown.ts",
    ownerKey: "unknown",
    owner: "Unknown",
    topOwnerLines: 30,
    share: 1,
    totalLines: 30,
    recencyWeight: 1,
    recentTouches90: 1,
    exposure: 30,
    hasUnknown: true,
    unknownLines: 30,
  });
  expect(report.items[2]).toMatchObject({
    path: "boundary90.ts",
    topOwnerLines: 16,
    share: 0.8,
    totalLines: 20,
    recentTouches90: 1,
    hasUnknown: false,
  });
  expect(report.items[2]!.recencyWeight).toBeCloseTo(Math.SQRT1_2, 10);
  expect(report.items[2]!.exposure).toBeCloseTo(16 * Math.SQRT1_2, 10);
});

test("preserves opaque collector owner hashes and masked display names", () => {
  const hash = "0123456789abcdef".repeat(4);
  const maskedName = "S*** P***";
  const alice = owner(hash, maskedName);
  const context = createContext({
    paths: ["src/a.ts"],
    owners: [alice],
    modules: createModuleMembership({
      modules: [{ id: "src", name: "Source", files: ["src/a.ts"] }],
    }),
    linesByFile: new Map([["src/a.ts", lines([[hash, 25]])]]),
    touch: [touch("c1", ANCHOR_TIME, alice, ["src/a.ts"])],
  });

  const concentration = ownershipConcentration(context);
  expect(concentration.items[0]).toMatchObject({
    ownerKey: hash,
    owner: maskedName,
    topOwnerLines: 25,
  });

  const exposure = maintenanceExposure(context);
  expect(exposure.items[0]).toMatchObject({
    ownerKey: hash,
    owner: maskedName,
    topOwnerLines: 25,
    exposure: 25,
  });
});

test("ownership grouping uses an alternative module provider partition only", async () => {
  const paths = ["one/a.ts", "two/b.ts", "docs/readme.md", "other.bin"];
  const provider: ModuleProvider = ({ paths: providerPaths }) =>
    createModuleMembership({
      modules: [
        {
          id: "ts",
          name: "TypeScript",
          files: providerPaths.filter((path) => path.endsWith(".ts")),
        },
        {
          id: "md",
          name: "Docs",
          files: providerPaths.filter((path) => path.endsWith(".md")),
        },
      ],
      unassigned: providerPaths.filter((path) => path.endsWith(".bin")),
    });
  const membership = await resolveModuleMembership(provider, {
    anchor: { oid: "anchor-oid", committedAt: ANCHOR_TIME },
    paths,
    cochangeEvents: [],
    config: DEFAULT_INTELLIGENCE_CONFIG,
  });
  const context = createContext({
    paths,
    owners: [owner("alice", "Alice"), owner("bob", "Bob")],
    modules: membership,
    linesByFile: new Map([
      ["one/a.ts", lines([["alice", 100]])],
      [
        "two/b.ts",
        lines([
          ["alice", 60],
          ["bob", 40],
        ]),
      ],
      ["docs/readme.md", lines([["bob", 30]])],
      ["other.bin", lines([["alice", 10]])],
    ]),
  });

  const report = ownershipConcentration(context, "module");
  expect(
    report.items.map((item) => ({
      by: item.by,
      moduleId: item.moduleId === null ? null : String(item.moduleId),
      moduleName: item.moduleName,
      fileCount: item.by === "module" ? item.fileCount : undefined,
      owner: item.owner,
      topOwnerLines: item.topOwnerLines,
      share: item.share,
      totalLines: item.totalLines,
      concentrated: item.concentrated,
    })),
  ).toEqual([
    {
      by: "module",
      moduleId: "ts",
      moduleName: "TypeScript",
      fileCount: 2,
      owner: "Alice",
      topOwnerLines: 160,
      share: 0.8,
      totalLines: 200,
      concentrated: true,
    },
    {
      by: "module",
      moduleId: "md",
      moduleName: "Docs",
      fileCount: 1,
      owner: "Bob",
      topOwnerLines: 30,
      share: 1,
      totalLines: 30,
      concentrated: true,
    },
    {
      by: "module",
      moduleId: null,
      moduleName: UNASSIGNED_MODULE_NAME,
      fileCount: 1,
      owner: "Alice",
      topOwnerLines: 10,
      share: 1,
      totalLines: 10,
      concentrated: false,
    },
  ]);
  expect(
    report.items.some(
      (item) => item.moduleName === "one" || item.moduleName === "two",
    ),
  ).toBe(false);
});
