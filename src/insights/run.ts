import { isPathSelected } from "../analysis/files";
import { openRepository, type Repository } from "../git";
import { collectSharedInputs } from "./collect-inputs";
import {
  BUILTIN_MODULE_PROVIDER_SOURCE,
  createInsightProvenance,
  resolveModuleMembership,
  UNASSIGNED_MODULE_NAME,
  type InsightContext,
  type InsightDimension,
  type InsightId,
  type InsightReport,
  type InsightRunAction,
  type InsightRunReport,
  type ModuleMembership,
  type ModuleReportItem,
  type OwnershipReport,
  type RunInsightOptions,
  type RunScopeReport,
} from "./contracts";
import {
  changeAmplification,
  couplingEvolution,
  moduleCoupling,
  relatedFiles,
  reviewerSuggestions,
  unexpectedOmissions,
} from "./coupling-insights";
import { hierarchicalModules } from "./hierarchical-modules";
import {
  activeHotspots,
  hotspotDrift,
  inactiveOwnership,
  maintenanceExposure,
  ownershipConcentration,
  redundancy,
} from "./ownership-insights";
import { changedPaths, targetPaths, type ChangeScope } from "./scope";

const OWNERSHIP_ACTIONS: ReadonlySet<InsightRunAction> = new Set([
  "ownership-concentration",
  "redundancy",
  "inactive-ownership",
  "maintenance-exposure",
  "reviewer-suggestions",
]);

const MODULE_ACTIONS: ReadonlySet<InsightRunAction> = new Set([
  "modules",
  "ownership-concentration",
  "redundancy",
  "inactive-ownership",
  "maintenance-exposure",
  "module-coupling",
  "coupling-evolution",
]);

const SCOPE_ACTIONS: ReadonlySet<InsightRunAction> = new Set([
  "unexpected-omissions",
  "reviewer-suggestions",
]);

const BY_ACTIONS: ReadonlySet<InsightRunAction> = new Set([
  "ownership-concentration",
  "redundancy",
  "inactive-ownership",
  "change-amplification",
]);

const EMPTY_MODULE_MEMBERSHIP: ModuleMembership = Object.freeze({
  modules: Object.freeze([]),
  unassigned: Object.freeze([]),
});

function validateOptions(options: RunInsightOptions): void {
  const { action, by, path, scope } = options;
  if (by !== undefined && by !== "file" && by !== "module")
    throw new RangeError("by must be 'file' or 'module'");
  if (by === "module" && !BY_ACTIONS.has(action))
    throw new Error(`Action ${action} does not support module grouping`);
  if (action === "related-files") {
    if (path === undefined || path.length === 0)
      throw new Error("related-files requires a path");
  } else if (path !== undefined) {
    throw new Error(`Action ${action} does not accept a path`);
  }
  if (SCOPE_ACTIONS.has(action)) {
    if (scope === undefined)
      throw new Error(`Action ${action} requires a change scope`);
  } else if (scope !== undefined) {
    throw new Error(`Action ${action} does not accept a change scope`);
  }
  if (OWNERSHIP_ACTIONS.has(action) && options.includeOwnership === false)
    throw new Error(`Action ${action} requires ownership collection`);
}

async function pinScope(
  repository: Repository,
  ref: string,
  scope: ChangeScope,
  signal?: AbortSignal,
): Promise<{ readonly anchorOid: string; readonly scope: ChangeScope }> {
  signal?.throwIfAborted();
  const anchorOid = await repository.resolve(`${ref}^{commit}`);
  if (scope.kind === "ref") {
    const baseOid = await repository.resolve(`${scope.base}^{commit}`);
    const targetOid = await repository.resolve(`${scope.target}^{commit}`);
    if (targetOid !== anchorOid)
      throw new Error(
        `Scope target ${scope.target} does not match pinned ref ${ref}`,
      );
    return {
      anchorOid,
      scope: { kind: "ref", base: baseOid, target: targetOid },
    };
  }
  const headOid = await repository.resolve("HEAD^{commit}");
  if (headOid !== anchorOid)
    throw new Error(`Scope ${scope.kind} requires ref to resolve to HEAD`);
  return { anchorOid, scope };
}

function scopeLabel(scope: ChangeScope): string {
  switch (scope.kind) {
    case "staged":
      return "staged";
    case "worktree":
      return "worktree";
    case "ref":
      return `ref:${scope.base}..${scope.target}`;
  }
}

async function readScope(
  options: RunInsightOptions,
  original: ChangeScope,
  pinned: ChangeScope,
  includeTarget: boolean,
): Promise<{
  changed: readonly string[];
  target: ReadonlySet<string>;
  report: RunScopeReport;
}> {
  const rawChanged = await changedPaths(options.root, pinned, options.signal);
  const changed = [
    ...new Set(
      rawChanged.filter((path) => isPathSelected(path, options.selection)),
    ),
  ].sort();
  let target = new Set<string>();
  if (includeTarget) {
    const rawTarget = await targetPaths(options.root, pinned, options.signal);
    target = new Set(
      rawTarget.filter((path) => isPathSelected(path, options.selection)),
    );
  }
  return {
    changed,
    target,
    report: {
      kind: original.kind,
      label: scopeLabel(original),
      changedPaths: changed,
      changedCount: changed.length,
      ...(includeTarget ? { targetCount: target.size } : {}),
      ...(original.kind === "ref"
        ? { base: original.base, target: original.target }
        : {}),
    },
  };
}

