import { expect, test } from "bun:test";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  validateModuleMembership,
  type ChangeEvent,
  type ModuleMembership,
  type ModuleProviderInput,
} from "../src/insights/contracts";
import { hierarchicalModules } from "../src/insights/hierarchical-modules";

const author = { key: "author", displayName: "Author" };

function event(
  commit: string,
  paths: readonly string[],
  overrides: Partial<ChangeEvent> = {},
): ChangeEvent {
  return {
    commit,
    committedAt: 1_000,
    author,
    isMerge: false,
    paths,
    ...overrides,
  };
}

function input(
  paths: readonly string[],
  cochangeEvents: readonly ChangeEvent[],
  config = DEFAULT_INTELLIGENCE_CONFIG,
): ModuleProviderInput {
  return {
    anchor: { oid: "anchor", committedAt: 2_000 },
    paths,
    cochangeEvents,
    config,
  };
}

function run(
  paths: readonly string[],
  cochangeEvents: readonly ChangeEvent[],
  config = DEFAULT_INTELLIGENCE_CONFIG,
): ModuleMembership {
  const membership = hierarchicalModules(input(paths, cochangeEvents, config));
  if (membership instanceof Promise) {
    throw new Error("hierarchicalModules must be synchronous");
  }
  return membership;
}

function moduleFor(membership: ModuleMembership, path: string) {
  return membership.modules.find((module) => module.files.includes(path));
}

function expectUniqueReadableNames(membership: ModuleMembership) {
  const names = membership.modules.map((module) => module.name);
  const ids = membership.modules.map((module) => module.id);
  expect(new Set(names).size).toBe(names.length);
  expect(new Set(ids).size).toBe(ids.length);
  for (const module of membership.modules) {
    expect(module.name.length).toBeGreaterThan(0);
    expect(module.name).not.toContain("::");
    expect(module.name).not.toContain(module.id);
  }
}

function sharedFixture() {
  const paths = [
    "core/shared.ts",
    "core/local.ts",
    "alpha/a.ts",
    "beta/b.ts",
    "gamma/c.ts",
    "delta/d.ts",
    "epsilon/e.ts",
  ];
  const cochangeEvents = [
    event("c0", ["core/shared.ts", "alpha/a.ts"]),
    event("c1", ["core/shared.ts", "beta/b.ts"]),
    event("c2", ["core/shared.ts", "gamma/c.ts"]),
    event("c3", ["core/shared.ts", "delta/d.ts"]),
    event("c4", ["core/shared.ts", "epsilon/e.ts"]),
  ];
  return { paths, cochangeEvents };
}

function splitFixture() {
  const clusterA = Array.from(
    { length: 30 },
    (_, index) =>
      `packages/app/area/feature-a/f${String(index).padStart(2, "0")}.ts`,
  );
  const clusterB = Array.from(
    { length: 30 },
    (_, index) =>
      `packages/app/area/feature-b/f${String(index).padStart(2, "0")}.ts`,
  );
  const inactive = Array.from(
    { length: 44 },
    (_, index) =>
      `packages/app/area/feature-c/f${String(index).padStart(2, "0")}.ts`,
  );
  const paths = [...clusterA, ...clusterB, ...inactive];
  const cochangeEvents = [
    event("a0", clusterA),
    event("a1", clusterA),
    event("b0", clusterB),
    event("b1", clusterB),
  ];
  return { paths, cochangeEvents, clusterA, clusterB, inactive };
}

test("separates shared infrastructure candidates from structural areas", () => {
  const { paths, cochangeEvents } = sharedFixture();
  const membership = run(paths, cochangeEvents);
  validateModuleMembership(membership, paths);
  const sharedModule = moduleFor(membership, "core/shared.ts");
  expect(sharedModule).toBeDefined();
  expect(sharedModule!.name).toBe("Shared infrastructure: core");
  expect(sharedModule!.files).toEqual(["core/shared.ts"]);
  expect(moduleFor(membership, "core/local.ts")!.name).toBe("core");
  expect(membership.unassigned).toEqual([]);
  expectUniqueReadableNames(membership);
});

test("subdivides a large area along supported history and names subareas", () => {
  const { paths, cochangeEvents, clusterA, clusterB, inactive } =
    splitFixture();
  const membership = run(paths, cochangeEvents);
  validateModuleMembership(membership, paths);
  const moduleA = moduleFor(membership, clusterA[0]!);
  const moduleB = moduleFor(membership, clusterB[0]!);
  const fallback = moduleFor(membership, inactive[0]!);
  expect(moduleA).toBeDefined();
  expect(moduleB).toBeDefined();
  expect(fallback).toBeDefined();
  expect(moduleA!.name).toContain("packages/app/area");
  expect(moduleA!.name).toContain("feature-a");
  expect(moduleB!.name).toContain("feature-b");
  expect(moduleA!.files.length).toBe(30);
  expect(moduleB!.files.length).toBe(30);
  expect(fallback!.name).toBe("packages/app/area (weak-evidence fallback)");
  expect(fallback!.files.length).toBe(44);
  expect(membership.modules.length).toBe(3);
  expectUniqueReadableNames(membership);
});

test("keeps weak and unsupported large areas as explicit structural fallback", () => {
  const largeArea = Array.from(
    { length: 101 },
    (_, index) => `pkg/big/f${String(index).padStart(3, "0")}.ts`,
  );
  const paths = ["README.md", "src/alpha/a.ts", "src/alpha/b.ts", ...largeArea];
  const membership = run(paths, []);
  validateModuleMembership(membership, paths);
  expect(moduleFor(membership, "README.md")!.name).toBe("Root files");
  expect(moduleFor(membership, "src/alpha/a.ts")!.name).toBe("src/alpha");
  expect(moduleFor(membership, "src/alpha/b.ts")!.name).toBe("src/alpha");
  const fallback = moduleFor(membership, largeArea[0]!);
  expect(fallback!.name).toBe("pkg/big (structural fallback)");
  expect(fallback!.files.length).toBe(101);
  expectUniqueReadableNames(membership);
});

