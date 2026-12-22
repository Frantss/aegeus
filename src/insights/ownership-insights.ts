import {
  UNASSIGNED_MODULE_NAME,
  UNKNOWN_OWNER_KEY,
  createInsightReport,
  type ChangeEvent,
  type InsightContext,
  type InsightReport,
  type ModuleId,
  type ModuleMembership,
  type OwnerIdentity,
} from "./contracts";

export type InsightGrouping = "file" | "module";

export type OwnershipTarget =
  | {
      readonly by: "file";
      readonly path: string;
      readonly moduleId: ModuleId | null;
      readonly moduleName: string;
    }
  | {
      readonly by: "module";
      readonly moduleId: ModuleId | null;
      readonly moduleName: string;
      readonly fileCount: number;
    };

export type OwnershipConcentrationItem = OwnershipTarget & {
  readonly ownerKey: string;
  readonly owner: string;
  readonly topOwnerLines: number;
  readonly share: number;
  readonly totalLines: number;
  readonly concentrated: boolean;
  readonly hasUnknown: boolean;
  readonly unknownLines: number;
};

export type RedundancyItem = OwnershipTarget & {
  readonly totalLines: number;
  readonly ownerCount: number;
  readonly coverage50: number;
  readonly coverage80: number;
  readonly coverage90: number;
  readonly hasUnknown: boolean;
  readonly unknownLines: number;
};

export type InactiveOwnershipItem = OwnershipTarget & {
  readonly totalLines: number;
  readonly repoInactiveLines: number;
  readonly repoInactiveShare: number;
  readonly groupInactiveLines: number;
  readonly groupInactiveShare: number;
  readonly hasUnknown: boolean;
  readonly unknownLines: number;
};

export type LastTouch = {
  readonly commit: string;
  readonly committedAt: number;
  readonly ageMs: number;
};

export type ActiveHotspotItem = {
  readonly path: string;
  readonly recencyWeight: number;
  readonly recentTouches90: number;
  readonly touchCount: number;
  readonly mergeTouches: number;
  readonly lastTouch: LastTouch;
};

export type HotspotTrend = "emerging" | "declining";

export type HotspotDriftItem = {
  readonly path: string;
  readonly recent180: number;
  readonly prior180: number;
  readonly delta: number;
  readonly trend: HotspotTrend;
  readonly recencyWeight: number;
};

export type MaintenanceExposureItem = {
  readonly path: string;
  readonly ownerKey: string;
  readonly owner: string;
  readonly topOwnerLines: number;
  readonly share: number;
  readonly totalLines: number;
  readonly recencyWeight: number;
  readonly recentTouches90: number;
  readonly exposure: number;
  readonly hasUnknown: boolean;
  readonly unknownLines: number;
};

type ResolvedOwner = {
  readonly key: string;
  readonly publicKey: string;
  readonly displayName: string;
  readonly unknown: boolean;
};

type OwnerResolver = {
  resolve(rawKey: string): ResolvedOwner;
};

type GroupRef = {
  readonly key: string;
  readonly moduleId: ModuleId | null;
  readonly moduleName: string;
};

type GroupIndex = {
  readonly unassigned: GroupRef;
  readonly refForSelected: (path: string) => GroupRef;
  readonly refForKnown: (path: string) => GroupRef | undefined;
};

type OwnerLineEntry = {
  readonly owner: ResolvedOwner;
  lines: number;
};

type FileOwnership = {
  readonly path: string;
  readonly group: GroupRef;
  readonly totalLines: number;
  readonly byOwner: Map<string, OwnerLineEntry>;
};

type AggregatedOwnership = {
  readonly group: GroupRef;
  readonly files: string[];
  totalLines: number;
  readonly byOwner: Map<string, OwnerLineEntry>;
};

type NormalizedTouch = {
  readonly commit: string;
  readonly committedAt: number;
  readonly ageMs: number;
  readonly authorKey: string;
  readonly isMerge: boolean;
  readonly paths: readonly string[];
  readonly pathSet: ReadonlySet<string>;
};

