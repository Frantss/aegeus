import { expect, test } from "bun:test";
import {
  DAY_MS,
  DEFAULT_INTELLIGENCE_CONFIG,
  createModuleMembership,
  resolveModuleMembership,
  type ChangeEvent,
  type SharedAnalysisInputs,
} from "../src/insights/contracts";
import { buildDashboardSignals } from "../src/insights/dashboard-signals";

const anchor = 1000 * DAY_MS;
const windowMs = DEFAULT_INTELLIGENCE_CONFIG.driftWindowMs;
const paths = [
  "app/a.ts",
  "app/b.ts",
  "app/generated/c.ts",
  "other/d.ts",
  "missing.ts",
];
const membership = createModuleMembership({
  modules: [
    { id: "app", name: "Application", files: paths.slice(0, 3) },
    { id: "other", name: "Other", files: ["other/d.ts"] },
  ],
  unassigned: ["missing.ts"],
});
const author = {
  key: "person@example.com",
  displayName: "Person <person@example.com>",
};
function event(
  commit: string,
  age: number,
  changed: string[],
  isMerge = false,
): ChangeEvent {
  return { commit, committedAt: anchor - age, author, isMerge, paths: changed };
}
function inputs(
  touch: ChangeEvent[],
  cochange: ChangeEvent[] = touch,
): SharedAnalysisInputs {
  return {
    anchor: { oid: "anchor", committedAt: anchor },
    paths,
    events: {
      touch,
      cochange,
      coverage: {
        totalCommits: touch.length,
        mergeCommits: 0,
        emptyCommits: 0,
        oversizedCommits: 0,
        touchEventCount: touch.length,
        cochangeEventCount: cochange.length,
        maxCommitFiles: 50,
      },
    },
    ownership: {
      owners: new Map([[author.key, author]]),
      linesByFile: new Map([
        [
          "app/a.ts",
          new Map([
            [author.key, 8],
            ["unknown", 2],
          ]),
        ],
        ["app/b.ts", new Map([[author.key, 10]])],
        ["app/generated/c.ts", new Map([[author.key, 5]])],
        ["other/d.ts", new Map([[author.key, 4]])],
      ]),
      coverage: {
        blameRowsReused: 4,
        blameRowsFallback: 0,
        missingFiles: ["missing.ts"],
        unknownLines: 2,
        ignoreWhitespace: false,
      },
    },
  };
}

test("ownership retains contributor counts, latest touch, and partial coverage without exposing emails", () => {
  const data = buildDashboardSignals(
    inputs([event("one", DAY_MS, ["app/a.ts"])]),
    membership,
    DEFAULT_INTELLIGENCE_CONFIG,
  );
  const app = data.ownership.find((row) => row.module.id === "app")!;
  expect(app.totalLines).toBe(25);
  expect(app.contributors).toEqual([
    {
      name: "Person <[redacted]>",
      lines: 23,
      share: 23 / 25,
      latestModuleTouch: anchor - DAY_MS,
      unknown: false,
    },
    {
      name: "Unknown",
      lines: 2,
      share: 2 / 25,
      latestModuleTouch: null,
      unknown: true,
    },
  ]);
  expect(data.ownership.find((row) => row.module.id === null)).toMatchObject({
    totalLines: 0,
    missingFiles: ["missing.ts"],
    contributors: [],
  });
  expect(data.coverage.ownership).toMatchObject({
    missingFiles: ["missing.ts"],
    unknownLines: 2,
  });
  expect(JSON.stringify(data)).not.toContain("person@example.com");
  expect(JSON.parse(JSON.stringify(data))).toEqual(data);
});

