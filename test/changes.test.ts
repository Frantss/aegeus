import { expect, test } from "vite-plus/test";
import {
  ChangeIndex,
  type ChangeCount,
  type ChangeRow,
} from "../src/collections/changes";

type Count = { path: string; count: number };

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const compareCounts = (left: Count, right: Count): number =>
  right.count - left.count || compareText(left.path, right.path);

function bounded(limit: number | undefined, total: number): number {
  if (limit === undefined) return total;
  if (Number.isNaN(limit) || limit <= 0) return 0;
  if (!Number.isFinite(limit)) return total;
  return Math.min(total, Math.floor(limit));
}

function brute(rows: readonly ChangeRow[]) {
  const filesByCommit = new Map<string, Set<string>>();
  const commitsByPath = new Map<string, Set<string>>();
  for (const { commit, path } of rows) {
    let files = filesByCommit.get(commit);
    if (files === undefined) {
      files = new Set();
      filesByCommit.set(commit, files);
    }
    files.add(path);
    let commits = commitsByPath.get(path);
    if (commits === undefined) {
      commits = new Set();
      commitsByPath.set(path, commits);
    }
    commits.add(commit);
  }
  const filesOf = (commit: string): string[] =>
    [...(filesByCommit.get(commit) ?? [])].sort(compareText);
  const commitsOf = (path: string): string[] =>
    [...(commitsByPath.get(path) ?? [])].sort(compareText);
  const hotspots = (limit?: number): ChangeCount[] => {
    const entries = [...commitsByPath.entries()]
      .map(([path, commits]) => ({ path, count: commits.size }))
      .sort(compareCounts);
    return entries.slice(0, bounded(limit, entries.length));
  };
  const coupling = (path: string, limit?: number): ChangeCount[] => {
    const counts = new Map<string, number>();
    for (const commit of commitsByPath.get(path) ?? []) {
      for (const other of filesByCommit.get(commit) ?? []) {
        if (other === path) continue;
        counts.set(other, (counts.get(other) ?? 0) + 1);
      }
    }
    const entries = [...counts.entries()]
      .map(([other, count]) => ({ path: other, count }))
      .sort(compareCounts);
    return entries.slice(0, bounded(limit, entries.length));
  };
  const edgeCount = [...filesByCommit.values()].reduce(
    (total, files) => total + files.size,
    0,
  );
  return {
    commitCount: filesByCommit.size,
    fileCount: commitsByPath.size,
    edgeCount,
    commits: [...filesByCommit.keys()],
    paths: [...commitsByPath.keys()],
    filesOf,
    commitsOf,
    hotspots,
    coupling,
  };
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function assertParity(rows: readonly ChangeRow[], index: ChangeIndex) {
  const expected = brute(rows);
  expect(index.commitCount).toBe(expected.commitCount);
  expect(index.fileCount).toBe(expected.fileCount);
  expect(index.edgeCount).toBe(expected.edgeCount);

  for (const commit of [...expected.commits, "missing", "", "missing\n"]) {
    expect(index.filesOf(commit)).toEqual(expected.filesOf(commit));
  }
  for (const path of [...expected.paths, "missing", "", "missing\n"]) {
    expect(index.commitsOf(path)).toEqual(expected.commitsOf(path));
  }

  const limits = [
    undefined,
    -5,
    -1,
    0,
    1,
    2,
    3,
    7,
    1000,
    2.9,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ];
  for (const limit of limits) {
    expect(index.hotspots(limit)).toEqual(expected.hotspots(limit));
  }
  for (const path of [...expected.paths, "missing", ""]) {
    for (const limit of limits) {
      expect(index.coupling(path, limit)).toEqual(
        expected.coupling(path, limit),
      );
    }
  }
}

test("supports empty input", () => {
  const index = ChangeIndex.from([]);
  expect(index.commitCount).toBe(0);
  expect(index.fileCount).toBe(0);
  expect(index.edgeCount).toBe(0);
  expect(index.filesOf("any")).toEqual([]);
  expect(index.commitsOf("any")).toEqual([]);
  expect(index.hotspots()).toEqual([]);
  expect(index.hotspots(5)).toEqual([]);
  expect(index.coupling("any")).toEqual([]);
  expect(index.coupling("any", 5)).toEqual([]);
  expect(index.hotspots(-1)).toEqual([]);
  expect(index.coupling("any", -1)).toEqual([]);
});

test("deduplicates unsorted rows and keeps exact strings", () => {
  const rows: ChangeRow[] = [
    { commit: "same", path: "" },
    { commit: "Case", path: "Path" },
    { commit: "", path: "same" },
    { commit: "case", path: "path" },
    { commit: "same", path: "" },
    { commit: " padded ", path: " padded path " },
    { commit: "", path: "" },
    { commit: "Case", path: "Path" },
    { commit: "", path: "same" },
  ];
  const index = ChangeIndex.from(
    (function* () {
      yield* rows;
    })(),
  );
  expect(index.commitCount).toBe(5);
  expect(index.fileCount).toBe(5);
  expect(index.edgeCount).toBe(6);
  expect(index.filesOf("")).toEqual(["", "same"]);
  expect(index.filesOf("same")).toEqual([""]);
  expect(index.filesOf("Case")).toEqual(["Path"]);
  expect(index.filesOf("case")).toEqual(["path"]);
  expect(index.filesOf(" padded ")).toEqual([" padded path "]);
  expect(index.commitsOf("")).toEqual(["", "same"]);
  expect(index.commitsOf("same")).toEqual([""]);
  expect(index.commitsOf("Path")).toEqual(["Case"]);
  expect(index.commitsOf("path")).toEqual(["case"]);
  expect(index.commitsOf(" padded path ")).toEqual([" padded "]);
  expect(index.hotspots()).toEqual([
    { path: "", count: 2 },
    { path: " padded path ", count: 1 },
    { path: "Path", count: 1 },
    { path: "path", count: 1 },
    { path: "same", count: 1 },
  ]);
  expect(index.coupling("")).toEqual([{ path: "same", count: 1 }]);
  expect(index.coupling("same")).toEqual([{ path: "", count: 1 }]);
  expect(index.coupling("Path")).toEqual([]);
  assertParity(rows, index);
});

test("ranks hotspots and coupling deterministically by count then path", () => {
  const rows: ChangeRow[] = [
    { commit: "c1", path: "beta.ts" },
    { commit: "c1", path: "alpha.ts" },
    { commit: "c1", path: "gamma.ts" },
    { commit: "c2", path: "beta.ts" },
    { commit: "c2", path: "alpha.ts" },
    { commit: "c3", path: "beta.ts" },
    { commit: "c3", path: "delta.ts" },
    { commit: "c4", path: "epsilon.ts" },
  ];
  const index = ChangeIndex.from(rows);
  expect(index.hotspots()).toEqual([
    { path: "beta.ts", count: 3 },
    { path: "alpha.ts", count: 2 },
    { path: "delta.ts", count: 1 },
    { path: "epsilon.ts", count: 1 },
    { path: "gamma.ts", count: 1 },
  ]);
  expect(index.hotspots(2)).toEqual([
    { path: "beta.ts", count: 3 },
    { path: "alpha.ts", count: 2 },
  ]);
  expect(index.coupling("beta.ts")).toEqual([
    { path: "alpha.ts", count: 2 },
    { path: "delta.ts", count: 1 },
    { path: "gamma.ts", count: 1 },
  ]);
  expect(index.coupling("beta.ts", 2)).toEqual([
    { path: "alpha.ts", count: 2 },
    { path: "delta.ts", count: 1 },
  ]);
  expect(index.coupling("beta.ts", 0)).toEqual([]);
  expect(index.coupling("beta.ts", -2)).toEqual([]);
  expect(index.coupling("alpha.ts")).toEqual([
    { path: "beta.ts", count: 2 },
    { path: "gamma.ts", count: 1 },
  ]);
  expect(index.coupling("epsilon.ts")).toEqual([]);
  expect(index.coupling("unknown")).toEqual([]);
  expect(index.coupling("unknown", 5)).toEqual([]);
  assertParity(rows, index);
});

test("handles counts and coupling without self cochange", () => {
  const rows: ChangeRow[] = [
    { commit: "c1", path: "a" },
    { commit: "c1", path: "a" },
    { commit: "c1", path: "b" },
    { commit: "c2", path: "a" },
    { commit: "c2", path: "b" },
    { commit: "c3", path: "a" },
    { commit: "c3", path: "c" },
    { commit: "c4", path: "b" },
    { commit: "c4", path: "c" },
  ];
  const index = ChangeIndex.from(rows);
  expect(index.edgeCount).toBe(8);
  expect(index.coupling("a")).toEqual([
    { path: "b", count: 2 },
    { path: "c", count: 1 },
  ]);
  expect(index.coupling("b")).toEqual([
    { path: "a", count: 2 },
    { path: "c", count: 1 },
  ]);
  expect(index.coupling("c")).toEqual([
    { path: "a", count: 1 },
    { path: "b", count: 1 },
  ]);
  assertParity(rows, index);
});

test("does not expose mutable graph state through query results", () => {
  const rows: ChangeRow[] = [
    { commit: "c1", path: "a" },
    { commit: "c1", path: "b" },
    { commit: "c2", path: "b" },
  ];
  const index = ChangeIndex.from(rows);
  expect(Object.isFrozen(index)).toBe(true);

  const files = index.filesOf("c1");
  files.push("mutated");
  files[0] = "changed";
  expect(index.filesOf("c1")).toEqual(["a", "b"]);

  const commits = index.commitsOf("b");
  commits.length = 0;
  expect(index.commitsOf("b")).toEqual(["c1", "c2"]);

  const hotspots = index.hotspots();
  hotspots[0].path = "mutated";
  hotspots.length = 0;
  expect(index.hotspots()).toEqual([
    { path: "b", count: 2 },
    { path: "a", count: 1 },
  ]);

  const coupling = index.coupling("b");
  coupling[0].count = 999;
  coupling.pop();
  expect(index.coupling("b")).toEqual([{ path: "a", count: 1 }]);
});

test("handles a commit touching many paths without quadratic adjacency", () => {
  const pathCount = 3000;
  const rows: ChangeRow[] = [];
  for (let index = 0; index < pathCount; index++) {
    rows.push({
      commit: "wide",
      path: `path/${String(index).padStart(5, "0")}`,
    });
  }
  rows.push({ commit: "other", path: "path/00000" });
  rows.push({ commit: "other", path: "path/00001" });
  const index = ChangeIndex.from(rows);
  expect(index.commitCount).toBe(2);
  expect(index.fileCount).toBe(pathCount);
  expect(index.edgeCount).toBe(pathCount + 2);
  const files = index.filesOf("wide");
  expect(files).toHaveLength(pathCount);
  expect(files[0]).toBe("path/00000");
  expect(files[pathCount - 1]).toBe(
    `path/${String(pathCount - 1).padStart(5, "0")}`,
  );

  const coupled = index.coupling("path/00000");
  expect(coupled).toHaveLength(pathCount - 1);
  expect(coupled[0]).toEqual({ path: "path/00001", count: 2 });
  expect(coupled[1]).toEqual({ path: "path/00002", count: 1 });
  expect(coupled[coupled.length - 1]).toEqual({
    path: `path/${String(pathCount - 1).padStart(5, "0")}`,
    count: 1,
  });
  expect(index.coupling("path/00000", 3)).toEqual([
    { path: "path/00001", count: 2 },
    { path: "path/00002", count: 1 },
    { path: "path/00003", count: 1 },
  ]);
  expect(index.hotspots(2)).toEqual([
    { path: "path/00000", count: 2 },
    { path: "path/00001", count: 2 },
  ]);

  const expected = brute(rows);
  expect(index.hotspots()).toEqual(expected.hotspots());
  expect(index.coupling("path/00000")).toEqual(expected.coupling("path/00000"));
});

test("matches brute force on deterministic sparse random fixtures", () => {
  const commitPool = [
    "",
    "c0",
    "c1",
    "C1",
    " c2",
    "c2 ",
    "feat/β",
    "z",
    "重复",
  ];
  const pathPool = [
    "",
    "a.ts",
    "A.ts",
    "src/b.ts",
    "src/b.ts ",
    "测试.md",
    "deep/dir/c.ts",
    "z",
  ];
  for (let seed = 1; seed <= 30; seed++) {
    const random = createRandom(seed);
    const rows: ChangeRow[] = [];
    const rowCount = Math.floor(random() * 45);
    for (let row = 0; row < rowCount; row++) {
      const commit = commitPool[Math.floor(random() * commitPool.length)];
      const path = pathPool[Math.floor(random() * pathPool.length)];
      rows.push({ commit, path });
      if (random() < 0.25) rows.push({ commit, path });
    }
    const shuffledRows = shuffled(rows, random);
    const index = ChangeIndex.from(shuffledRows);
    assertParity(rows, index);

    const reversedRows = [...shuffledRows].reverse();
    const reversed = ChangeIndex.from(reversedRows);
    expect(reversed.hotspots()).toEqual(index.hotspots());
    expect(reversed.filesOf("")).toEqual(index.filesOf(""));
    for (const path of pathPool) {
      expect(reversed.commitsOf(path)).toEqual(index.commitsOf(path));
      expect(reversed.coupling(path)).toEqual(index.coupling(path));
    }
  }
});

test("handles fractional, non-finite, and out-of-range limits safely", () => {
  const index = ChangeIndex.from([
    { commit: "c1", path: "a" },
    { commit: "c1", path: "b" },
    { commit: "c1", path: "c" },
    { commit: "c1", path: "d" },
  ]);
  expect(index.hotspots(2.9)).toEqual([
    { path: "a", count: 1 },
    { path: "b", count: 1 },
  ]);
  expect(index.hotspots(Number.POSITIVE_INFINITY)).toHaveLength(4);
  expect(index.hotspots(Number.NaN)).toEqual([]);
  expect(index.hotspots(Number.NEGATIVE_INFINITY)).toEqual([]);
  expect(index.coupling("a", 1.8)).toEqual([{ path: "b", count: 1 }]);
  expect(index.coupling("a", Number.POSITIVE_INFINITY)).toHaveLength(3);
  expect(index.coupling("a", Number.NaN)).toEqual([]);
  expect(index.coupling("a", Number.NEGATIVE_INFINITY)).toEqual([]);
});