const GROUP_KEY_PREFIX = "module:";
const UNASSIGNED_GROUP_KEY = "unassigned";
const EPSILON = 1e-12;
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareGroupRefs(left: GroupRef, right: GroupRef): number {
  if (left.moduleId === null || right.moduleId === null) {
    if (left.moduleId !== right.moduleId)
      return left.moduleId === null ? 1 : -1;
  } else {
    const byId = compareStrings(left.moduleId, right.moduleId);
    if (byId !== 0) return byId;
  }
  return compareStrings(left.moduleName, right.moduleName);
}

function compareTargets(left: OwnershipTarget, right: OwnershipTarget): number {
  if (left.by === "file" && right.by === "file") {
    return compareStrings(left.path, right.path);
  }
  if (left.by === "module" && right.by === "module") {
    return compareGroupRefs(
      {
        key:
          left.moduleId === null
            ? UNASSIGNED_GROUP_KEY
            : `${GROUP_KEY_PREFIX}${left.moduleId}`,
        moduleId: left.moduleId,
        moduleName: left.moduleName,
      },
      {
        key:
          right.moduleId === null
            ? UNASSIGNED_GROUP_KEY
            : `${GROUP_KEY_PREFIX}${right.moduleId}`,
        moduleId: right.moduleId,
        moduleName: right.moduleName,
      },
    );
  }
  return compareStrings(left.by, right.by);
}

function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return "<redacted>";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.slice(0, 1);
  return `${visible}***@${domain}`;
}

function redactEmails(value: string): string {
  EMAIL_PATTERN.lastIndex = 0;
  return value.replace(EMAIL_PATTERN, (match) => maskEmail(match));
}

function sanitizeDisplayName(rawName: string): string {
  return redactEmails(rawName.trim().replace(/\s+/g, " "));
}

function normalizeOwnerKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length === 0) return UNKNOWN_OWNER_KEY;
  if (trimmed.includes("@")) return trimmed.toLowerCase();
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}

function createOwnerResolver(context: InsightContext): OwnerResolver {
  const rawLineTotals = new Map<string, number>();
  for (const fileLines of context.inputs.ownership.linesByFile.values()) {
    for (const [rawKey, count] of fileLines) {
      if (!Number.isFinite(count) || count <= 0) continue;
      rawLineTotals.set(rawKey, (rawLineTotals.get(rawKey) ?? 0) + count);
    }
  }

  const candidates = new Map<
    string,
    {
      readonly identity: OwnerIdentity;
      readonly score: number;
      readonly mapKey: string;
    }[]
  >();
  for (const [mapKey, identity] of context.inputs.ownership.owners) {
    if (identity.key.trim().length === 0) continue;
    const canonical = normalizeOwnerKey(identity.key);
    if (canonical === UNKNOWN_OWNER_KEY) continue;
    const score =
      (rawLineTotals.get(mapKey) ?? 0) +
      (identity.key === mapKey ? 0 : (rawLineTotals.get(identity.key) ?? 0));
    const list = candidates.get(canonical) ?? [];
    list.push({ identity, score, mapKey });
    candidates.set(canonical, list);
  }

  const resolvedByKey = new Map<string, ResolvedOwner>();
  for (const [canonical, list] of candidates) {
    const best = [...list].sort((left, right) => {
      if (left.score !== right.score) return right.score - left.score;
      const leftName = sanitizeDisplayName(left.identity.displayName);
      const rightName = sanitizeDisplayName(right.identity.displayName);
      return (
        compareStrings(leftName, rightName) ||
        compareStrings(left.mapKey, right.mapKey)
      );
    })[0]!;
    const sanitized = sanitizeDisplayName(best.identity.displayName);
    const fallback = canonical.includes("@") ? maskEmail(canonical) : canonical;
    const displayName = sanitized.length > 0 ? sanitized : fallback;
    const publicKey = canonical.includes("@")
      ? maskEmail(canonical)
      : canonical;
    resolvedByKey.set(canonical, {
      key: canonical,
      publicKey,
      displayName,
      unknown: false,
    });
  }

  const unknownOwner: ResolvedOwner = {
    key: UNKNOWN_OWNER_KEY,
    publicKey: UNKNOWN_OWNER_KEY,
    displayName: "Unknown",
    unknown: true,
  };

  return {
    resolve(rawKey: string): ResolvedOwner {
      const canonical = normalizeOwnerKey(rawKey);
      if (canonical === UNKNOWN_OWNER_KEY) return unknownOwner;
      return resolvedByKey.get(canonical) ?? unknownOwner;
    },
  };
}

