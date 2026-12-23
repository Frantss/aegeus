import {
  UNASSIGNED_MODULE_NAME,
  UNKNOWN_OWNER_KEY,
  type ChangeEvent,
  type IntelligenceConfig,
  type ModuleMembership,
  type SharedAnalysisInputs,
} from "./contracts";
import type {
  DashboardActivity,
  DashboardModule,
  DashboardOwnership,
  DashboardRelatedEdge,
  DashboardRelatedNode,
  DashboardRelationships,
  DashboardSignals,
} from "./dashboard-types";

type Group = DashboardModule & { readonly files: readonly string[] };
type Counts = { prior: number; recent: number };
type MutableActivity = {
  id: string | null;
  name: string;
  all: Counts;
  withoutGenerated: Counts;
};
type NormalizedEvent = {
  readonly commit: string;
  readonly committedAt: number;
  readonly authorKey: string;
  readonly isMerge: boolean;
  readonly paths: Set<string>;
};

const EMAIL =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi;
const GENERATED =
  /(^|\/)(generated|__generated__)(\/|$)|(?:\.gen|\.generated)\.[^/]+$/i;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const ownerKey = (key: string) =>
  key.trim().replace(/\s+/g, " ").toLowerCase() || UNKNOWN_OWNER_KEY;
const safeName = (name: string) =>
  name.replace(EMAIL, "[redacted]").trim() || "Unknown";
const directory = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "(root)";

function normalizeEvents(
  events: readonly ChangeEvent[],
  signal?: AbortSignal,
): NormalizedEvent[] {
  const normalized = new Map<string, NormalizedEvent>();
  for (const event of events) {
    signal?.throwIfAborted();
    const prior = normalized.get(event.commit);
    if (prior === undefined) {
      normalized.set(event.commit, {
        commit: event.commit,
        committedAt: event.committedAt,
        authorKey: ownerKey(event.author.key),
        isMerge: event.isMerge,
        paths: new Set(event.paths),
      });
    } else {
      for (const path of event.paths) prior.paths.add(path);
      if (event.isMerge && !prior.isMerge)
        normalized.set(event.commit, { ...prior, isMerge: true });
    }
  }
  return [...normalized.values()];
}

function groupsFor(membership: ModuleMembership): Group[] {
  const groups: Group[] = membership.modules.map((module) => ({
    id: module.id,
    name: module.name,
    files: module.files,
    fileCount: module.files.length,
  }));
  if (membership.unassigned.length > 0)
    groups.push({
      id: null,
      name: UNASSIGNED_MODULE_NAME,
      files: membership.unassigned,
      fileCount: membership.unassigned.length,
    });
  return groups;
}

