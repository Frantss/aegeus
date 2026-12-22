import {
  UNASSIGNED_MODULE_NAME,
  UNKNOWN_OWNER,
  UNKNOWN_OWNER_KEY,
  createInsightReport,
  type ChangeEvent,
  type InsightContext,
  type InsightDimension,
  type InsightReport,
  type ModuleMembership,
  type OwnerIdentity,
  type OwnershipInputs,
} from "./contracts";

const THRESHOLD_EPSILON = 1e-12;
const EMAIL_PATTERN =
  /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?/g;

export type ModuleRef = {
  readonly id: string;
  readonly name: string;
  readonly unassigned: boolean;
};

export type ModuleCouplingItem = {
  readonly source: ModuleRef;
  readonly target: ModuleRef;
  readonly joint: number;
  readonly sourceTouches: number;
  readonly targetTouches: number;
  readonly confidence: number;
  readonly reverseConfidence: number;
  readonly asymmetry: number;
};

export type CouplingWindowStats = {
  readonly touches: number;
  readonly joint: number;
  readonly confidence: number | null;
};

export type CouplingEvolutionItem = {
  readonly source: ModuleRef;
  readonly target: ModuleRef;
  readonly recent: CouplingWindowStats;
  readonly prior: CouplingWindowStats;
  readonly totalJoint: number;
  readonly deltaConfidence: number | null;
  readonly flagged: boolean;
};

export type FileChangeAmplificationItem = {
  readonly kind: "file";
  readonly path: string;
  readonly touches: number;
  readonly amplification: number;
  readonly median: number;
  readonly excludedTouches: number;
};

export type ModuleChangeAmplificationItem = {
  readonly kind: "module";
  readonly module: ModuleRef;
  readonly touches: number;
  readonly amplification: number;
  readonly median: number;
  readonly excludedTouches: number;
};

export type ChangeAmplificationItem =
  FileChangeAmplificationItem | ModuleChangeAmplificationItem;

export type RelatedFileItem = {
  readonly path: string;
  readonly joint: number;
  readonly confidence: number;
  readonly reverseConfidence: number;
  readonly jaccard: number;
  readonly presentAtAnchor: boolean;
};

export type UnexpectedOmissionItem = {
  readonly path: string;
  readonly seed: string;
  readonly joint: number;
  readonly confidence: number;
  readonly jaccard: number;
  readonly flagged: boolean;
};

export type ReviewerSuggestionItem = {
  readonly author: string;
  readonly reviewerScore: number;
  readonly ownerScore: number | null;
  readonly activityScore: number | null;
  readonly touchedFiles: readonly string[];
};

type NormalizedEvent = {
  readonly commit: string;
  readonly committedAt: number;
  readonly ageMs: number;
  readonly author: OwnerIdentity;
  readonly isMerge: boolean;
  readonly paths: readonly string[];
};

type GroupCommit = {
  readonly commit: string;
  readonly committedAt: number;
  readonly ageMs: number;
  readonly author: OwnerIdentity;
  readonly groups: readonly number[];
};

type GroupIndex = {
  readonly commits: readonly GroupCommit[];
  readonly refs: readonly ModuleRef[];
  readonly excludedTouchCommits: readonly {
    readonly commit: string;
    readonly groups: readonly number[];
  }[];
};

type ContextIndex = {
  readonly cochangeCommits: readonly NormalizedEvent[];
  readonly currentPaths: ReadonlySet<string>;
  readonly excludedTouchCommits: readonly {
    readonly commit: string;
    readonly paths: readonly string[];
  }[];
  readonly excludedPathTouches: ReadonlyMap<string, number>;
  pathTouches?: ReadonlyMap<string, number>;
  groupIndex?: GroupIndex;
};

const UNASSIGNED_MODULE_REF: ModuleRef = Object.freeze({
  id: UNASSIGNED_MODULE_NAME,
  name: UNASSIGNED_MODULE_NAME,
  unassigned: true,
});