function createGroupIndex(membership: ModuleMembership): GroupIndex {
  const unassigned: GroupRef = {
    key: UNASSIGNED_GROUP_KEY,
    moduleId: null,
    moduleName: UNASSIGNED_MODULE_NAME,
  };
  const byPath = new Map<string, GroupRef>();
  for (const module of membership.modules) {
    const ref: GroupRef = {
      key: `${GROUP_KEY_PREFIX}${module.id}`,
      moduleId: module.id,
      moduleName: module.name,
    };
    for (const path of module.files) byPath.set(path, ref);
  }
  for (const path of membership.unassigned) byPath.set(path, unassigned);
  return {
    unassigned,
    refForSelected: (path) => byPath.get(path) ?? unassigned,
    refForKnown: (path) => byPath.get(path),
  };
}

function getSelectedPaths(context: InsightContext): readonly string[] {
  return [...new Set(context.inputs.paths)].sort(compareStrings);
}

function collectFileOwnerships(
  context: InsightContext,
  resolver: OwnerResolver,
  groups: GroupIndex,
): Map<string, FileOwnership> {
  const result = new Map<string, FileOwnership>();
  for (const path of getSelectedPaths(context)) {
    const fileLines = context.inputs.ownership.linesByFile.get(path);
    if (fileLines === undefined) continue;
    const byOwner = new Map<string, OwnerLineEntry>();
    let totalLines = 0;
    for (const [rawKey, count] of fileLines) {
      if (!Number.isFinite(count) || count <= 0) continue;
      const owner = resolver.resolve(rawKey);
      const existing = byOwner.get(owner.key);
      if (existing === undefined) {
        byOwner.set(owner.key, { owner, lines: count });
      } else {
        existing.lines += count;
      }
      totalLines += count;
    }
    if (totalLines <= 0) continue;
    result.set(path, {
      path,
      group: groups.refForSelected(path),
      totalLines,
      byOwner,
    });
  }
  return result;
}

function addOwnerLines(
  target: Map<string, OwnerLineEntry>,
  entry: OwnerLineEntry,
): void {
  const existing = target.get(entry.owner.key);
  if (existing === undefined) {
    target.set(entry.owner.key, {
      owner: entry.owner,
      lines: entry.lines,
    });
  } else {
    existing.lines += entry.lines;
  }
}

function aggregateOwnership(
  files: Iterable<FileOwnership>,
): readonly AggregatedOwnership[] {
  const aggregated = new Map<string, AggregatedOwnership>();
  for (const file of files) {
    let group = aggregated.get(file.group.key);
    if (group === undefined) {
      group = {
        group: file.group,
        files: [],
        totalLines: 0,
        byOwner: new Map(),
      };
      aggregated.set(file.group.key, group);
    }
    group.files.push(file.path);
    group.totalLines += file.totalLines;
    for (const entry of file.byOwner.values())
      addOwnerLines(group.byOwner, entry);
  }
  return [...aggregated.values()]
    .map((group) => ({
      ...group,
      files: group.files.sort(compareStrings),
    }))
    .sort((left, right) => compareGroupRefs(left.group, right.group));
}

function sortedOwners(
  byOwner: ReadonlyMap<string, OwnerLineEntry>,
): readonly OwnerLineEntry[] {
  return [...byOwner.values()].sort(
    (left, right) =>
      right.lines - left.lines ||
      compareStrings(left.owner.key, right.owner.key),
  );
}