function ownershipRows(
  inputs: SharedAnalysisInputs,
  groups: readonly Group[],
  touches: readonly NormalizedEvent[],
  groupByPath: ReadonlyMap<string, number>,
  signal?: AbortSignal,
): DashboardOwnership[] {
  const latest = new Map<number, Map<string, number>>();
  for (const touch of touches) {
    signal?.throwIfAborted();
    const indices = new Set(
      [...touch.paths]
        .map((path) => groupByPath.get(path))
        .filter((x): x is number => x !== undefined),
    );
    for (const index of indices) {
      const group = latest.get(index) ?? new Map<string, number>();
      group.set(
        touch.authorKey,
        Math.max(group.get(touch.authorKey) ?? -Infinity, touch.committedAt),
      );
      latest.set(index, group);
    }
  }
  const identities = new Map<string, string>();
  for (const [key, identity] of inputs.ownership.owners) {
    identities.set(ownerKey(key), safeName(identity.displayName));
    identities.set(ownerKey(identity.key), safeName(identity.displayName));
  }
  const missing = new Set(inputs.ownership.coverage.missingFiles);
  return groups
    .map((group, index) => {
      signal?.throwIfAborted();
      const counts = new Map<string, number>();
      const missingFiles: string[] = [];
      for (const path of group.files) {
        const lines = inputs.ownership.linesByFile.get(path);
        if (missing.has(path) || lines === undefined) {
          missingFiles.push(path);
          continue;
        }
        for (const [rawKey, count] of lines) {
          if (!Number.isFinite(count) || count <= 0) continue;
          const key = ownerKey(rawKey);
          const resolved = identities.has(key) ? key : UNKNOWN_OWNER_KEY;
          counts.set(resolved, (counts.get(resolved) ?? 0) + count);
        }
      }
      const totalLines = [...counts.values()].reduce(
        (sum, value) => sum + value,
        0,
      );
      const contributors = [...counts]
        .map(([key, lines]) => ({
          name:
            key === UNKNOWN_OWNER_KEY
              ? "Unknown"
              : (identities.get(key) ?? "Unknown"),
          lines,
          share: totalLines === 0 ? 0 : lines / totalLines,
          latestModuleTouch:
            key === UNKNOWN_OWNER_KEY
              ? null
              : (latest.get(index)?.get(key) ?? null),
          unknown: key === UNKNOWN_OWNER_KEY,
        }))
        .sort((a, b) => b.lines - a.lines || compare(a.name, b.name));
      return {
        module: { id: group.id, name: group.name, fileCount: group.fileCount },
        totalLines,
        contributors,
        missingFiles: missingFiles.sort(compare),
        unknownLines: counts.get(UNKNOWN_OWNER_KEY) ?? 0,
      };
    })
    .sort(
      (a, b) =>
        (b.contributors[0]?.lines ?? 0) - (a.contributors[0]?.lines ?? 0) ||
        b.totalLines - a.totalLines ||
        compare(a.module.name, b.module.name),
    );
}

function activityRows(
  inputs: SharedAnalysisInputs,
  touches: readonly NormalizedEvent[],
  groups: readonly Group[],
  groupByPath: ReadonlyMap<string, number>,
  windowMs: number,
  signal?: AbortSignal,
): DashboardSignals["activity"] {
  const files = new Map<string, MutableActivity>();
  const modules = new Map<number, MutableActivity>();
  const directories = new Map<string, MutableActivity>();
  const update = <K>(
    map: Map<K, MutableActivity>,
    key: K,
    id: string | null,
    name: string,
    window: keyof Counts,
    generated: boolean,
  ) => {
    const row = map.get(key) ?? {
      id,
      name,
      all: { prior: 0, recent: 0 },
      withoutGenerated: { prior: 0, recent: 0 },
    };
    row.all[window]++;
    if (!generated) row.withoutGenerated[window]++;
    map.set(key, row);
  };
  for (const touch of touches) {
    signal?.throwIfAborted();
    const age = Math.max(0, inputs.anchor.committedAt - touch.committedAt);
    const window =
      age <= windowMs ? "recent" : age < windowMs * 2 ? "prior" : null;
    if (window === null) continue;
    const moduleFlags = new Map<number, boolean>();
    const directoryFlags = new Map<string, boolean>();
    for (const path of touch.paths) {
      const group = groupByPath.get(path);
      if (group === undefined) continue;
      const generated = GENERATED.test(path);
      update(files, path, path, path, window, generated);
      moduleFlags.set(group, (moduleFlags.get(group) ?? true) && generated);
      const dir = directory(path);
      directoryFlags.set(dir, (directoryFlags.get(dir) ?? true) && generated);
    }
    for (const [index, generated] of moduleFlags) {
      const group = groups[index]!;
      update(modules, index, group.id, group.name, window, generated);
    }
    for (const [dir, generated] of directoryFlags)
      update(directories, dir, dir, dir, window, generated);
  }
  const sorted = (rows: Iterable<DashboardActivity>) =>
    [...rows].sort(
      (a, b) =>
        b.all.recent - a.all.recent ||
        b.all.prior - a.all.prior ||
        compare(a.name, b.name),
    );
  return {
    files: sorted(files.values()),
    modules: sorted(modules.values()),
    directories: sorted(directories.values()),
  };
}