function moduleItems(membership: ModuleMembership): ModuleReportItem[] {
  return [
    ...membership.modules.map((module) => ({
      id: module.id,
      name: module.name,
      files: module.files,
      unassigned: false,
    })),
    {
      id: null,
      name: UNASSIGNED_MODULE_NAME,
      files: membership.unassigned,
      unassigned: true,
    },
  ];
}

function commonReport<TItem>(
  action: InsightRunAction,
  options: RunInsightOptions,
  ownership: OwnershipReport,
  items: readonly TItem[],
  provenance: InsightRunReport<TItem>["provenance"],
  config: InsightRunReport<TItem>["config"],
  scope?: RunScopeReport,
): InsightRunReport<TItem> {
  return {
    action,
    items,
    ...(scope === undefined ? {} : { scope }),
    ownership,
    config,
    provenance,
    ...(options.providerLabel === undefined
      ? {}
      : { providerLabel: options.providerLabel }),
  };
}

export async function runInsight(
  options: RunInsightOptions & { readonly action: "modules" },
): Promise<InsightRunReport<ModuleReportItem>>;
export async function runInsight<TItem = unknown>(
  options: RunInsightOptions & { readonly action: InsightId },
): Promise<InsightRunReport<TItem>>;
export async function runInsight<TItem = unknown>(
  options: RunInsightOptions,
): Promise<InsightRunReport<TItem | ModuleReportItem>>;
export async function runInsight(
  options: RunInsightOptions,
): Promise<InsightRunReport<unknown>> {
  validateOptions(options);
  const repository = await openRepository(options.root);
  try {
    const pinnedScope =
      options.scope === undefined
        ? undefined
        : await pinScope(
            repository,
            options.ref,
            options.scope,
            options.signal,
          );
    const requiredOwnership = OWNERSHIP_ACTIONS.has(options.action);
    const includeOwnership = options.includeOwnership ?? requiredOwnership;
    const by: InsightDimension = options.by ?? "file";
    const inputs = await collectSharedInputs({
      repository,
      ...(options.store === undefined ? {} : { store: options.store }),
      ref: options.ref,
      selection: options.selection,
      ignoreWhitespace: options.ignoreWhitespace,
      config: options.config,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      includeOwnership,
      ...(options.workers === undefined ? {} : { workers: options.workers }),
    });
    options.signal?.throwIfAborted();
    if (
      pinnedScope !== undefined &&
      inputs.anchor.oid !== pinnedScope.anchorOid
    )
      throw new Error("Anchor changed during scope validation");
    const ownership: OwnershipReport = includeOwnership
      ? { status: "collected", coverage: inputs.ownership.coverage }
      : { status: "skipped" };

    let scopeResult:
      | {
          changed: readonly string[];
          target: ReadonlySet<string>;
          report: RunScopeReport;
        }
      | undefined;
    if (options.scope !== undefined && pinnedScope !== undefined) {
      scopeResult = await readScope(
        options,
        options.scope,
        pinnedScope.scope,
        options.action === "unexpected-omissions",
      );
      options.signal?.throwIfAborted();
      if (
        options.scope.kind !== "ref" &&
        (await repository.resolve("HEAD^{commit}")) !== pinnedScope.anchorOid
      )
        throw new Error("HEAD changed during scope collection");
    }

    const needsModules =
      MODULE_ACTIONS.has(options.action) ||
      (options.action === "change-amplification" && by === "module");
    const membership = needsModules
      ? await resolveModuleMembership(options.provider ?? hierarchicalModules, {
          anchor: inputs.anchor,
          paths: inputs.paths,
          cochangeEvents: inputs.events.cochange,
          config: options.config,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })
      : EMPTY_MODULE_MEMBERSHIP;
    options.signal?.throwIfAborted();
    const topologySource =
      options.topologySource ??
      (options.provider === undefined
        ? BUILTIN_MODULE_PROVIDER_SOURCE
        : (options.providerLabel ?? "custom-provider"));
    const context: InsightContext = {
      config: options.config,
      inputs,
      modules: membership,
      topologySource,
    };

    if (options.action === "modules")
      return commonReport(
        "modules",
        options,
        ownership,
        moduleItems(membership),
        createInsightProvenance(context),
        options.config,
      );

    let result: InsightReport<unknown>;
    switch (options.action) {
      case "ownership-concentration":
        result = await ownershipConcentration(context, by);
        break;
      case "redundancy":
        result = await redundancy(context, by);
        break;
      case "inactive-ownership":
        result = await inactiveOwnership(context, by);
        break;
      case "active-hotspots":
        result = await activeHotspots(context);
        break;
      case "hotspot-drift":
        result = await hotspotDrift(context);
        break;
      case "maintenance-exposure":
        result = await maintenanceExposure(context);
        break;
      case "module-coupling":
        result = await moduleCoupling(context);
        break;
      case "coupling-evolution":
        result = await couplingEvolution(context);
        break;
      case "change-amplification":
        result =
          by === "module"
            ? await changeAmplification(context, "module")
            : await changeAmplification(context, "file");
        break;
      case "related-files":
        result = await relatedFiles(context, options.path!);
        break;
      case "unexpected-omissions":
        result = await unexpectedOmissions(
          context,
          scopeResult!.changed,
          scopeResult!.target,
        );
        break;
      case "reviewer-suggestions":
        result = await reviewerSuggestions(context, scopeResult!.changed);
        break;
    }
    return commonReport(
      options.action,
      options,
      ownership,
      result.items,
      result.provenance,
      result.config,
      scopeResult?.report,
    );
  } finally {
    await repository[Symbol.asyncDispose]();
  }
}