function sumUnknownLines(byOwner: ReadonlyMap<string, OwnerLineEntry>): number {
  let total = 0;
  for (const entry of byOwner.values()) {
    if (entry.owner.unknown) total += entry.lines;
  }
  return total;
}

function ratio(part: number, total: number): number {
  return total > 0 ? part / total : 0;
}

function meetsShare(share: number, threshold: number): boolean {
  return share + EPSILON >= threshold;
}

function coverageAt(
  owners: readonly OwnerLineEntry[],
  totalLines: number,
  threshold: number,
): number {
  let cumulative = 0;
  for (let index = 0; index < owners.length; index++) {
    cumulative += owners[index]!.lines;
    if (meetsShare(cumulative / totalLines, threshold)) return index + 1;
  }
  return owners.length;
}

function collectTouchEvents(
  context: InsightContext,
): readonly NormalizedTouch[] {
  const merged = new Map<
    string,
    { readonly event: ChangeEvent; readonly paths: Set<string> }
  >();
  for (const event of context.inputs.events.touch) {
    const existing = merged.get(event.commit);
    if (existing === undefined) {
      merged.set(event.commit, { event, paths: new Set(event.paths) });
    } else {
      for (const path of event.paths) existing.paths.add(path);
    }
  }
  const anchorTime = context.inputs.anchor.committedAt;
  return [...merged.entries()]
    .map(([commit, { event, paths }]) => ({
      commit,
      committedAt: event.committedAt,
      ageMs: Math.max(0, anchorTime - event.committedAt),
      authorKey: normalizeOwnerKey(event.author.key),
      isMerge: event.isMerge,
      paths: [...paths].sort(compareStrings),
      pathSet: paths,
    }))
    .sort((left, right) => compareStrings(left.commit, right.commit));
}

function groupTouchesByPath(
  touches: readonly NormalizedTouch[],
  selectedPaths: ReadonlySet<string>,
): ReadonlyMap<string, readonly NormalizedTouch[]> {
  const byPath = new Map<string, NormalizedTouch[]>();
  for (const touch of touches) {
    for (const path of touch.paths) {
      if (!selectedPaths.has(path)) continue;
      const list = byPath.get(path) ?? [];
      list.push(touch);
      byPath.set(path, list);
    }
  }
  return byPath;
}

function recencyWeight(
  touches: readonly NormalizedTouch[],
  halfLifeMs: number,
): number {
  let weight = 0;
  for (const touch of touches) {
    weight += Math.pow(2, -touch.ageMs / halfLifeMs);
  }
  return weight;
}

function recentTouchCount(
  touches: readonly NormalizedTouch[],
  windowMs: number,
): number {
  let count = 0;
  for (const touch of touches) {
    if (touch.ageMs <= windowMs) count++;
  }
  return count;
}

function latestTouch(touches: readonly NormalizedTouch[]): NormalizedTouch {
  let latest = touches[0]!;
  for (const touch of touches) {
    if (touch.committedAt > latest.committedAt) {
      latest = touch;
    } else if (
      touch.committedAt === latest.committedAt &&
      compareStrings(touch.commit, latest.commit) < 0
    ) {
      latest = touch;
    }
  }
  return latest;
}

function resolveGrouping(by: InsightGrouping | undefined): InsightGrouping {
  const grouping = by ?? "file";
  if (grouping !== "file" && grouping !== "module") {
    throw new RangeError(`Unsupported grouping: ${String(grouping)}`);
  }
  return grouping;
}