const contextIndexes = new WeakMap<InsightContext, ContextIndex>();
const membershipPathMaps = new WeakMap<
  ModuleMembership,
  ReadonlyMap<string, ModuleRef>
>();

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareNumberDesc(left: number, right: number): number {
  return right - left;
}

function compareNullableNumberDesc(
  left: number | null,
  right: number | null,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return compareNumberDesc(left, right);
}

function compareModuleRefs(left: ModuleRef, right: ModuleRef): number {
  const idOrder = compareStrings(left.id, right.id);
  if (idOrder !== 0) return idOrder;
  const nameOrder = compareStrings(left.name, right.name);
  if (nameOrder !== 0) return nameOrder;
  return Number(left.unassigned) - Number(right.unassigned);
}

function normalizeEvents(
  events: readonly ChangeEvent[],
  anchorMs: number,
): readonly NormalizedEvent[] {
  const byCommit = new Map<
    string,
    {
      readonly commit: string;
      readonly committedAt: number;
      readonly author: OwnerIdentity;
      isMerge: boolean;
      readonly paths: Set<string>;
    }
  >();
  for (const event of events) {
    const existing = byCommit.get(event.commit);
    if (existing !== undefined) {
      existing.isMerge = existing.isMerge || event.isMerge;
      for (const path of event.paths) existing.paths.add(path);
      continue;
    }
    byCommit.set(event.commit, {
      commit: event.commit,
      committedAt: event.committedAt,
      author: event.author,
      isMerge: event.isMerge,
      paths: new Set(event.paths),
    });
  }
  const normalized: NormalizedEvent[] = [];
  for (const entry of byCommit.values()) {
    normalized.push({
      commit: entry.commit,
      committedAt: entry.committedAt,
      ageMs: Math.max(0, anchorMs - entry.committedAt),
      author: entry.author,
      isMerge: entry.isMerge,
      paths: [...entry.paths].sort(compareStrings),
    });
  }
  return normalized;
}

function buildContextIndex(context: InsightContext): ContextIndex {
  const anchorMs = context.inputs.anchor.committedAt;
  const config = context.config;
  const touchEvents = normalizeEvents(context.inputs.events.touch, anchorMs);
  const cochangeCommits = normalizeEvents(
    context.inputs.events.cochange,
    anchorMs,
  ).filter(
    (event) =>
      !event.isMerge &&
      event.paths.length > 0 &&
      event.paths.length <= config.maxCommitFiles,
  );

  const excludedTouchCommits: { commit: string; paths: readonly string[] }[] =
    [];
  const excludedPathTouches = new Map<string, number>();
  for (const event of touchEvents) {
    if (!event.isMerge && event.paths.length <= config.maxCommitFiles) {
      continue;
    }
    excludedTouchCommits.push({
      commit: event.commit,
      paths: event.paths,
    });
    for (const path of event.paths) {
      excludedPathTouches.set(path, (excludedPathTouches.get(path) ?? 0) + 1);
    }
  }

  return {
    cochangeCommits,
    currentPaths: new Set(context.inputs.paths),
    excludedTouchCommits,
    excludedPathTouches,
  };
}

function pathTouchesFor(index: ContextIndex): ReadonlyMap<string, number> {
  if (index.pathTouches !== undefined) return index.pathTouches;
  const pathTouches = new Map<string, number>();
  for (const event of index.cochangeCommits) {
    for (const path of event.paths) {
      pathTouches.set(path, (pathTouches.get(path) ?? 0) + 1);
    }
  }
  index.pathTouches = pathTouches;
  return pathTouches;
}

function indexFor(context: InsightContext): ContextIndex {
  const existing = contextIndexes.get(context);
  if (existing !== undefined) return existing;
  const index = buildContextIndex(context);
  contextIndexes.set(context, index);
  return index;
}

