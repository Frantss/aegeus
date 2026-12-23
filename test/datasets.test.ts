import { expect, test } from "vite-plus/test";
import type { Commit } from "../src/git";
import {
  buildDatasets,
  type HistorySnapshot,
  type SnapshotChange,
} from "../src/analysis/datasets";

function commit(
  oid: string,
  date: string,
  name: string,
  email: string,
  parents: string[] = [],
): Commit {
  const at = new Date(date);
  return {
    oid,
    parents,
    author: { name, email },
    authoredAt: at,
    committedAt: at,
  };
}

function change(
  path: string,
  lines: [string, number][] | null,
): SnapshotChange {
  return { path, lines: lines === null ? null : new Map(lines) };
}

function snapshot(commit: Commit, changes: SnapshotChange[]): HistorySnapshot {
  return { commit, changes };
}

async function* stream<T>(items: T[]): AsyncIterable<T> {
  yield* items;
}

test("empty history produces empty datasets", async () => {
  const result = await buildDatasets({
    commits: new Map(),
    snapshots: stream([]),
  });

  const empty = { y: [], ts: [], labels: [] };
  expect(result).toEqual({
    authors: empty,
    cohorts: empty,
    domains: empty,
    dirs: empty,
    exts: empty,
    survival: {},
  });
});

test("aggregates cohorts, authors, domains, dirs, exts and survival", async () => {
  const c1 = commit("c1", "2020-02-03T04:05:06Z", "Ann", "ann@example.com");
  const c2 = commit("c2", "2021-03-04T05:06:07Z", "Bob", "bob@corp.org", [
    c1.oid,
  ]);
  const c3 = commit("c3", "2022-04-05T06:07:08Z", "Ann", "ann@corp.example", [
    c2.oid,
  ]);
  const unused = commit("c4", "2019-12-31T23:59:59Z", "Zed", "zed@unused.io");

  const result = await buildDatasets({
    commits: new Map([
      [c1.oid, c1],
      [c2.oid, c2],
      [c3.oid, c3],
      [unused.oid, unused],
    ]),
    snapshots: stream([
      snapshot(c1, [
        change("README", [["c1", 3]]),
        change("src/a.ts", [["c1", 2]]),
        change(".hidden", [["c1", 1]]),
        change("archive.tar.gz", [["c1", 2]]),
      ]),
      snapshot(c2, [
        change("src/a.ts", [
          ["c1", 1],
          ["c2", 1],
        ]),
        change("src/b.js", [["c2", 4]]),
        change("README", null),
      ]),
      snapshot(c3, [
        change("src/b.js", [
          ["c2", 2],
          ["c3", 2],
        ]),
        change("docs/guide.md", [["c3", 5]]),
      ]),
    ]),
  });

  const ts = [
    "2020-02-03T04:05:06",
    "2021-03-04T05:06:07",
    "2022-04-05T06:07:08",
  ];
  expect(result.cohorts).toEqual({
    y: [
      [0, 0, 0],
      [8, 4, 4],
      [0, 5, 3],
      [0, 0, 7],
    ],
    ts,
    labels: [
      "Code added in 2019",
      "Code added in 2020",
      "Code added in 2021",
      "Code added in 2022",
    ],
  });
  expect(result.authors).toEqual({
    y: [
      [8, 4, 11],
      [0, 5, 3],
      [0, 0, 0],
    ],
    ts,
    labels: ["Ann", "Bob", "Zed"],
  });
  expect(result.domains).toEqual({
    y: [
      [0, 0, 7],
      [0, 5, 3],
      [8, 4, 4],
      [0, 0, 0],
    ],
    ts,
    labels: ["corp.example", "corp.org", "example.com", "unused.io"],
  });
  expect(result.dirs).toEqual({
    y: [
      [6, 3, 3],
      [0, 0, 5],
      [2, 6, 6],
    ],
    ts,
    labels: ["/", "docs/", "src/"],
  });
  expect(result.exts).toEqual({
    y: [
      [4, 1, 1],
      [2, 2, 2],
      [0, 4, 4],
      [0, 0, 5],
      [2, 2, 2],
    ],
    ts,
    labels: ["", ".gz", ".js", ".md", ".ts"],
  });
  expect(result.survival).toEqual({
    c1: [
      [Date.parse(c1.committedAt.toISOString()) / 1000, 8],
      [Date.parse(c2.committedAt.toISOString()) / 1000, 4],
      [Date.parse(c3.committedAt.toISOString()) / 1000, 4],
    ],
    c2: [
      [Date.parse(c2.committedAt.toISOString()) / 1000, 5],
      [Date.parse(c3.committedAt.toISOString()) / 1000, 3],
    ],
    c3: [[Date.parse(c3.committedAt.toISOString()) / 1000, 7]],
  });
});

