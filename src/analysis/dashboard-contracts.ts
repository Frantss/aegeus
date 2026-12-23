import type { Datasets } from "./datasets";

export type Capability<T> =
  | { readonly status: "available"; readonly data: T }
  | { readonly status: "unavailable"; readonly reason: string };

export interface HistorySelection {
  readonly ref: string;
  readonly intervalSeconds: number;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly allFiles: boolean;
  readonly ignoreWhitespace: boolean;
  readonly shallow: boolean | null;
}

export interface ContributorActivity {
  readonly observationStartUtc: string;
  readonly observationEndUtc: string;
  readonly policy: {
    readonly traversal: "reachable" | "first-parent";
    readonly merges: "include" | "exclude";
    readonly identity: "author" | "committer";
    readonly bots: "include" | "exclude";
    readonly botRule: string;
    readonly excludedAfterAnchor?: number;
  };
  readonly contributors: readonly {
    readonly id: string;
    readonly name: string;
    readonly days: readonly {
      readonly dayUtc: string;
      readonly commits: number;
    }[];
  }[];
}

export interface MonthlyChanges {
  readonly months: readonly {
    readonly monthUtc: string;
    readonly addedLines: number | null;
    readonly deletedLines: number | null;
  }[];
  readonly renamePolicy: string;
  readonly binaryPolicy: string;
}

export type CategoryKind = "extension" | "directory" | "language" | "author";
export type OriginHistory = Record<string, [number, number][]>;

export interface CategoryOrigins {
  readonly kind: CategoryKind;
  readonly categories: readonly {
    readonly label: string;
    readonly histories: OriginHistory;
  }[];
}

export interface Release {
  readonly name: string;
  readonly commit: string;
  readonly commitTimeUtc: string;
  readonly tagTimeUtc: string | null;
}

export interface DashboardCapabilities {
  readonly activity?: Capability<ContributorActivity>;
  readonly monthlyChanges?: Capability<MonthlyChanges>;
  readonly categoryOrigins?: Capability<readonly CategoryOrigins[]>;
  readonly releases?: Capability<readonly Release[]>;
}

export interface RepositoryReport {
  readonly id: string;
  readonly label: string;
  readonly selection: HistorySelection;
  readonly data: Datasets;
  readonly capabilities?: DashboardCapabilities;
}

export type RepositoryAlignment = "calendar" | "elapsed";
export type RepositoryScale = "absolute" | "observed-peak";

export interface DashboardExtension {
  readonly capabilities?: DashboardCapabilities;
  readonly repositories?: readonly RepositoryReport[];
}

export interface DashboardAnalysis {
  readonly data: Datasets;
  readonly commits?: number;
  readonly snapshots?: number;
  readonly shallow?: boolean | null;
  readonly contributorAliases?: readonly import("../charts/contributor-colors").ContributorAliases[];
  readonly capabilities?: DashboardCapabilities;
  readonly repositories?: readonly RepositoryReport[];
}