function pathModuleMap(
  membership: ModuleMembership,
): ReadonlyMap<string, ModuleRef> {
  const existing = membershipPathMaps.get(membership);
  if (existing !== undefined) return existing;
  const paths = new Map<string, ModuleRef>();
  for (const module of membership.modules) {
    const ref: ModuleRef = Object.freeze({
      id: module.id,
      name: module.name,
      unassigned: false,
    });
    for (const path of module.files) {
      if (!paths.has(path)) paths.set(path, ref);
    }
  }
  for (const path of membership.unassigned) {
    if (!paths.has(path)) paths.set(path, UNASSIGNED_MODULE_REF);
  }
  membershipPathMaps.set(membership, paths);
  return paths;
}

function moduleRefKey(ref: ModuleRef): string {
  return ref.unassigned ? "\0u" : `\0m${ref.id}`;
}

function groupIndexFor(
  context: InsightContext,
  index: ContextIndex,
): GroupIndex {
  if (index.groupIndex !== undefined) return index.groupIndex;
  const refs: ModuleRef[] = [];
  const indicesByKey = new Map<string, number>();
  const register = (ref: ModuleRef): number => {
    const key = moduleRefKey(ref);
    const existing = indicesByKey.get(key);
    if (existing !== undefined) return existing;
    const id = refs.length;
    refs.push(ref);
    indicesByKey.set(key, id);
    return id;
  };
  const pathMap = pathModuleMap(context.modules);
  const resolveGroups = (paths: readonly string[]): readonly number[] => {
    const groups = new Set<number>();
    for (const path of paths) {
      const ref = pathMap.get(path);
      if (ref !== undefined) groups.add(register(ref));
    }
    return [...groups].sort((left, right) => left - right);
  };
  const commits = index.cochangeCommits.map((event) => ({
    commit: event.commit,
    committedAt: event.committedAt,
    ageMs: event.ageMs,
    author: event.author,
    groups: resolveGroups(event.paths),
  }));
  const excludedTouchCommits = index.excludedTouchCommits.map((event) => ({
    commit: event.commit,
    groups: resolveGroups(event.paths),
  }));
  const groupIndex: GroupIndex = {
    commits,
    refs,
    excludedTouchCommits,
  };
  index.groupIndex = groupIndex;
  return groupIndex;
}