test("keeps zero series and survival histories after termination", async () => {
  const date = "2020-05-01T00:00:00Z";
  const a = commit("a", date, "Ann", "ann@example.com");
  const b = commit("b", date, "Bob", "bob@example.com");
  const unused = commit("c", "2021-01-01T00:00:00Z", "Zed", "zed@unused.io");

  const result = await buildDatasets({
    commits: new Map([
      [a.oid, a],
      [b.oid, b],
      [unused.oid, unused],
    ]),
    snapshots: stream([
      snapshot(a, [change("file.txt", [["a", 2]])]),
      snapshot(b, [change("file.txt", [["b", 1]])]),
      snapshot(b, [change("file.txt", null)]),
      snapshot(b, []),
    ]),
  });

  const ts = [
    date.slice(0, 19),
    date.slice(0, 19),
    date.slice(0, 19),
    date.slice(0, 19),
  ];
  expect(result.cohorts).toEqual({
    y: [
      [2, 1, 0, 0],
      [0, 0, 0, 0],
    ],
    ts,
    labels: ["Code added in 2020", "Code added in 2021"],
  });
  expect(result.authors).toEqual({
    y: [
      [2, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 0, 0],
    ],
    ts,
    labels: ["Ann", "Bob", "Zed"],
  });
  expect(result.domains).toEqual({
    y: [
      [2, 1, 0, 0],
      [0, 0, 0, 0],
    ],
    ts,
    labels: ["example.com", "unused.io"],
  });
  expect(result.dirs).toEqual({
    y: [[2, 1, 0, 0]],
    ts,
    labels: ["/"],
  });
  expect(result.exts).toEqual({
    y: [[2, 1, 0, 0]],
    ts,
    labels: [".txt"],
  });
  expect(result.survival).toEqual({
    a: [
      [Date.parse(date) / 1000, 2],
      [Date.parse(date) / 1000, 0],
      [Date.parse(date) / 1000, 0],
      [Date.parse(date) / 1000, 0],
    ],
    b: [
      [Date.parse(date) / 1000, 1],
      [Date.parse(date) / 1000, 0],
      [Date.parse(date) / 1000, 0],
    ],
  });
});

test("counts path categories for origins missing from the commit map", async () => {
  const a = commit("a", "2020-01-01T00:00:00Z", "Ann", "ann@example.com");

  const result = await buildDatasets({
    commits: new Map([[a.oid, a]]),
    snapshots: stream([
      snapshot(a, [
        change("src/a.ts", [
          ["a", 2],
          ["ghost", 3],
        ]),
      ]),
    ]),
  });

  expect(result.cohorts).toEqual({
    y: [[2]],
    ts: ["2020-01-01T00:00:00"],
    labels: ["Code added in 2020"],
  });
  expect(result.authors).toEqual({
    y: [[2]],
    ts: ["2020-01-01T00:00:00"],
    labels: ["Ann"],
  });
  expect(result.domains).toEqual({
    y: [[2]],
    ts: ["2020-01-01T00:00:00"],
    labels: ["example.com"],
  });
  expect(result.dirs).toEqual({
    y: [[5]],
    ts: ["2020-01-01T00:00:00"],
    labels: ["src/"],
  });
  expect(result.exts).toEqual({
    y: [[5]],
    ts: ["2020-01-01T00:00:00"],
    labels: [".ts"],
  });
  expect(result.survival).toEqual({
    a: [[Date.parse(a.committedAt.toISOString()) / 1000, 2]],
  });
});

test("labels commits that have no snapshots", async () => {
  const a = commit("a", "2020-01-01T00:00:00Z", "Ann", "ann@example.com");
  const b = commit("b", "2021-01-01T00:00:00Z", "Bob", "bob@example.com");

  const result = await buildDatasets({
    commits: new Map([
      [a.oid, a],
      [b.oid, b],
    ]),
    snapshots: stream([]),
  });

  expect(result.cohorts).toEqual({
    y: [[], []],
    ts: [],
    labels: ["Code added in 2020", "Code added in 2021"],
  });
  expect(result.authors).toEqual({
    y: [[], []],
    ts: [],
    labels: ["Ann", "Bob"],
  });
  expect(result.dirs).toEqual({ y: [], ts: [], labels: [] });
  expect(result.exts).toEqual({ y: [], ts: [], labels: [] });
  expect(result.survival).toEqual({});
});
