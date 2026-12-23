import { expect, test } from "bun:test";
import type {
  DashboardOwnership,
  DashboardRelationships,
} from "../src/insights/dashboard-types";
import {
  ownershipMatching,
  rankedRelatedPairs,
  relatedDirections,
  relatedNodesMatching,
  relatedPairsMatching,
} from "../src/web/signal-queries";

const graph: DashboardRelationships = {
  nodes: [
    { id: "a", name: "src/a.ts", touches: 10 },
    { id: "b", name: "src/b.ts", touches: 20 },
    { id: "c", name: "src/c.ts", touches: 10 },
    { id: "g", name: "graphql/generated/a.ts", touches: 20 },
    { id: null, name: "Unassigned", touches: 10 },
    { id: "solo", name: "src/solo.ts", touches: 1 },
  ],
  edges: [
    { first: "a", second: "b", joint: 5 },
    { first: "b", second: "a", joint: 5 },
    { first: "a", second: "c", joint: 5 },
    { first: "a", second: "g", joint: 9 },
    { first: null, second: "a", joint: 6 },
    { first: "missing", second: "a", joint: 30 },
  ],
};

test("ranks unique relationships by support and weaker directional share", () => {
  const pairs = rankedRelatedPairs(graph, true);
  expect(
    pairs.map((pair) => [pair.first.id, pair.second.id, pair.joint]),
  ).toEqual([
    [null, "a", 6],
    ["a", "c", 5],
    ["a", "b", 5],
  ]);
  expect(rankedRelatedPairs(graph, false)[0]?.second.id).toBe("g");
  expect(
    relatedDirections(pairs[2]!).map((row) => [
      row.source.id,
      row.joint,
      row.source.touches,
      row.percent,
    ]),
  ).toEqual([
    ["a", 5, 10, 50],
    ["b", 5, 20, 25],
  ]);
});

test("search and selection filter pairs and browse includes unpaired nodes", () => {
  const pairs = rankedRelatedPairs(graph, true);
  expect(
    relatedPairsMatching(pairs, undefined, " B.TS ").map(
      (pair) => pair.second.id,
    ),
  ).toEqual(["b"]);
  expect(relatedPairsMatching(pairs, graph.nodes[1], "src/a")).toHaveLength(1);
  expect(
    relatedPairsMatching(pairs, graph.nodes[4], "").map(
      (pair) => pair.first.id,
    ),
  ).toEqual([null]);
  expect(
    relatedNodesMatching(graph, true, "solo").map((node) => node.id),
  ).toEqual(["solo"]);
  expect(relatedNodesMatching(graph, true, "generated")).toEqual([]);
  expect(
    relatedNodesMatching(graph, false, "generated").map((node) => node.id),
  ).toEqual(["g"]);
});

function owner(name: string, lines: number): DashboardOwnership {
  return {
    module: { id: name, name, fileCount: 1 },
    totalLines: lines,
    contributors: [
      {
        name: "Contributor",
        lines,
        share: 1,
        latestModuleTouch: null,
        unknown: false,
      },
    ],
    missingFiles: [],
    unknownLines: 0,
  };
}

test("ownership search covers the full ranked list and respects the minimum", () => {
  const rows = Array.from({ length: 30 }, (_, index) =>
    owner(`Module ${index}`, 100 - index),
  );
  expect(ownershipMatching(rows, 0, "")).toHaveLength(30);
  expect(
    ownershipMatching(rows, 0, " MODULE 29 ").map((row) => row.module.name),
  ).toEqual(["Module 29"]);
  expect(ownershipMatching(rows, 80, "module 29")).toEqual([]);
  expect(rows[0]?.module.name).toBe("Module 0");
});
