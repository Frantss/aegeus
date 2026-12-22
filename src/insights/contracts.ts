import { createHash } from "node:crypto";
import type { Repository } from "../git";
import type { Store } from "../storage";
import type { PathSelection } from "../analysis/files";
import type { ChangeScope } from "./scope";

export const DAY_MS = 86_400_000;
export const BUILTIN_MODULE_PROVIDER_SOURCE = "hierarchical-modules@1";

export const UNASSIGNED_MODULE_NAME = "(ungrouped)";
export const UNKNOWN_OWNER_KEY = "unknown";
export const UNKNOWN_OWNER: OwnerIdentity = Object.freeze({
  key: UNKNOWN_OWNER_KEY,
  displayName: "Unknown",
});

export type IntelligenceConfig = {
  readonly ownerThreshold: number;
  readonly minLines: number;
  readonly inactivityWindowMs: number;
  readonly activityWindowMs: number;
  readonly halfLifeMs: number;
  readonly driftWindowMs: number;
  readonly minJoint: number;
  readonly maxCommitFiles: number;
  readonly minWindowTouches: number;
  readonly minCouplingDelta: number;
  readonly minOmissionConfidence: number;
};

export const DEFAULT_INTELLIGENCE_CONFIG: IntelligenceConfig = Object.freeze({
  ownerThreshold: 0.8,
  minLines: 20,
  inactivityWindowMs: 180 * DAY_MS,
  activityWindowMs: 90 * DAY_MS,
  halfLifeMs: 180 * DAY_MS,
  driftWindowMs: 180 * DAY_MS,
  minJoint: 5,
  maxCommitFiles: 50,
  minWindowTouches: 3,
  minCouplingDelta: 0.1,
  minOmissionConfidence: 0.5,
});

export type Anchor = {
  readonly oid: string;
  readonly committedAt: number;
};

export type AnchorSkew = {
  readonly commitCount: number;
  readonly maxMs: number;
};

export type OwnerIdentity = {
  readonly key: string;
  readonly displayName: string;
};

export type ChangeEvent = {
  readonly commit: string;
  readonly committedAt: number;
  readonly author: OwnerIdentity;
  readonly isMerge: boolean;
  readonly paths: readonly string[];
};

export type EventCoverage = {
  readonly totalCommits: number;
  readonly mergeCommits: number;
  readonly emptyCommits: number;
  readonly oversizedCommits: number;
  readonly touchEventCount: number;
  readonly cochangeEventCount: number;
  readonly maxCommitFiles: number;
};

export type EventInputs = {
  readonly touch: readonly ChangeEvent[];
  readonly cochange: readonly ChangeEvent[];
  readonly coverage: EventCoverage;
};

export type OwnershipCoverage = {
  readonly blameRowsReused: number;
  readonly blameRowsFallback: number;
  readonly missingFiles: readonly string[];
  readonly unknownLines: number;
  readonly ignoreWhitespace: boolean;
};

export type OwnershipInputs = {
  readonly owners: ReadonlyMap<string, OwnerIdentity>;
  readonly linesByFile: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly coverage: OwnershipCoverage;
};

export type OwnershipReport =
  | {
      readonly status: "collected";
      readonly coverage: OwnershipCoverage;
    }
  | { readonly status: "skipped" };

export type SharedAnalysisInputs = {
  readonly anchor: Anchor;
  readonly paths: readonly string[];
  readonly events: EventInputs;
  readonly ownership: OwnershipInputs;
};

export type CollectSharedInputsOptions = {
  readonly repository: Repository;
  readonly store?: Store;
  readonly ref: string;
  readonly selection: PathSelection;
  readonly ignoreWhitespace: boolean;
  readonly config: IntelligenceConfig;
  readonly signal?: AbortSignal;
  readonly includeOwnership?: boolean;
  readonly workers?: number;
};

export type SharedInputsCollector = (
  options: CollectSharedInputsOptions,
) => Promise<SharedAnalysisInputs>;