function groupPairKey(left: number, right: number): string {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

function splitGroupPairKey(key: string): readonly [number, number] {
  const separator = key.indexOf(":");
  return [Number(key.slice(0, separator)), Number(key.slice(separator + 1))];
}

function incrementGroupWindow(
  ids: readonly number[],
  touches: number[],
  joints: Map<string, number>,
): void {
  for (const id of ids) touches[id] = (touches[id] ?? 0) + 1;
  for (let left = 0; left < ids.length; left += 1) {
    for (let right = left + 1; right < ids.length; right += 1) {
      const key = groupPairKey(ids[left]!, ids[right]!);
      joints.set(key, (joints.get(key) ?? 0) + 1);
    }
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function recencyWeight(ageMs: number, halfLifeMs: number): number {
  if (halfLifeMs <= 0) return ageMs === 0 ? 1 : 0;
  return 2 ** (-ageMs / halfLifeMs);
}

function safeDisplayName(identity: OwnerIdentity | undefined): string {
  const displayName = identity?.displayName?.trim() ?? "";
  const redacted = displayName.replace(EMAIL_PATTERN, "<redacted>").trim();
  return redacted.length > 0 ? redacted : UNKNOWN_OWNER.displayName;
}

export function moduleCoupling(
  context: InsightContext,
): InsightReport<ModuleCouplingItem> {
  const index = indexFor(context);
  const groups = groupIndexFor(context, index);
  const touches = new Array<number>(groups.refs.length).fill(0);
  const joints = new Map<string, number>();
  for (const commit of groups.commits) {
    incrementGroupWindow(commit.groups, touches, joints);
  }
  const items: ModuleCouplingItem[] = [];
  for (const [key, joint] of joints) {
    if (joint < context.config.minJoint) continue;
    const [left, right] = splitGroupPairKey(key);
    const leftTouches = touches[left]!;
    const rightTouches = touches[right]!;
    const leftToRight = joint / leftTouches;
    const rightToLeft = joint / rightTouches;
    const asymmetry = Math.abs(leftToRight - rightToLeft);
    items.push({
      source: groups.refs[left]!,
      target: groups.refs[right]!,
      joint,
      sourceTouches: leftTouches,
      targetTouches: rightTouches,
      confidence: leftToRight,
      reverseConfidence: rightToLeft,
      asymmetry,
    });
    items.push({
      source: groups.refs[right]!,
      target: groups.refs[left]!,
      joint,
      sourceTouches: rightTouches,
      targetTouches: leftTouches,
      confidence: rightToLeft,
      reverseConfidence: leftToRight,
      asymmetry,
    });
  }
  items.sort(
    (left, right) =>
      compareNumberDesc(left.confidence, right.confidence) ||
      compareNumberDesc(left.joint, right.joint) ||
      compareModuleRefs(left.source, right.source) ||
      compareModuleRefs(left.target, right.target),
  );
  return createInsightReport("module-coupling", context, items);
}

export function couplingEvolution(
  context: InsightContext,
): InsightReport<CouplingEvolutionItem> {
  const index = indexFor(context);
  const groups = groupIndexFor(context, index);
  const driftWindowMs = context.config.driftWindowMs;
  const recentTouches = new Array<number>(groups.refs.length).fill(0);
  const priorTouches = new Array<number>(groups.refs.length).fill(0);
  const recentJoints = new Map<string, number>();
  const priorJoints = new Map<string, number>();
  for (const commit of groups.commits) {
    if (commit.ageMs <= driftWindowMs) {
      incrementGroupWindow(commit.groups, recentTouches, recentJoints);
      continue;
    }
    if (commit.ageMs < driftWindowMs * 2) {
      incrementGroupWindow(commit.groups, priorTouches, priorJoints);
    }
  }
  const pairKeys = new Set<string>([
    ...recentJoints.keys(),
    ...priorJoints.keys(),
  ]);
  const items: CouplingEvolutionItem[] = [];
  for (const key of pairKeys) {
    const recentJoint = recentJoints.get(key) ?? 0;
    const priorJoint = priorJoints.get(key) ?? 0;
    const totalJoint = recentJoint + priorJoint;
    if (totalJoint < context.config.minJoint) continue;
    const [left, right] = splitGroupPairKey(key);
    for (const [source, target] of [
      [left, right],
      [right, left],
    ] as const) {
      const recentSourceTouches = recentTouches[source] ?? 0;
      const priorSourceTouches = priorTouches[source] ?? 0;
      const recentConfidence =
        recentSourceTouches > 0 ? recentJoint / recentSourceTouches : null;
      const priorConfidence =
        priorSourceTouches > 0 ? priorJoint / priorSourceTouches : null;
      const deltaConfidence =
        recentConfidence !== null && priorConfidence !== null
          ? recentConfidence - priorConfidence
          : null;
      const flagged =
        deltaConfidence !== null &&
        Math.abs(deltaConfidence) >=
          context.config.minCouplingDelta - THRESHOLD_EPSILON;
      items.push({
        source: groups.refs[source]!,
        target: groups.refs[target]!,
        recent: {
          touches: recentSourceTouches,
          joint: recentJoint,
          confidence: recentConfidence,
        },
        prior: {
          touches: priorSourceTouches,
          joint: priorJoint,
          confidence: priorConfidence,
        },
        totalJoint,
        deltaConfidence,
        flagged,
      });
    }
  }
  items.sort((left, right) => {
    const deltaOrder = compareNullableNumberDesc(
      left.deltaConfidence === null ? null : Math.abs(left.deltaConfidence),
      right.deltaConfidence === null ? null : Math.abs(right.deltaConfidence),
    );
    if (deltaOrder !== 0) return deltaOrder;
    return (
      compareNumberDesc(left.totalJoint, right.totalJoint) ||
      compareModuleRefs(left.source, right.source) ||
      compareModuleRefs(left.target, right.target)
    );
  });
  return createInsightReport("coupling-evolution", context, items);
}

export function changeAmplification(
  context: InsightContext,
  by?: "file",
): InsightReport<FileChangeAmplificationItem>;
export function changeAmplification(
  context: InsightContext,
  by: "module",
): InsightReport<ModuleChangeAmplificationItem>;
export function changeAmplification(
  context: InsightContext,
  by: InsightDimension,
): InsightReport<ChangeAmplificationItem>;
export function changeAmplification(
  context: InsightContext,
  by: InsightDimension = "file",
): InsightReport<ChangeAmplificationItem> {
  const index = indexFor(context);
  const minTouches = context.config.minJoint;
  if (by === "file") {
    const accumulators = new Map<string, { total: number; values: number[] }>();
    for (const commit of index.cochangeCommits) {
      const breadth = commit.paths.length;
      for (const path of commit.paths) {
        if (!index.currentPaths.has(path)) continue;
        let accumulator = accumulators.get(path);
        if (accumulator === undefined) {
          accumulator = { total: 0, values: [] };
          accumulators.set(path, accumulator);
        }
        accumulator.total += breadth;
        accumulator.values.push(breadth);
      }
    }
    const items: FileChangeAmplificationItem[] = [];
    for (const [path, accumulator] of accumulators) {
      const touches = accumulator.values.length;
      if (touches < minTouches) continue;
      items.push({
        kind: "file",
        path,
        touches,
        amplification: accumulator.total / touches,
        median: median(accumulator.values),
        excludedTouches: index.excludedPathTouches.get(path) ?? 0,
      });
    }
    items.sort(
      (left, right) =>
        compareNumberDesc(left.amplification, right.amplification) ||
        compareNumberDesc(left.touches, right.touches) ||
        compareStrings(left.path, right.path),
    );
    return createInsightReport("change-amplification", context, items);
  }

  const groups = groupIndexFor(context, index);
  const accumulators = new Map<number, { total: number; values: number[] }>();
  for (const commit of groups.commits) {
    const breadth = commit.groups.length;
    for (const id of commit.groups) {
      let accumulator = accumulators.get(id);
      if (accumulator === undefined) {
        accumulator = { total: 0, values: [] };
        accumulators.set(id, accumulator);
      }
      accumulator.total += breadth;
      accumulator.values.push(breadth);
    }
  }
  const excludedCounts = new Map<number, number>();
  for (const commit of groups.excludedTouchCommits) {
    for (const id of commit.groups) {
      excludedCounts.set(id, (excludedCounts.get(id) ?? 0) + 1);
    }
  }
  const items: ModuleChangeAmplificationItem[] = [];
  for (const [id, accumulator] of accumulators) {
    const touches = accumulator.values.length;
    if (touches < minTouches) continue;
    items.push({
      kind: "module",
      module: groups.refs[id]!,
      touches,
      amplification: accumulator.total / touches,
      median: median(accumulator.values),
      excludedTouches: excludedCounts.get(id) ?? 0,
    });
  }
  items.sort(
    (left, right) =>
      compareNumberDesc(left.amplification, right.amplification) ||
      compareNumberDesc(left.touches, right.touches) ||
      compareModuleRefs(left.module, right.module),
  );
  return createInsightReport("change-amplification", context, items);
}

export function relatedFiles(
  context: InsightContext,
  path: string,
): InsightReport<RelatedFileItem> {
  const index = indexFor(context);
  const pathTouches = pathTouchesFor(index);
  const sourceTouches = pathTouches.get(path) ?? 0;
  if (sourceTouches === 0) {
    return createInsightReport("related-files", context, []);
  }
  const jointByCandidate = new Map<string, number>();
  for (const event of index.cochangeCommits) {
    if (!event.paths.includes(path)) continue;
    for (const candidate of event.paths) {
      if (candidate === path) continue;
      jointByCandidate.set(
        candidate,
        (jointByCandidate.get(candidate) ?? 0) + 1,
      );
    }
  }
  const minJoint = context.config.minJoint;
  const items: RelatedFileItem[] = [];
  for (const [candidate, joint] of jointByCandidate) {
    if (joint < minJoint) continue;
    const targetTouches = pathTouches.get(candidate);
    if (targetTouches === undefined) continue;
    items.push({
      path: candidate,
      joint,
      confidence: joint / sourceTouches,
      reverseConfidence: joint / targetTouches,
      jaccard: joint / (sourceTouches + targetTouches - joint),
      presentAtAnchor: index.currentPaths.has(candidate),
    });
  }
  items.sort(
    (left, right) =>
      compareNumberDesc(left.confidence, right.confidence) ||
      compareNumberDesc(left.joint, right.joint) ||
      compareStrings(left.path, right.path),
  );
  return createInsightReport("related-files", context, items);
}

export function unexpectedOmissions(
  context: InsightContext,
  changed: readonly string[],
  target: ReadonlySet<string>,
): InsightReport<UnexpectedOmissionItem> {
  const index = indexFor(context);
  const changedSet = new Set(changed);
  if (changedSet.size === 0 || target.size === 0) {
    return createInsightReport("unexpected-omissions", context, []);
  }
  const eligibleTargets = new Set<string>();
  for (const path of target) {
    if (!changedSet.has(path)) eligibleTargets.add(path);
  }
  if (eligibleTargets.size === 0) {
    return createInsightReport("unexpected-omissions", context, []);
  }
  const pathTouches = pathTouchesFor(index);
  const jointsByCandidate = new Map<string, Map<string, number>>();
  for (const event of index.cochangeCommits) {
    const seeds = event.paths.filter((path) => changedSet.has(path));
    if (seeds.length === 0) continue;
    const candidates = event.paths.filter((path) => eligibleTargets.has(path));
    if (candidates.length === 0) continue;
    for (const seed of seeds) {
      for (const candidate of candidates) {
        if (seed === candidate) continue;
        let seedJoints = jointsByCandidate.get(candidate);
        if (seedJoints === undefined) {
          seedJoints = new Map();
          jointsByCandidate.set(candidate, seedJoints);
        }
        seedJoints.set(seed, (seedJoints.get(seed) ?? 0) + 1);
      }
    }
  }
  type OmissionCandidate = {
    readonly seed: string;
    readonly joint: number;
    readonly confidence: number;
    readonly jaccard: number;
  };
  const bestByCandidate = new Map<string, OmissionCandidate>();
  const minJoint = context.config.minJoint;
  for (const [candidate, seedJoints] of jointsByCandidate) {
    const candidateTouches = pathTouches.get(candidate);
    if (candidateTouches === undefined) continue;
    for (const [seed, joint] of seedJoints) {
      if (joint < minJoint) continue;
      const seedTouches = pathTouches.get(seed);
      if (seedTouches === undefined) continue;
      const confidence = joint / seedTouches;
      const jaccard = joint / (seedTouches + candidateTouches - joint);
      const existing = bestByCandidate.get(candidate);
      if (
        existing !== undefined &&
        (confidence < existing.confidence ||
          (confidence === existing.confidence && joint < existing.joint) ||
          (confidence === existing.confidence &&
            joint === existing.joint &&
            seed > existing.seed))
      ) {
        continue;
      }
      bestByCandidate.set(candidate, { seed, joint, confidence, jaccard });
    }
  }
  const items: UnexpectedOmissionItem[] = [];
  for (const [candidate, entry] of bestByCandidate) {
    items.push({
      path: candidate,
      seed: entry.seed,
      joint: entry.joint,
      confidence: entry.confidence,
      jaccard: entry.jaccard,
      flagged:
        entry.confidence >=
        context.config.minOmissionConfidence - THRESHOLD_EPSILON,
    });
  }
  items.sort(
    (left, right) =>
      compareNumberDesc(left.confidence, right.confidence) ||
      compareNumberDesc(left.joint, right.joint) ||
      compareStrings(left.path, right.path),
  );
  return createInsightReport("unexpected-omissions", context, items);
}

export function reviewerSuggestions(
  context: InsightContext,
  changed: readonly string[],
): InsightReport<ReviewerSuggestionItem> {
  const index = indexFor(context);
  const changedSet = new Set(changed);
  if (changedSet.size === 0) {
    return createInsightReport("reviewer-suggestions", context, []);
  }

  const ownership = context.inputs.ownership as OwnershipInputs & {
    readonly status?: "collected" | "skipped";
  };
  const collectedOwnership =
    ownership.status === "skipped" ? undefined : ownership;
  const ownerLines = new Map<string, number>();
  let totalLines = 0;
  if (collectedOwnership !== undefined) {
    for (const path of changedSet) {
      const lines = collectedOwnership.linesByFile.get(path);
      if (lines === undefined) continue;
      let pathLines = 0;
      for (const [ownerKey, count] of lines) {
        if (!(count > 0)) continue;
        pathLines += count;
        ownerLines.set(ownerKey, (ownerLines.get(ownerKey) ?? 0) + count);
      }
      totalLines += pathLines;
    }
  }

  const activityWeightByAuthor = new Map<string, number>();
  const touchedFilesByAuthor = new Map<string, Set<string>>();
  const activityIdentityByAuthor = new Map<string, OwnerIdentity>();
  let totalActivityWeight = 0;
  for (const commit of index.cochangeCommits) {
    let changedPathCount = 0;
    for (const path of commit.paths) {
      if (changedSet.has(path)) changedPathCount += 1;
    }
    if (changedPathCount === 0) continue;
    const weight = recencyWeight(commit.ageMs, context.config.halfLifeMs);
    if (!(weight > 0)) continue;
    totalActivityWeight += weight * changedPathCount;
    const authorKey = commit.author.key;
    activityWeightByAuthor.set(
      authorKey,
      (activityWeightByAuthor.get(authorKey) ?? 0) + weight * changedPathCount,
    );
    let touched = touchedFilesByAuthor.get(authorKey);
    if (touched === undefined) {
      touched = new Set();
      touchedFilesByAuthor.set(authorKey, touched);
    }
    for (const path of commit.paths) {
      if (changedSet.has(path)) touched.add(path);
    }
    if (!activityIdentityByAuthor.has(authorKey)) {
      activityIdentityByAuthor.set(authorKey, commit.author);
    }
  }

  const authorKeys = new Set<string>([
    ...ownerLines.keys(),
    ...activityWeightByAuthor.keys(),
  ]);
  const rows: { key: string; item: ReviewerSuggestionItem }[] = [];
  for (const authorKey of authorKeys) {
    if (authorKey === UNKNOWN_OWNER_KEY) continue;
    const ownerScore =
      totalLines > 0 ? (ownerLines.get(authorKey) ?? 0) / totalLines : null;
    const activityScore =
      totalActivityWeight > 0
        ? (activityWeightByAuthor.get(authorKey) ?? 0) / totalActivityWeight
        : null;
    if (ownerScore === null && activityScore === null) continue;
    const reviewerScore =
      ownerScore !== null && activityScore !== null
        ? (ownerScore + activityScore) / 2
        : (ownerScore ?? activityScore)!;
    const identity =
      collectedOwnership?.owners.get(authorKey) ??
      activityIdentityByAuthor.get(authorKey);
    const touchedFiles = [...(touchedFilesByAuthor.get(authorKey) ?? [])].sort(
      compareStrings,
    );
    rows.push({
      key: authorKey,
      item: {
        author: safeDisplayName(identity),
        reviewerScore,
        ownerScore,
        activityScore,
        touchedFiles,
      },
    });
  }
  rows.sort(
    (left, right) =>
      compareNumberDesc(left.item.reviewerScore, right.item.reviewerScore) ||
      compareNullableNumberDesc(left.item.ownerScore, right.item.ownerScore) ||
      compareStrings(left.key, right.key),
  );
  return createInsightReport(
    "reviewer-suggestions",
    context,
    rows.map((row) => row.item),
  );
}