function resolveModuleKeysForTouches(
  anchorGroups: GroupIndex,
  touches: readonly NormalizedTouch[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const result = new Map<string, ReadonlySet<string>>();
  for (const touch of touches) {
    const groupKeys = new Set<string>();
    for (const path of touch.paths) {
      const ref = anchorGroups.refForKnown(path);
      if (ref !== undefined) groupKeys.add(ref.key);
    }
    result.set(touch.commit, groupKeys);
  }
  return result;
}

export function ownershipConcentration(
  context: InsightContext,
  by?: InsightGrouping,
): InsightReport<OwnershipConcentrationItem> {
  const grouping = resolveGrouping(by);
  const resolver = createOwnerResolver(context);
  const groups = createGroupIndex(context.modules);
  const files = collectFileOwnerships(context, resolver, groups);
  const items: OwnershipConcentrationItem[] = [];

  const pushItem = (
    target: OwnershipTarget,
    totalLines: number,
    byOwner: ReadonlyMap<string, OwnerLineEntry>,
  ): void => {
    const owners = sortedOwners(byOwner);
    const top = owners[0]!;
    const share = ratio(top.lines, totalLines);
    items.push({
      ...target,
      ownerKey: top.owner.publicKey,
      owner: top.owner.displayName,
      topOwnerLines: top.lines,
      share,
      totalLines,
      concentrated:
        totalLines >= context.config.minLines &&
        meetsShare(share, context.config.ownerThreshold),
      hasUnknown: sumUnknownLines(byOwner) > 0,
      unknownLines: sumUnknownLines(byOwner),
    });
  };

  if (grouping === "file") {
    for (const file of files.values()) {
      pushItem(
        {
          by: "file",
          path: file.path,
          moduleId: file.group.moduleId,
          moduleName: file.group.moduleName,
        },
        file.totalLines,
        file.byOwner,
      );
    }
  } else {
    for (const aggregate of aggregateOwnership(files.values())) {
      pushItem(
        {
          by: "module",
          moduleId: aggregate.group.moduleId,
          moduleName: aggregate.group.moduleName,
          fileCount: aggregate.files.length,
        },
        aggregate.totalLines,
        aggregate.byOwner,
      );
    }
  }

  items.sort((left, right) => {
    const byLines = right.topOwnerLines - left.topOwnerLines;
    if (byLines !== 0) return byLines;
    return compareTargets(left, right);
  });

  return createInsightReport("ownership-concentration", context, items);
}

export function redundancy(
  context: InsightContext,
  by?: InsightGrouping,
): InsightReport<RedundancyItem> {
  const grouping = resolveGrouping(by);
  const resolver = createOwnerResolver(context);
  const groups = createGroupIndex(context.modules);
  const files = collectFileOwnerships(context, resolver, groups);
  const items: RedundancyItem[] = [];

  const pushItem = (
    target: OwnershipTarget,
    totalLines: number,
    byOwner: ReadonlyMap<string, OwnerLineEntry>,
  ): void => {
    if (totalLines < context.config.minLines) return;
    const owners = sortedOwners(byOwner);
    const unknownLines = sumUnknownLines(byOwner);
    items.push({
      ...target,
      totalLines,
      ownerCount: owners.length,
      coverage50: coverageAt(owners, totalLines, 0.5),
      coverage80: coverageAt(owners, totalLines, 0.8),
      coverage90: coverageAt(owners, totalLines, 0.9),
      hasUnknown: unknownLines > 0,
      unknownLines,
    });
  };

  if (grouping === "file") {
    for (const file of files.values()) {
      pushItem(
        {
          by: "file",
          path: file.path,
          moduleId: file.group.moduleId,
          moduleName: file.group.moduleName,
        },
        file.totalLines,
        file.byOwner,
      );
    }
  } else {
    for (const aggregate of aggregateOwnership(files.values())) {
      pushItem(
        {
          by: "module",
          moduleId: aggregate.group.moduleId,
          moduleName: aggregate.group.moduleName,
          fileCount: aggregate.files.length,
        },
        aggregate.totalLines,
        aggregate.byOwner,
      );
    }
  }

  items.sort((left, right) => compareTargets(left, right));

  return createInsightReport("redundancy", context, items);
}

export function inactiveOwnership(
  context: InsightContext,
  by?: InsightGrouping,
): InsightReport<InactiveOwnershipItem> {
  const grouping = resolveGrouping(by);
  const resolver = createOwnerResolver(context);
  const groups = createGroupIndex(context.modules);
  const files = collectFileOwnerships(context, resolver, groups);
  const touches = collectTouchEvents(context);
  const repoActive = new Set<string>();
  const groupActive = new Map<string, Set<string>>();
  const windowMs = context.config.inactivityWindowMs;
  const windowTouches = touches.filter((touch) => touch.ageMs <= windowMs);
  const groupKeysByCommit = resolveModuleKeysForTouches(groups, windowTouches);
  for (const touch of windowTouches) {
    repoActive.add(touch.authorKey);
    const touchedGroups = groupKeysByCommit.get(touch.commit);
    if (touchedGroups === undefined) continue;
    for (const groupKey of touchedGroups) {
      let owners = groupActive.get(groupKey);
      if (owners === undefined) {
        owners = new Set();
        groupActive.set(groupKey, owners);
      }
      owners.add(touch.authorKey);
    }
  }

  const inactiveShares = (
    totalLines: number,
    byOwner: ReadonlyMap<string, OwnerLineEntry>,
    groupKey: string,
  ): {
    readonly repoInactiveLines: number;
    readonly repoInactiveShare: number;
    readonly groupInactiveLines: number;
    readonly groupInactiveShare: number;
  } => {
    const activeInGroup = groupActive.get(groupKey);
    let repoInactiveLines = 0;
    let groupInactiveLines = 0;
    for (const entry of byOwner.values()) {
      const ownerKey = entry.owner.key;
      if (!repoActive.has(ownerKey)) repoInactiveLines += entry.lines;
      if (activeInGroup === undefined || !activeInGroup.has(ownerKey)) {
        groupInactiveLines += entry.lines;
      }
    }
    return {
      repoInactiveLines,
      repoInactiveShare: ratio(repoInactiveLines, totalLines),
      groupInactiveLines,
      groupInactiveShare: ratio(groupInactiveLines, totalLines),
    };
  };

  const items: InactiveOwnershipItem[] = [];

  const pushItem = (
    target: OwnershipTarget,
    totalLines: number,
    byOwner: ReadonlyMap<string, OwnerLineEntry>,
    groupKey: string,
  ): void => {
    const unknownLines = sumUnknownLines(byOwner);
    items.push({
      ...target,
      totalLines,
      ...inactiveShares(totalLines, byOwner, groupKey),
      hasUnknown: unknownLines > 0,
      unknownLines,
    });
  };

  if (grouping === "file") {
    for (const file of files.values()) {
      pushItem(
        {
          by: "file",
          path: file.path,
          moduleId: file.group.moduleId,
          moduleName: file.group.moduleName,
        },
        file.totalLines,
        file.byOwner,
        file.group.key,
      );
    }
  } else {
    for (const aggregate of aggregateOwnership(files.values())) {
      pushItem(
        {
          by: "module",
          moduleId: aggregate.group.moduleId,
          moduleName: aggregate.group.moduleName,
          fileCount: aggregate.files.length,
        },
        aggregate.totalLines,
        aggregate.byOwner,
        aggregate.group.key,
      );
    }
  }

  items.sort((left, right) => compareTargets(left, right));

  return createInsightReport("inactive-ownership", context, items);
}

export function activeHotspots(
  context: InsightContext,
): InsightReport<ActiveHotspotItem> {
  const selectedPaths = getSelectedPaths(context);
  const selectedSet = new Set(selectedPaths);
  const touches = collectTouchEvents(context);
  const byPath = groupTouchesByPath(touches, selectedSet);
  const items: ActiveHotspotItem[] = [];

  for (const path of selectedPaths) {
    const pathTouches = byPath.get(path) ?? [];
    const recentTouches90 = recentTouchCount(
      pathTouches,
      context.config.activityWindowMs,
    );
    if (recentTouches90 < 1) continue;
    const latest = latestTouch(pathTouches);
    let mergeTouches = 0;
    for (const touch of pathTouches) {
      if (touch.isMerge) mergeTouches++;
    }
    items.push({
      path,
      recencyWeight: recencyWeight(pathTouches, context.config.halfLifeMs),
      recentTouches90,
      touchCount: pathTouches.length,
      mergeTouches,
      lastTouch: {
        commit: latest.commit,
        committedAt: latest.committedAt,
        ageMs: latest.ageMs,
      },
    });
  }

  items.sort(
    (left, right) =>
      right.recencyWeight - left.recencyWeight ||
      right.recentTouches90 - left.recentTouches90 ||
      compareStrings(left.path, right.path),
  );

  return createInsightReport("active-hotspots", context, items);
}

export function hotspotDrift(
  context: InsightContext,
): InsightReport<HotspotDriftItem> {
  const selectedPaths = getSelectedPaths(context);
  const selectedSet = new Set(selectedPaths);
  const touches = collectTouchEvents(context);
  const byPath = groupTouchesByPath(touches, selectedSet);
  const windowMs = context.config.driftWindowMs;
  const minimum = context.config.minWindowTouches;
  const items: HotspotDriftItem[] = [];

  for (const path of selectedPaths) {
    const pathTouches = byPath.get(path) ?? [];
    let recent180 = 0;
    let prior180 = 0;
    for (const touch of pathTouches) {
      if (touch.ageMs <= windowMs) {
        recent180++;
      } else if (touch.ageMs < windowMs * 2) {
        prior180++;
      }
    }
    const delta = recent180 - prior180;
    let trend: HotspotTrend | undefined;
    if (recent180 >= minimum && delta > 0) {
      trend = "emerging";
    } else if (prior180 >= minimum && delta < 0) {
      trend = "declining";
    }
    if (trend === undefined) continue;
    items.push({
      path,
      recent180,
      prior180,
      delta,
      trend,
      recencyWeight: recencyWeight(pathTouches, context.config.halfLifeMs),
    });
  }

  items.sort(
    (left, right) =>
      Math.abs(right.delta) - Math.abs(left.delta) ||
      right.recencyWeight - left.recencyWeight ||
      compareStrings(left.path, right.path),
  );

  return createInsightReport("hotspot-drift", context, items);
}

export function maintenanceExposure(
  context: InsightContext,
): InsightReport<MaintenanceExposureItem> {
  const resolver = createOwnerResolver(context);
  const groups = createGroupIndex(context.modules);
  const files = collectFileOwnerships(context, resolver, groups);
  const selectedSet = new Set(files.keys());
  const touches = collectTouchEvents(context);
  const byPath = groupTouchesByPath(touches, selectedSet);
  const items: MaintenanceExposureItem[] = [];

  for (const file of files.values()) {
    const fileTouches = byPath.get(file.path) ?? [];
    const recentTouches90 = recentTouchCount(
      fileTouches,
      context.config.activityWindowMs,
    );
    if (recentTouches90 < 1) continue;
    const owners = sortedOwners(file.byOwner);
    const top = owners[0]!;
    const share = ratio(top.lines, file.totalLines);
    if (
      file.totalLines < context.config.minLines ||
      !meetsShare(share, context.config.ownerThreshold)
    ) {
      continue;
    }
    const weight = recencyWeight(fileTouches, context.config.halfLifeMs);
    const unknownLines = sumUnknownLines(file.byOwner);
    items.push({
      path: file.path,
      ownerKey: top.owner.publicKey,
      owner: top.owner.displayName,
      topOwnerLines: top.lines,
      share,
      totalLines: file.totalLines,
      recencyWeight: weight,
      recentTouches90,
      exposure: top.lines * weight,
      hasUnknown: unknownLines > 0,
      unknownLines,
    });
  }

  items.sort(
    (left, right) =>
      right.exposure - left.exposure || compareStrings(left.path, right.path),
  );

  return createInsightReport("maintenance-exposure", context, items);
}