test("activity uses consecutive boundary-correct windows and deduplicates group touches", () => {
  const events = [
    event("recent", windowMs, ["app/a.ts", "app/b.ts", "app/generated/c.ts"]),
    event("prior", windowMs + 1, ["app/generated/c.ts"]),
    event("outside", windowMs * 2, ["app/a.ts"]),
    event("merge", 0, ["app/b.ts"], true),
    event("removed", 0, ["deleted/old.ts"]),
  ];
  const data = buildDashboardSignals(
    inputs(events),
    membership,
    DEFAULT_INTELLIGENCE_CONFIG,
  );
  expect(
    data.activity.files.find((row) => row.id === "app/a.ts"),
  ).toMatchObject({
    all: { recent: 1, prior: 0 },
    withoutGenerated: { recent: 1, prior: 0 },
  });
  expect(
    data.activity.files.find((row) => row.id === "app/generated/c.ts"),
  ).toMatchObject({
    all: { recent: 1, prior: 1 },
    withoutGenerated: { recent: 0, prior: 0 },
  });
  expect(data.activity.modules.find((row) => row.id === "app")).toMatchObject({
    all: { recent: 2, prior: 1 },
    withoutGenerated: { recent: 2, prior: 0 },
  });
  expect(
    data.activity.directories.find((row) => row.id === "app"),
  ).toMatchObject({ all: { recent: 2, prior: 0 } });
  expect(
    data.activity.directories.find((row) => row.id === "app/generated"),
  ).toMatchObject({
    all: { recent: 1, prior: 1 },
    withoutGenerated: { recent: 0, prior: 0 },
  });
  expect(data.activity.files.some((row) => row.id === "deleted/old.ts")).toBe(
    false,
  );
});

test("related pairs require five joints and include singleton touches in both denominators", () => {
  const pairs = Array.from({ length: 5 }, (_, i) =>
    event(`pair${i}`, i, ["app/a.ts", "other/d.ts"]),
  );
  const events = [
    ...pairs,
    event("single-a", 8, ["app/a.ts"]),
    event("single-d", 9, ["other/d.ts"]),
    event("single-d2", 10, ["other/d.ts"]),
    event("too-few", 11, ["app/b.ts", "other/d.ts"]),
    ...Array.from({ length: 4 }, (_, i) =>
      event(`single-b${i}`, 12, ["app/b.ts"]),
    ),
    event("removed-peer", 12, ["app/a.ts", "deleted/old.ts"]),
    event("merge", 12, ["app/a.ts", "other/d.ts"], true),
    event("oversized", 13, [
      "app/a.ts",
      "other/d.ts",
      ...Array.from({ length: 50 }, (_, i) => `deleted/${i}.ts`),
    ]),
  ];
  const data = buildDashboardSignals(
    inputs(events),
    membership,
    DEFAULT_INTELLIGENCE_CONFIG,
  );
  expect(data.related.files.edges).toEqual([
    { first: "app/a.ts", second: "other/d.ts", joint: 5 },
  ]);
  expect(
    data.related.files.nodes.find((row) => row.id === "app/a.ts")?.touches,
  ).toBe(7);
  expect(
    data.related.files.nodes.find((row) => row.id === "other/d.ts")?.touches,
  ).toBe(8);
  expect(data.related.modules.edges).toEqual([
    { first: "app", second: "other", joint: 6 },
  ]);
  expect(
    data.related.modules.nodes.find((row) => row.id === "app")?.touches,
  ).toBe(12);
  expect(
    data.related.modules.nodes.find((row) => row.id === "other")?.touches,
  ).toBe(8);
  expect(
    data.related.files.nodes.some((row) => row.id === "deleted/old.ts"),
  ).toBe(false);
});

test("empty data and invalid providers have explicit outcomes", async () => {
  const empty = {
    ...inputs([]),
    paths: [],
    ownership: {
      ...inputs([]).ownership,
      linesByFile: new Map(),
      coverage: {
        ...inputs([]).ownership.coverage,
        missingFiles: [],
        unknownLines: 0,
      },
    },
  };
  const noModules = createModuleMembership({ modules: [] });
  expect(
    buildDashboardSignals(empty, noModules, DEFAULT_INTELLIGENCE_CONFIG),
  ).toMatchObject({
    ownership: [],
    activity: { files: [], modules: [], directories: [] },
    related: {
      files: { nodes: [], edges: [] },
      modules: { nodes: [], edges: [] },
    },
  });
  await expect(
    resolveModuleMembership(() => noModules, {
      anchor: empty.anchor,
      paths: ["missing.ts"],
      cochangeEvents: [],
      config: DEFAULT_INTELLIGENCE_CONFIG,
    }),
  ).rejects.toThrow("missing path");
  const controller = new AbortController();
  controller.abort();
  expect(() =>
    buildDashboardSignals(
      empty,
      noModules,
      DEFAULT_INTELLIGENCE_CONFIG,
      controller.signal,
    ),
  ).toThrow();
});