test("is invariant to path and event order", () => {
  const { paths, cochangeEvents } = splitFixture();
  const forward = run(paths, cochangeEvents);
  const reversedPaths = [...paths].reverse();
  const reversedEvents = [...cochangeEvents].reverse();
  const reversed = run(reversedPaths, reversedEvents);
  expect(reversed).toEqual(forward);
  expectUniqueReadableNames(reversed);
});

test("keeps sparse and bounded-out events structural", () => {
  const paths = [
    "services/core/a.ts",
    "services/core/b.ts",
    "services/other/c.ts",
    "services/other/d.ts",
    "services/third/e.ts",
  ];
  const cochangeEvents = [
    event("one", [
      "services/core/a.ts",
      "services/core/a.ts",
      "services/other/c.ts",
    ]),
    event("merge", ["services/core/a.ts", "services/other/c.ts"], {
      isMerge: true,
    }),
    event("oversized", [
      "services/core/a.ts",
      "services/other/c.ts",
      "services/third/e.ts",
    ]),
    event("outside", ["services/core/a.ts", "outside/not-tracked.ts"]),
  ];
  const membership = run(paths, cochangeEvents, {
    ...DEFAULT_INTELLIGENCE_CONFIG,
    maxCommitFiles: 2,
  });
  validateModuleMembership(membership, paths);
  expect(moduleFor(membership, "services/core/a.ts")!.name).toBe(
    "services/core",
  );
  expect(moduleFor(membership, "services/core/b.ts")!.name).toBe(
    "services/core",
  );
  expect(moduleFor(membership, "services/other/c.ts")!.name).toBe(
    "services/other",
  );
  expect(moduleFor(membership, "services/third/e.ts")!.name).toBe(
    "services/third",
  );
  expect(
    membership.modules.some((module) => module.name.startsWith("Shared")),
  ).toBe(false);
  expectUniqueReadableNames(membership);
});

test("returns an empty membership for empty paths", () => {
  const membership = run([], [event("ignored", ["alpha/a.ts", "beta/b.ts"])]);
  expect(membership.modules).toEqual([]);
  expect(membership.unassigned).toEqual([]);
  validateModuleMembership(membership, []);
});

test("excludes shared paths from large-area history edges", () => {
  const sharedPath = "pkg/big/shared.ts";
  const clusterA = Array.from(
    { length: 13 },
    (_, index) => `pkg/big/feature-a-${String(index).padStart(2, "0")}.ts`,
  );
  const clusterB = Array.from(
    { length: 12 },
    (_, index) => `pkg/big/feature-b-${String(index).padStart(2, "0")}.ts`,
  );
  const inactive = Array.from(
    { length: 76 },
    (_, index) => `pkg/big/inactive-${String(index).padStart(2, "0")}.ts`,
  );
  const external = Array.from(
    { length: 5 },
    (_, index) => `ext/${String.fromCharCode(97 + index)}/file.ts`,
  );
  const paths = [
    sharedPath,
    ...clusterA,
    ...clusterB,
    ...inactive,
    ...external,
  ];
  const cochangeEvents = [
    ...external.map((externalPath, index) =>
      event(`external-${index}`, [sharedPath, externalPath]),
    ),
    event("shared-a-0", [sharedPath, clusterA[0]!]),
    event("shared-a-1", [sharedPath, clusterA[0]!]),
    event("a-0", clusterA),
    event("a-1", clusterA),
    event("b-0", clusterB),
    event("b-1", clusterB),
  ];
  const membership = run(paths, cochangeEvents);
  validateModuleMembership(membership, paths);
  expect(moduleFor(membership, sharedPath)!.name).toBe(
    "Shared infrastructure: pkg/big",
  );
  const fallback = moduleFor(membership, clusterA[0]!);
  expect(fallback!.name).toBe("pkg/big (structural fallback)");
  expect(fallback!.files.length).toBe(101);
  expect(moduleFor(membership, clusterB[0]!)).toBe(fallback);
  expectUniqueReadableNames(membership);
});

test("preserves partition, naming, sorting, and determinism on a realistic fixture", () => {
  const shared = sharedFixture();
  const split = splitFixture();
  const paths = [...shared.paths, ...split.paths, "README.md"];
  const cochangeEvents = [...shared.cochangeEvents, ...split.cochangeEvents];
  const membership = run(paths, cochangeEvents);
  validateModuleMembership(membership, paths);
  expect(membership.unassigned).toEqual([]);
  const seen = new Set<string>();
  for (const module of membership.modules) {
    expect(module.files.length).toBeGreaterThan(0);
    expect(module.files).toEqual(
      [...module.files].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    );
    for (const path of module.files) {
      expect(seen.has(path)).toBe(false);
      seen.add(path);
    }
  }
  expect(seen.size).toBe(paths.length);
  expect(moduleFor(membership, "core/shared.ts")!.name).toBe(
    "Shared infrastructure: core",
  );
  expect(
    moduleFor(membership, "packages/app/area/feature-a/f00.ts")!.name,
  ).toContain("feature-a");
  expect(moduleFor(membership, "README.md")!.name).toBe("Root files");
  expectUniqueReadableNames(membership);
  expect(run([...paths].reverse(), [...cochangeEvents].reverse())).toEqual(
    membership,
  );
});
