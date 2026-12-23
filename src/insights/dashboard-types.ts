export type DashboardModule = {
  readonly id: string | null;
  readonly name: string;
  readonly fileCount: number;
};

export type DashboardContributor = {
  readonly name: string;
  readonly lines: number;
  readonly share: number;
  readonly latestModuleTouch: number | null;
  readonly unknown: boolean;
};

export type DashboardOwnership = {
  readonly module: DashboardModule;
  readonly totalLines: number;
  readonly contributors: readonly DashboardContributor[];
  readonly missingFiles: readonly string[];
  readonly unknownLines: number;
};

export type DashboardWindowCounts = {
  readonly prior: number;
  readonly recent: number;
};

export type DashboardActivity = {
  readonly id: string | null;
  readonly name: string;
  readonly all: DashboardWindowCounts;
  readonly withoutGenerated: DashboardWindowCounts;
};

export type DashboardRelatedNode = {
  readonly id: string | null;
  readonly name: string;
  readonly touches: number;
};

export type DashboardRelatedEdge = {
  readonly first: string | null;
  readonly second: string | null;
  readonly joint: number;
};

export type DashboardRelationships = {
  readonly nodes: readonly DashboardRelatedNode[];
  readonly edges: readonly DashboardRelatedEdge[];
};

export type DashboardSignals = {
  readonly version: 1;
  readonly anchor: { readonly oid: string; readonly committedAt: number };
  readonly contributorAliases?: readonly {
    readonly name: string;
    readonly aliases: readonly string[];
  }[];
  readonly activityWindowMs: number;
  readonly minimumJoint: number;
  readonly maxCommitFiles: number;
  readonly coverage: {
    readonly selectedFiles: number;
    readonly events: {
      readonly totalCommits: number;
      readonly mergeCommits: number;
      readonly emptyCommits: number;
      readonly oversizedCommits: number;
      readonly touchEventCount: number;
      readonly cochangeEventCount: number;
      readonly maxCommitFiles: number;
    };
    readonly ownership: {
      readonly blameRowsReused: number;
      readonly blameRowsFallback: number;
      readonly missingFiles: readonly string[];
      readonly unknownLines: number;
      readonly ignoreWhitespace: boolean;
    };
  };
  readonly ownership: readonly DashboardOwnership[];
  readonly activity: {
    readonly files: readonly DashboardActivity[];
    readonly modules: readonly DashboardActivity[];
    readonly directories: readonly DashboardActivity[];
  };
  readonly related: {
    readonly files: DashboardRelationships;
    readonly modules: DashboardRelationships;
  };
};
