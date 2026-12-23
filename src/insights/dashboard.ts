import type { PathSelection } from "../analysis/files";
import type { Repository } from "../git";
import type { Store } from "../storage";
import { collectSharedInputs } from "./collect-inputs";
import {
  DEFAULT_INTELLIGENCE_CONFIG,
  resolveModuleMembership,
  type ModuleProvider,
} from "./contracts";
import { buildDashboardSignals } from "./dashboard-signals";
import { contributorAliasesFromCommits } from "./dashboard-aliases";
import type { DashboardSignals } from "./dashboard-types";
import { hierarchicalModules } from "./hierarchical-modules";

export type CollectDashboardSignalsOptions = {
  readonly repository: Repository;
  readonly ref?: string;
  readonly selection?: PathSelection;
  readonly ignoreWhitespace?: boolean;
  readonly store?: Store;
  readonly provider?: ModuleProvider;
  readonly signal?: AbortSignal;
  readonly workers?: number;
};

export async function collectDashboardSignals(
  options: CollectDashboardSignalsOptions,
): Promise<DashboardSignals> {
  const config = DEFAULT_INTELLIGENCE_CONFIG;
  options.signal?.throwIfAborted();
  const inputs = await collectSharedInputs({
    repository: options.repository,
    ref: options.ref ?? "HEAD",
    selection: options.selection ?? {
      include: [],
      exclude: [],
      allFiles: false,
    },
    ignoreWhitespace: options.ignoreWhitespace ?? false,
    config,
    includeOwnership: true,
    ...(options.store === undefined ? {} : { store: options.store }),
    ...(options.workers === undefined ? {} : { workers: options.workers }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const modules = await resolveModuleMembership(
    options.provider ?? hierarchicalModules,
    {
      anchor: inputs.anchor,
      paths: inputs.paths,
      cochangeEvents: inputs.events.cochange,
      config,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  const signals = buildDashboardSignals(
    inputs,
    modules,
    config,
    options.signal,
  );
  const query = options.repository.commits().from(inputs.anchor.oid);
  const commits = await (
    options.signal === undefined ? query : query.signal(options.signal)
  ).all();
  const contributorAliases = contributorAliasesFromCommits(
    commits,
    options.signal,
  );
  return { ...signals, contributorAliases };
}
