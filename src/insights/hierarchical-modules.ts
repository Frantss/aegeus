import { createHash } from "node:crypto";
import { createModuleMembership, type ModuleProvider } from "./contracts";
import {
  buildModuleGraph,
  detectLouvainCommunities,
  type ModuleGraphEdge,
} from "./hierarchical-modules-graph";

const HIERARCHY_DEPTH = 3;
const SHARED_GROUP_HIERARCHY_DEPTH = 2;
const SHARED_MIN_TOUCHES = 5;
const SHARED_MIN_OTHER_AREAS = 5;
const SHARED_MIN_CROSS_AREA_SHARE = 0.6;
const LARGE_AREA_THRESHOLD_EXCLUSIVE = 100;
const MIN_SUBDIVISION_EDGE_SUPPORT = 2;
const MIN_ACTIVE_PATH_FRACTION = 0.25;
const MIN_HISTORY_GROUP_SIZE = 3;
const MIN_HISTORY_GROUP_COUNT = 2;
const HISTORY_RESOLUTION = 1;
const MAX_GRAPH_NEIGHBORS_PER_PATH = 64;
const FALLBACK_EVENT_FILE_LIMIT = 50;

type ModuleKind = "shared" | "history" | "directory" | "fallback";

type GroupMeta = {
  readonly kind: ModuleKind;
  readonly area: string;
  readonly sharedPrefix?: string;
  readonly fallbackKind?: "structural" | "history";
};

type GroupDraft = GroupMeta & {
  readonly key: string;
  readonly members: number[];
  readonly baseName: string;
};

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function directoryPrefix(path: string, depth: number): string {
  const directories = path.split("/").slice(0, -1);
  if (directories.length === 0) return "(root)";
  return directories.slice(0, depth).join("/");
}

function areaDisplayName(area: string): string {
  return area === "(root)" ? "Root files" : area;
}

function relativeSubareas(
  area: string,
  memberPaths: readonly string[],
): { prefix: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const path of memberPaths) {
    const relative =
      area === "(root)"
        ? path
        : path.startsWith(`${area}/`)
          ? path.slice(area.length + 1)
          : path;
    const directories = relative.split("/").slice(0, -1);
    const prefix =
      directories.length === 0
        ? "(area root)"
        : directories.slice(0, 2).join("/");
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(
      (left, right) => right[1] - left[1] || compareStrings(left[0], right[0]),
    )
    .slice(0, 5)
    .map(([prefix, count]) => ({ prefix, count }));
}

function isSharedCandidate(
  node: number,
  areas: readonly string[],
  touches: Uint32Array,
  adjacency: readonly (readonly { neighbor: number; weight: number }[])[],
): boolean {
  if (touches[node]! < SHARED_MIN_TOUCHES) return false;
  const ownArea = areas[node]!;
  const otherAreas = new Set<string>();
  let totalWeight = 0;
  let crossAreaWeight = 0;
  for (const edge of adjacency[node]!) {
    const otherArea = areas[edge.neighbor]!;
    totalWeight += edge.weight;
    if (otherArea !== ownArea) {
      crossAreaWeight += edge.weight;
      otherAreas.add(otherArea);
    }
  }
  if (otherAreas.size < SHARED_MIN_OTHER_AREAS || totalWeight === 0)
    return false;
  return crossAreaWeight / totalWeight >= SHARED_MIN_CROSS_AREA_SHARE;
}

function sharedBaseName(prefix: string): string {
  return `Shared infrastructure: ${prefix === "(root)" ? "root files" : prefix}`;
}

function historyBaseName(area: string, memberPaths: readonly string[]): string {
  const subareas = relativeSubareas(area, memberPaths)
    .map((entry) => entry.prefix)
    .filter((prefix) => prefix !== "(area root)")
    .slice(0, 2);
  const suffix =
    subareas.length === 0 ? "area root files" : subareas.join(" / ");
  return `${areaDisplayName(area)}: ${suffix}`;
}

function directoryBaseName(area: string): string {
  return areaDisplayName(area);
}

function fallbackBaseName(
  area: string,
  kind: "structural" | "history",
): string {
  const suffix =
    kind === "structural" ? "structural fallback" : "weak-evidence fallback";
  return `${areaDisplayName(area)} (${suffix})`;
}

