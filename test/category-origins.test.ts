import { expect, test } from "vite-plus/test";
import {
  buildDashboardDatasets,
  buildDatasets,
  type HistorySnapshot,
} from "../src/analysis/datasets";
import type { Commit } from "../src/git";
import { survivalCurve } from "../src/charts/series";
import { languageForExtension } from "../src/analysis/language-families";

function commit(oid: string, day: number, name: string, email: string): Commit {
  const date = new Date(Date.UTC(2020, 0, day));
  return {
    oid,
    parents: [],
    author: { name, email },
    authoredAt: date,
    committedAt: date,
  };
}

function history(commits: Commit[], snapshots: HistorySnapshot[]) {
  return {
    commits: new Map(commits.map((commit) => [commit.oid, commit])),
    snapshots: (async function* () {
      yield* snapshots;
    })(),
  };
}

test("category histories follow moves, zero transitions, aliases, unknown origins and final censoring", async () => {
  const a = commit("a", 1, "Alice", "alice@example.com");
  const b = commit("b", 2, "Alicia", "alice@example.com");
  const c = commit("c", 3, "secret@example.com", "secret@example.com");
  const d = commit("d", 4, "Bob", "bob@example.com");
  const snapshots: HistorySnapshot[] = [
    {
      commit: a,
      changes: [
        {
          path: "src/a.ts",
          lines: new Map([
            ["a", 2],
            ["missing", 1],
          ]),
        },
      ],
    },
    {
      commit: b,
      changes: [
        { path: "src/a.ts", lines: null },
        {
          path: "docs/a.js",
          lines: new Map([
            ["a", 2],
            ["b", 1],
            ["c", 1],
          ]),
        },
      ],
    },
    { commit: c, changes: [] },
    {
      commit: d,
      changes: [
        {
          path: "docs/a.js",
          lines: new Map([
            ["a", 1],
            ["b", 1],
            ["c", 1],
          ]),
        },
      ],
    },
  ];
  const commits = [a, b, c, d];
  const result = await buildDashboardDatasets(history(commits, snapshots));
  expect(result.data).toEqual(await buildDatasets(history(commits, snapshots)));
  const get = (kind: string, label: string) =>
    result.categoryOrigins
      .find((entry) => entry.kind === kind)!
      .categories.find((entry) => entry.label === label)!.histories;
  const times = snapshots.map(
    ({ commit }) => commit.committedAt.getTime() / 1000,
  );
  expect(get("extension", ".ts")).toEqual({
    a: [
      [times[0]!, 2],
      [times[1]!, 0],
      [times[3]!, 0],
    ],
    missing: [
      [times[0]!, 1],
      [times[1]!, 0],
      [times[3]!, 0],
    ],
  });
  expect(get("directory", "docs/").a).toEqual([
    [times[1]!, 2],
    [times[3]!, 1],
  ]);
  expect(get("language", languageForExtension(".js")).a).toEqual([
    [times[1]!, 2],
    [times[3]!, 1],
  ]);
  expect(get("author", "Alice").b).toEqual([
    [times[1]!, 1],
    [times[3]!, 1],
  ]);
  expect(get("author", "Unknown").missing).toEqual([
    [times[0]!, 1],
    [times[1]!, 0],
    [times[3]!, 0],
  ]);
  expect(JSON.stringify(result.categoryOrigins)).not.toContain("@example.com");

  for (const [kind, series] of [
    ["extension", result.data.exts],
    ["directory", result.data.dirs],
  ] as const) {
    for (const [index, label] of series.labels.entries()) {
      const category = result.categoryOrigins
        .find((entry) => entry.kind === kind)!
        .categories.find((entry) => entry.label === label);
      const sums = times.map((time) =>
        Object.values(category?.histories ?? {}).reduce((total, points) => {
          const observed = points.filter(([at]) => at <= time);
          return total + (observed.at(-1)?.[1] ?? 0);
        }, 0),
      );
      expect(sums).toEqual(series.y[index]);
    }
  }
  const sparse = get("directory", "docs/");
  const dense = Object.fromEntries(
    Object.entries(sparse).map(([oid, points]) => [
      oid,
      times
        .filter((t) => t >= points[0]![0])
        .map(
          (t) =>
            [t, points.filter(([at]) => at <= t).at(-1)![1]] as [
              number,
              number,
            ],
        ),
    ]),
  );
  const sparseCurve = survivalCurve(sparse);
  const denseCurve = survivalCurve(dense);
  for (const point of sparseCurve) expect(denseCurve).toContainEqual(point);
});

test("empty history has four empty category dimensions", async () => {
  const result = await buildDashboardDatasets(history([], []));
  expect(result.categoryOrigins).toEqual(
    (["extension", "directory", "language", "author"] as const).map((kind) => ({
      kind,
      categories: [],
    })),
  );
});

test("shared names do not merge distinct identities when one has renamed", async () => {
  const a = commit("a", 1, "Alex", "one@example.com");
  const b = commit("b", 2, "Alex", "two@example.com");
  const c = commit("c", 3, "Zoe", "one@example.com");
  const snapshots: HistorySnapshot[] = [
    {
      commit: c,
      changes: [
        {
          path: "a.ts",
          lines: new Map([
            ["a", 2],
            ["b", 3],
            ["c", 4],
          ]),
        },
      ],
    },
  ];
  const commits = [a, b, c];
  const result = await buildDashboardDatasets(history(commits, snapshots));
  const authors = result.categoryOrigins.find(
    ({ kind }) => kind === "author",
  )!.categories;
  expect(
    authors.map(({ label, histories }) => [label, Object.keys(histories)]),
  ).toEqual([
    ["Alex (1)", ["a", "c"]],
    ["Alex (2)", ["b"]],
  ]);
  expect(JSON.stringify(authors)).not.toContain("@example.com");
  expect(result.data).toEqual(await buildDatasets(history(commits, snapshots)));
  const reordered = await buildDashboardDatasets(
    history([...commits].reverse(), snapshots),
  );
  expect(reordered.categoryOrigins).toEqual(result.categoryOrigins);
});
