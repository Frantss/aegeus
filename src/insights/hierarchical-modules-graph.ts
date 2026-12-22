import type { ChangeEvent } from "./contracts";

export type ModuleGraphEdge = {
  source: number;
  target: number;
  joint: number;
  weight: number;
};

export type ModuleGraph = {
  touches: Uint32Array;
  edges: ModuleGraphEdge[];
  adjacency: { neighbor: number; joint: number; weight: number }[][];
};

function compareIds(left: number, right: number): number {
  return left - right;
}

export function buildModuleGraph(
  pathCount: number,
  pathIds: ReadonlyMap<string, number>,
  events: readonly ChangeEvent[],
  maxCommitFiles: number,
  maxNeighborsPerPath: number,
): ModuleGraph {
  const touches = new Uint32Array(pathCount);
  const jointCounts = new Map<number, number>();
  const eventFileLimit = Math.max(1, Math.floor(maxCommitFiles));

  for (const event of events) {
    if (event.isMerge) continue;
    const uniqueIds = new Set<number>();
    for (const path of event.paths) {
      const id = pathIds.get(path);
      if (id !== undefined) uniqueIds.add(id);
    }
    if (uniqueIds.size === 0 || uniqueIds.size > eventFileLimit) continue;
    const ids = [...uniqueIds].sort(compareIds);
    for (const id of ids) touches[id]!++;
    for (let leftIndex = 0; leftIndex < ids.length; leftIndex++) {
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < ids.length;
        rightIndex++
      ) {
        const left = ids[leftIndex]!;
        const right = ids[rightIndex]!;
        const key = left * pathCount + right;
        jointCounts.set(key, (jointCounts.get(key) ?? 0) + 1);
      }
    }
  }

  if (jointCounts.size === 0) {
    return {
      touches,
      edges: [],
      adjacency: Array.from({ length: pathCount }, () => []),
    };
  }

  const candidates: ModuleGraphEdge[] = [];
  for (const [key, joint] of jointCounts) {
    const source = Math.floor(key / pathCount);
    const target = key % pathCount;
    const weight = joint / (touches[source]! + touches[target]! - joint);
    candidates.push({ source, target, joint, weight });
  }
  candidates.sort(
    (left, right) =>
      left.source - right.source ||
      left.target - right.target ||
      left.joint - right.joint ||
      left.weight - right.weight,
  );

  const incident: { neighbor: number; joint: number; weight: number }[][] =
    Array.from({ length: pathCount }, () => []);
  for (const edge of candidates) {
    incident[edge.source]!.push({
      neighbor: edge.target,
      joint: edge.joint,
      weight: edge.weight,
    });
    incident[edge.target]!.push({
      neighbor: edge.source,
      joint: edge.joint,
      weight: edge.weight,
    });
  }

  const keepNeighbors = incident.map((entries) => {
    if (entries.length > maxNeighborsPerPath) {
      entries.sort(
        (left, right) =>
          right.joint - left.joint ||
          right.weight - left.weight ||
          compareIds(left.neighbor, right.neighbor),
      );
    }
    const kept = new Set<number>();
    const limit = Math.min(entries.length, maxNeighborsPerPath);
    for (let index = 0; index < limit; index++)
      kept.add(entries[index]!.neighbor);
    return kept;
  });

  const edges = candidates.filter(
    (edge) =>
      keepNeighbors[edge.source]!.has(edge.target) &&
      keepNeighbors[edge.target]!.has(edge.source),
  );
  edges.sort(
    (left, right) => left.source - right.source || left.target - right.target,
  );
  const adjacency = Array.from(
    { length: pathCount },
    () => [] as { neighbor: number; joint: number; weight: number }[],
  );
  for (const edge of edges) {
    adjacency[edge.source]!.push({
      neighbor: edge.target,
      joint: edge.joint,
      weight: edge.weight,
    });
    adjacency[edge.target]!.push({
      neighbor: edge.source,
      joint: edge.joint,
      weight: edge.weight,
    });
  }
  for (const entries of adjacency)
    entries.sort((left, right) => compareIds(left.neighbor, right.neighbor));

  return { touches, edges, adjacency };
}

type HiddenWeightedEdge = {
  source: number;
  target: number;
  weight: number;
};

type HiddenWeightedGraph = {
  neighbors: Map<number, number>[];
  selfWeights: Float64Array;
  degree: Float64Array;
  totalWeight: number;
};

function buildWeightedGraph(
  nodeCount: number,
  edges: readonly HiddenWeightedEdge[],
): HiddenWeightedGraph {
  const neighbors = Array.from(
    { length: nodeCount },
    () => new Map<number, number>(),
  );
  const selfWeights = new Float64Array(nodeCount);
  const degree = new Float64Array(nodeCount);
  let totalWeight = 0;
  for (const edge of edges) {
    if (edge.source === edge.target || edge.weight <= 0) continue;
    const left = Math.min(edge.source, edge.target);
    const right = Math.max(edge.source, edge.target);
    neighbors[left]!.set(
      right,
      (neighbors[left]!.get(right) ?? 0) + edge.weight,
    );
    neighbors[right]!.set(
      left,
      (neighbors[right]!.get(left) ?? 0) + edge.weight,
    );
    degree[left]! += edge.weight;
    degree[right]! += edge.weight;
    totalWeight += edge.weight;
  }
  return { neighbors, selfWeights, degree, totalWeight };
}