function relationships(
  events: readonly NormalizedEvent[],
  nodes: readonly { readonly id: string | null; readonly name: string }[],
  nodeByPath: ReadonlyMap<string, number>,
  config: IntelligenceConfig,
  signal?: AbortSignal,
): DashboardRelationships {
  const commitsByNode: number[][] = Array.from(
    { length: nodes.length },
    () => [],
  );
  const nodesByCommit: number[][] = [];
  for (const event of events) {
    signal?.throwIfAborted();
    if (
      event.isMerge ||
      event.paths.size === 0 ||
      event.paths.size > config.maxCommitFiles
    )
      continue;
    const indices = [
      ...new Set(
        [...event.paths]
          .map((path) => nodeByPath.get(path))
          .filter((x): x is number => x !== undefined),
      ),
    ].sort((a, b) => a - b);
    const commitIndex = nodesByCommit.length;
    nodesByCommit.push(indices);
    for (const index of indices) commitsByNode[index]!.push(commitIndex);
  }
  const edges: DashboardRelatedEdge[] = [];
  for (let left = 0; left < nodes.length; left++) {
    signal?.throwIfAborted();
    const commits = commitsByNode[left]!;
    if (commits.length < config.minJoint) continue;
    const peers = new Map<number, number>();
    for (const commit of commits) {
      signal?.throwIfAborted();
      for (const right of nodesByCommit[commit]!) {
        if (right <= left || commitsByNode[right]!.length < config.minJoint)
          continue;
        peers.set(right, (peers.get(right) ?? 0) + 1);
      }
    }
    for (const [right, joint] of peers) {
      if (joint >= config.minJoint)
        edges.push({ first: nodes[left]!.id, second: nodes[right]!.id, joint });
    }
  }
  const relatedNodes: DashboardRelatedNode[] = nodes.map((node, index) => ({
    ...node,
    touches: commitsByNode[index]!.length,
  }));
  edges.sort(
    (a, b) =>
      compare(a.first ?? "", b.first ?? "") ||
      compare(a.second ?? "", b.second ?? ""),
  );
  return { nodes: relatedNodes, edges };
}

export function buildDashboardSignals(
  inputs: SharedAnalysisInputs,
  membership: ModuleMembership,
  config: IntelligenceConfig,
  signal?: AbortSignal,
): DashboardSignals {
  signal?.throwIfAborted();
  const groups = groupsFor(membership);
  const groupByPath = new Map<string, number>();
  groups.forEach((group, index) =>
    group.files.forEach((path) => groupByPath.set(path, index)),
  );
  const paths = [...inputs.paths].sort(compare);
  const fileByPath = new Map(paths.map((path, index) => [path, index]));
  const touch = normalizeEvents(inputs.events.touch, signal);
  const cochange = normalizeEvents(inputs.events.cochange, signal);
  const ownership = ownershipRows(inputs, groups, touch, groupByPath, signal);
  const activity = activityRows(
    inputs,
    touch,
    groups,
    groupByPath,
    config.driftWindowMs,
    signal,
  );
  const files = relationships(
    cochange,
    paths.map((path) => ({ id: path, name: path })),
    fileByPath,
    config,
    signal,
  );
  const modules = relationships(
    cochange,
    groups.map(({ id, name }) => ({ id, name })),
    groupByPath,
    config,
    signal,
  );
  signal?.throwIfAborted();
  return {
    version: 1,
    anchor: { ...inputs.anchor },
    activityWindowMs: config.driftWindowMs,
    minimumJoint: config.minJoint,
    maxCommitFiles: config.maxCommitFiles,
    coverage: {
      selectedFiles: paths.length,
      events: { ...inputs.events.coverage },
      ownership: {
        ...inputs.ownership.coverage,
        missingFiles: [...inputs.ownership.coverage.missingFiles],
      },
    },
    ownership,
    activity,
    related: { files, modules },
  };
}