export type ModuleId = string & { readonly __brand: "ModuleId" };

export type Module = {
  readonly id: ModuleId;
  readonly name: string;
  readonly files: readonly string[];
};

export type ModuleMembership = {
  readonly modules: readonly Module[];
  readonly unassigned: readonly string[];
};

export type ModuleProviderInput = {
  readonly anchor: Anchor;
  readonly paths: readonly string[];
  readonly cochangeEvents: readonly ChangeEvent[];
  readonly config: IntelligenceConfig;
  readonly signal?: AbortSignal;
};

export type ModuleProvider = (
  input: ModuleProviderInput,
) => ModuleMembership | Promise<ModuleMembership>;

export function createModuleMembership(input: {
  readonly modules: readonly {
    readonly id: string;
    readonly name: string;
    readonly files: readonly string[];
  }[];
  readonly unassigned?: readonly string[];
}): ModuleMembership {
  const moduleIds = new Set<string>();
  const paths = new Set<string>();
  const modules = input.modules.map((module) => {
    if (module.id.length === 0) throw new Error("Module id must be nonempty");
    if (module.name.length === 0)
      throw new Error("Module name must be nonempty");
    if (moduleIds.has(module.id))
      throw new Error(`Duplicate module id: ${module.id}`);
    moduleIds.add(module.id);
    const files = [...module.files];
    for (const path of files) {
      if (paths.has(path))
        throw new Error(`Duplicate module membership for path: ${path}`);
      paths.add(path);
    }
    return Object.freeze({
      id: module.id as ModuleId,
      name: module.name,
      files: Object.freeze(files),
    });
  });
  const unassigned = [...(input.unassigned ?? [])];
  for (const path of unassigned) {
    if (paths.has(path))
      throw new Error(`Duplicate module membership for path: ${path}`);
    paths.add(path);
  }
  return Object.freeze({
    modules: Object.freeze(modules),
    unassigned: Object.freeze(unassigned),
  });
}

export function validateModuleMembership(
  membership: ModuleMembership,
  expectedPaths?: readonly string[],
): ModuleMembership {
  const checked = createModuleMembership({
    modules: membership.modules,
    unassigned: membership.unassigned,
  });
  if (expectedPaths === undefined) return checked;
  const actualPaths = new Set<string>();
  for (const module of checked.modules)
    for (const path of module.files) actualPaths.add(path);
  for (const path of checked.unassigned) actualPaths.add(path);
  for (const path of expectedPaths) {
    if (!actualPaths.has(path))
      throw new Error(`Module membership is missing path: ${path}`);
  }
  const expected = new Set(expectedPaths);
  for (const path of actualPaths) {
    if (!expected.has(path))
      throw new Error(`Module membership contains unexpected path: ${path}`);
  }
  return checked;
}

export async function resolveModuleMembership(
  provider: ModuleProvider,
  input: ModuleProviderInput,
): Promise<ModuleMembership> {
  input.signal?.throwIfAborted();
  const membership = await provider(input);
  input.signal?.throwIfAborted();
  return validateModuleMembership(membership, input.paths);
}

export type InsightContext = {
  readonly config: IntelligenceConfig;
  readonly inputs: SharedAnalysisInputs;
  readonly modules: ModuleMembership;
  readonly topologySource: string;
};

export const INSIGHT_IDS = [
  "ownership-concentration",
  "redundancy",
  "inactive-ownership",
  "active-hotspots",
  "hotspot-drift",
  "maintenance-exposure",
  "module-coupling",
  "coupling-evolution",
  "change-amplification",
  "related-files",
  "unexpected-omissions",
  "reviewer-suggestions",
] as const;

export type InsightId = (typeof INSIGHT_IDS)[number];

export type InsightProvenance = {
  readonly anchorOid: string;
  readonly anchorCommittedAt: number;
  readonly anchorSkew: AnchorSkew;
  readonly configHash: string;
  readonly membershipMode: "fixed";
  readonly topologySource: string;
  readonly membershipFingerprint: string;
  readonly eventCoverage: EventCoverage;
};

