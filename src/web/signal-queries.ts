import type {
  DashboardOwnership,
  DashboardRelatedNode,
  DashboardRelationships,
} from "../insights/dashboard-types";

export type RelatedPair = {
  first: DashboardRelatedNode;
  second: DashboardRelatedNode;
  joint: number;
};

export function relatedDirections(pair: RelatedPair) {
  return [pair.first, pair.second].map((source) => ({
    source,
    joint: pair.joint,
    percent:
      source.touches > 0 ? Math.round((pair.joint / source.touches) * 100) : 0,
  }));
}

const GENERATED =
  /(^|\/)(generated|__generated__)(\/|$)|(?:\.gen|\.generated)\.[^/]+$/i;
const matches = (name: string, query: string) =>
  name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

export function rankedRelatedPairs(
  graph: DashboardRelationships,
  hideGenerated: boolean,
): RelatedPair[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Map<string | null, Set<string | null>>();
  const pairs: RelatedPair[] = [];
  for (const edge of graph.edges) {
    const first = nodes.get(edge.first);
    const second = nodes.get(edge.second);
    if (
      !first ||
      !second ||
      first.id === second.id ||
      first.touches <= 0 ||
      second.touches <= 0
    )
      continue;
    if (
      hideGenerated &&
      (GENERATED.test(first.name) || GENERATED.test(second.name))
    )
      continue;
    if (
      seen.get(first.id)?.has(second.id) ||
      seen.get(second.id)?.has(first.id)
    )
      continue;
    const neighbors = seen.get(first.id) ?? new Set<string | null>();
    neighbors.add(second.id);
    seen.set(first.id, neighbors);
    pairs.push({ first, second, joint: edge.joint });
  }
  return pairs.sort(
    (a, b) =>
      b.joint - a.joint ||
      Math.min(b.joint / b.first.touches, b.joint / b.second.touches) -
        Math.min(a.joint / a.first.touches, a.joint / a.second.touches) ||
      a.first.name.localeCompare(b.first.name) ||
      a.second.name.localeCompare(b.second.name),
  );
}

export function relatedPairsMatching(
  pairs: readonly RelatedPair[],
  selected: DashboardRelatedNode | undefined,
  query: string,
): RelatedPair[] {
  return pairs.filter(
    (pair) =>
      (selected === undefined ||
        pair.first.id === selected.id ||
        pair.second.id === selected.id) &&
      (matches(pair.first.name, query) || matches(pair.second.name, query)),
  );
}

export function relatedNodesMatching(
  graph: DashboardRelationships,
  hideGenerated: boolean,
  query: string,
): DashboardRelatedNode[] {
  return graph.nodes
    .filter(
      (node) =>
        (!hideGenerated || !GENERATED.test(node.name)) &&
        matches(node.name, query),
    )
    .sort((a, b) => b.touches - a.touches || a.name.localeCompare(b.name));
}

export function ownershipMatching(
  rows: readonly DashboardOwnership[],
  minimum: number,
  query: string,
): DashboardOwnership[] {
  return rows
    .filter(
      (row) => row.totalLines >= minimum && matches(row.module.name, query),
    )
    .sort(
      (a, b) =>
        (b.contributors[0]?.lines ?? 0) - (a.contributors[0]?.lines ?? 0),
    );
}