function uniqueModuleNames(drafts: readonly GroupDraft[]): Map<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  const ordered = [...drafts].sort((left, right) =>
    compareStrings(left.key, right.key),
  );
  for (const draft of ordered) {
    let candidate = draft.baseName;
    if (used.has(candidate)) {
      let suffix = 2;
      while (used.has(`${draft.baseName} (${suffix})`)) suffix++;
      candidate = `${draft.baseName} (${suffix})`;
    }
    used.add(candidate);
    names.set(draft.key, candidate);
  }
  return names;
}

function moduleId(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function eventFileLimit(maxCommitFiles: number): number {
  return Number.isFinite(maxCommitFiles) && maxCommitFiles >= 1
    ? Math.floor(maxCommitFiles)
    : FALLBACK_EVENT_FILE_LIMIT;
}

export const hierarchicalModules: ModuleProvider = (input) => {
  const paths = [...new Set(input.paths)].sort(compareStrings);
  if (paths.length === 0) return createModuleMembership({ modules: [] });

  const pathIds = new Map<string, number>();
  for (let index = 0; index < paths.length; index++)
    pathIds.set(paths[index]!, index);
  const areas = paths.map((path) => directoryPrefix(path, HIERARCHY_DEPTH));
  const graph = buildModuleGraph(
    paths.length,
    pathIds,
    input.cochangeEvents,
    eventFileLimit(input.config.maxCommitFiles),
    MAX_GRAPH_NEIGHBORS_PER_PATH,
  );

  const assignments: ((GroupMeta & { groupKey: string }) | undefined)[] =
    new Array(paths.length);
  const groupMeta = new Map<string, GroupMeta>();

  for (let node = 0; node < paths.length; node++) {
    if (!isSharedCandidate(node, areas, graph.touches, graph.adjacency))
      continue;
    const prefix = directoryPrefix(paths[node]!, SHARED_GROUP_HIERARCHY_DEPTH);
    const groupKey = `shared:${prefix}`;
    const meta: GroupMeta = {
      kind: "shared",
      area: areas[node]!,
      sharedPrefix: prefix,
    };
    assignments[node] = { ...meta, groupKey };
    if (!groupMeta.has(groupKey)) groupMeta.set(groupKey, meta);
  }

  const remainingByArea = new Map<string, number[]>();
  for (let node = 0; node < paths.length; node++) {
    if (assignments[node] !== undefined) continue;
    const area = areas[node]!;
    if (!remainingByArea.has(area)) remainingByArea.set(area, []);
    remainingByArea.get(area)!.push(node);
  }

  const edgesByArea = new Map<string, ModuleGraphEdge[]>();
  for (const edge of graph.edges) {
    if (edge.joint < MIN_SUBDIVISION_EDGE_SUPPORT) continue;
    const sourceArea = areas[edge.source]!;
    if (sourceArea !== areas[edge.target]!) continue;
    if (
      assignments[edge.source] !== undefined ||
      assignments[edge.target] !== undefined
    )
      continue;
    let areaEdges = edgesByArea.get(sourceArea);
    if (areaEdges === undefined) {
      areaEdges = [];
      edgesByArea.set(sourceArea, areaEdges);
    }
    areaEdges.push(edge);
  }

  for (const [area, members] of [...remainingByArea.entries()].sort(
    (left, right) => compareStrings(left[0], right[0]),
  )) {
    if (members.length > LARGE_AREA_THRESHOLD_EXCLUSIVE) {
      const inducedEdges = edgesByArea.get(area) ?? [];
      const activeSet = new Set<number>();
      for (const edge of inducedEdges) {
        activeSet.add(edge.source);
        activeSet.add(edge.target);
      }
      const activeNodes = [...activeSet].sort((left, right) => left - right);
      const activeFraction = activeNodes.length / members.length;
      const localIndex = new Map<number, number>();
      for (let index = 0; index < activeNodes.length; index++)
        localIndex.set(activeNodes[index]!, index);
      const localEdges: ModuleGraphEdge[] = inducedEdges.map((edge) => ({
        source: localIndex.get(edge.source)!,
        target: localIndex.get(edge.target)!,
        joint: edge.joint,
        weight: edge.weight,
      }));
      const labels = detectLouvainCommunities(
        activeNodes.length,
        localEdges,
        HISTORY_RESOLUTION,
      );
      const communities = new Map<number, number[]>();
      for (let index = 0; index < activeNodes.length; index++) {
        const label = labels[index]!;
        if (!communities.has(label)) communities.set(label, []);
        communities.get(label)!.push(activeNodes[index]!);
      }
      const qualifyingCommunities = [...communities.values()]
        .filter((community) => community.length >= MIN_HISTORY_GROUP_SIZE)
        .sort(
          (left, right) =>
            right.length - left.length ||
            compareStrings(
              [...left].map((node) => paths[node]!).sort(compareStrings)[0] ??
                "",
              [...right].map((node) => paths[node]!).sort(compareStrings)[0] ??
                "",
            ),
        );
      const supported =
        activeFraction >= MIN_ACTIVE_PATH_FRACTION &&
        qualifyingCommunities.length >= MIN_HISTORY_GROUP_COUNT;
      const communityByNode = new Map<number, number>();
      if (supported) {
        for (
          let communityIndex = 0;
          communityIndex < qualifyingCommunities.length;
          communityIndex++
        ) {
          for (const node of qualifyingCommunities[communityIndex]!) {
            communityByNode.set(node, communityIndex + 1);
          }
        }
        for (const node of members) {
          const communityIndex = communityByNode.get(node);
          if (communityIndex !== undefined) {
            const groupKey = `history:${area}:${communityIndex}`;
            const meta: GroupMeta = { kind: "history", area };
            assignments[node] = { ...meta, groupKey };
            if (!groupMeta.has(groupKey)) groupMeta.set(groupKey, meta);
          } else {
            const groupKey = `fallback-history:${area}`;
            const meta: GroupMeta = {
              kind: "fallback",
              area,
              fallbackKind: "history",
            };
            assignments[node] = { ...meta, groupKey };
            if (!groupMeta.has(groupKey)) groupMeta.set(groupKey, meta);
          }
        }
      } else {
        const groupKey = `fallback-structural:${area}`;
        const meta: GroupMeta = {
          kind: "fallback",
          area,
          fallbackKind: "structural",
        };
        for (const node of members) assignments[node] = { ...meta, groupKey };
        groupMeta.set(groupKey, meta);
      }
    } else {
      const groupKey = `directory:${area}`;
      const meta: GroupMeta = { kind: "directory", area };
      for (const node of members) assignments[node] = { ...meta, groupKey };
      groupMeta.set(groupKey, meta);
    }
  }

  const membersByGroup = new Map<string, number[]>();
  for (let node = 0; node < paths.length; node++) {
    const assignment = assignments[node];
    if (assignment === undefined)
      throw new Error(`Unassigned path: ${paths[node]!}`);
    if (!membersByGroup.has(assignment.groupKey))
      membersByGroup.set(assignment.groupKey, []);
    membersByGroup.get(assignment.groupKey)!.push(node);
  }

  const drafts: GroupDraft[] = [];
  for (const [key, members] of membersByGroup) {
    const meta = groupMeta.get(key);
    if (meta === undefined) throw new Error(`Missing group metadata: ${key}`);
    const memberPaths = members
      .map((node) => paths[node]!)
      .sort(compareStrings);
    let baseName: string;
    if (meta.kind === "shared") {
      baseName = sharedBaseName(meta.sharedPrefix!);
    } else if (meta.kind === "history") {
      baseName = historyBaseName(meta.area, memberPaths);
    } else if (meta.kind === "fallback") {
      baseName = fallbackBaseName(meta.area, meta.fallbackKind ?? "structural");
    } else {
      baseName = directoryBaseName(meta.area);
    }
    drafts.push({
      ...meta,
      key,
      members: [...members].sort((left, right) => left - right),
      baseName,
    });
  }

  const names = uniqueModuleNames(drafts);
  const modules = drafts
    .map((draft) => ({
      id: moduleId(draft.key),
      name: names.get(draft.key)!,
      files: draft.members.map((node) => paths[node]!).sort(compareStrings),
    }))
    .sort((left, right) => compareStrings(left.name, right.name));

  return createModuleMembership({ modules });
};