export type InsightReport<TItem> = {
  readonly insight: InsightId;
  readonly config: IntelligenceConfig;
  readonly provenance: InsightProvenance;
  readonly items: readonly TItem[];
};

export type InsightRunAction = InsightId | "modules";
export type InsightDimension = "file" | "module";

export type ModuleReportItem = {
  readonly id: ModuleId | null;
  readonly name: string;
  readonly files: readonly string[];
  readonly unassigned: boolean;
};

export type RunScopeReport = {
  readonly kind: ChangeScope["kind"];
  readonly label: string;
  readonly changedPaths: readonly string[];
  readonly changedCount: number;
  readonly targetCount?: number;
  readonly base?: string;
  readonly target?: string;
};

export type InsightRunReport<TItem = unknown> = {
  readonly action: InsightRunAction;
  readonly items: readonly TItem[];
  readonly scope?: RunScopeReport;
  readonly ownership: OwnershipReport;
  readonly config: IntelligenceConfig;
  readonly provenance: InsightProvenance;
  readonly providerLabel?: string;
};

export type RunInsightOptions = {
  readonly root: string;
  readonly action: InsightRunAction;
  readonly ref: string;
  readonly selection: PathSelection;
  readonly ignoreWhitespace: boolean;
  readonly config: IntelligenceConfig;
  readonly store?: Store;
  readonly signal?: AbortSignal;
  readonly includeOwnership?: boolean;
  readonly workers?: number;
  readonly provider?: ModuleProvider;
  readonly topologySource?: string;
  readonly providerLabel?: string;
  readonly by?: InsightDimension;
  readonly path?: string;
  readonly scope?: ChangeScope;
};

export function intelligenceConfigHash(config: IntelligenceConfig): string {
  const canonical = [
    config.ownerThreshold,
    config.minLines,
    config.inactivityWindowMs,
    config.activityWindowMs,
    config.halfLifeMs,
    config.driftWindowMs,
    config.minJoint,
    config.maxCommitFiles,
    config.minWindowTouches,
    config.minCouplingDelta,
    config.minOmissionConfidence,
  ];
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function membershipFingerprint(membership: ModuleMembership): string {
  const modules = membership.modules
    .map((module) => ({
      id: module.id,
      name: module.name,
      files: [...module.files].sort(),
    }))
    .sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
  const unassigned = [...membership.unassigned].sort();
  return createHash("sha256")
    .update(JSON.stringify({ modules, unassigned }))
    .digest("hex");
}

function anchorSkew(inputs: SharedAnalysisInputs): AnchorSkew {
  const committedAtByCommit = new Map<string, number>();
  for (const event of inputs.events.touch)
    committedAtByCommit.set(event.commit, event.committedAt);
  for (const event of inputs.events.cochange)
    committedAtByCommit.set(event.commit, event.committedAt);
  let commitCount = 0;
  let maxMs = 0;
  for (const committedAt of committedAtByCommit.values()) {
    const skew = committedAt - inputs.anchor.committedAt;
    if (skew <= 0) continue;
    commitCount++;
    if (skew > maxMs) maxMs = skew;
  }
  return { commitCount, maxMs };
}

export function createInsightProvenance(
  context: InsightContext,
): InsightProvenance {
  return {
    anchorOid: context.inputs.anchor.oid,
    anchorCommittedAt: context.inputs.anchor.committedAt,
    anchorSkew: anchorSkew(context.inputs),
    configHash: intelligenceConfigHash(context.config),
    membershipMode: "fixed",
    topologySource: context.topologySource,
    membershipFingerprint: membershipFingerprint(context.modules),
    eventCoverage: context.inputs.events.coverage,
  };
}

export function createInsightReport<TItem>(
  insight: InsightId,
  context: InsightContext,
  items: readonly TItem[],
): InsightReport<TItem> {
  return {
    insight,
    config: context.config,
    provenance: createInsightProvenance(context),
    items,
  };
}