function identityLabels(count: number): Int32Array {
  const labels = new Int32Array(count);
  for (let index = 0; index < count; index++) labels[index] = index;
  return labels;
}

function normalizeLabels(labels: Int32Array): Int32Array {
  const mapping = new Map<number, number>();
  const result = new Int32Array(labels.length);
  for (let index = 0; index < labels.length; index++) {
    const label = labels[index]!;
    let dense = mapping.get(label);
    if (dense === undefined) {
      dense = mapping.size;
      mapping.set(label, dense);
    }
    result[index] = dense;
  }
  return result;
}

function localMoving(
  nodeCount: number,
  neighbors: Map<number, number>[],
  degree: Float64Array,
  totalWeight: number,
  initialLabels: Int32Array,
  resolution: number,
  maxPasses: number,
): Int32Array {
  const labels = normalizeLabels(Int32Array.from(initialLabels));
  let labelCount = 0;
  for (const label of labels)
    if (label + 1 > labelCount) labelCount = label + 1;
  const communityTotals = new Float64Array(labelCount);
  for (let index = 0; index < nodeCount; index++) {
    communityTotals[labels[index]!]! += degree[index]!;
  }
  if (totalWeight <= 0) return labels;
  const twoM = 2 * totalWeight;
  let passes = 0;
  while (passes < maxPasses) {
    passes++;
    let moved = 0;
    for (let node = 0; node < nodeCount; node++) {
      const currentLabel = labels[node]!;
      const nodeDegree = degree[node]!;
      const adjacency = neighbors[node]!;
      if (adjacency.size === 0) continue;
      communityTotals[currentLabel]! -= nodeDegree;
      const weightsByLabel = new Map<number, number>();
      for (const [neighbor, weight] of adjacency) {
        const label = labels[neighbor]!;
        weightsByLabel.set(label, (weightsByLabel.get(label) ?? 0) + weight);
      }
      let bestLabel = currentLabel;
      let bestGain =
        (weightsByLabel.get(currentLabel) ?? 0) -
        (resolution * nodeDegree * communityTotals[currentLabel]!) / twoM;
      for (const [label, weightToLabel] of weightsByLabel) {
        if (label === currentLabel) continue;
        const gain =
          weightToLabel -
          (resolution * nodeDegree * communityTotals[label]!) / twoM;
        if (
          gain > bestGain + 1e-12 ||
          (Math.abs(gain - bestGain) <= 1e-12 && label < bestLabel)
        ) {
          bestGain = gain;
          bestLabel = label;
        }
      }
      labels[node] = bestLabel;
      communityTotals[bestLabel]! += nodeDegree;
      if (bestLabel !== currentLabel) moved++;
    }
    if (moved === 0) break;
  }
  return labels;
}

export function detectLouvainCommunities(
  nodeCount: number,
  edges: readonly HiddenWeightedEdge[],
  resolution = 1,
): Int32Array {
  if (nodeCount === 0) return new Int32Array(0);
  const graph = buildWeightedGraph(nodeCount, edges);
  const nodeToSuper = identityLabels(nodeCount);
  let currentNeighbors = graph.neighbors;
  let currentSelfWeights = graph.selfWeights;
  let currentDegree = graph.degree;
  let currentTotalWeight = graph.totalWeight;
  let currentCount = nodeCount;
  for (let level = 0; level < 20; level++) {
    const initialLabels = identityLabels(currentCount);
    const moving = localMoving(
      currentCount,
      currentNeighbors,
      currentDegree,
      currentTotalWeight,
      initialLabels,
      resolution,
      100,
    );
    const dense = normalizeLabels(moving);
    let communityCount = 0;
    for (const label of dense)
      if (label + 1 > communityCount) communityCount = label + 1;
    if (communityCount === currentCount) break;
    for (let original = 0; original < nodeCount; original++) {
      nodeToSuper[original] = dense[nodeToSuper[original]!]!;
    }
    const nextNeighbors = Array.from(
      { length: communityCount },
      () => new Map<number, number>(),
    );
    const nextSelfWeights = new Float64Array(communityCount);
    for (let node = 0; node < currentCount; node++) {
      const community = dense[node]!;
      nextSelfWeights[community]! += currentSelfWeights[node]!;
      for (const [neighbor, weight] of currentNeighbors[node]!) {
        if (neighbor <= node) continue;
        const otherCommunity = dense[neighbor]!;
        if (community === otherCommunity) {
          nextSelfWeights[community]! += weight;
        } else {
          nextNeighbors[community]!.set(
            otherCommunity,
            (nextNeighbors[community]!.get(otherCommunity) ?? 0) + weight,
          );
          nextNeighbors[otherCommunity]!.set(
            community,
            (nextNeighbors[otherCommunity]!.get(community) ?? 0) + weight,
          );
        }
      }
    }
    const nextDegree = new Float64Array(communityCount);
    let degreeSum = 0;
    for (let community = 0; community < communityCount; community++) {
      let degree = 2 * nextSelfWeights[community]!;
      for (const weight of nextNeighbors[community]!.values()) degree += weight;
      nextDegree[community] = degree;
      degreeSum += degree;
    }
    currentNeighbors = nextNeighbors;
    currentSelfWeights = nextSelfWeights;
    currentDegree = nextDegree;
    currentTotalWeight = degreeSum / 2;
    currentCount = communityCount;
    if (currentCount === 1) break;
  }
  return normalizeLabels(nodeToSuper);
}
