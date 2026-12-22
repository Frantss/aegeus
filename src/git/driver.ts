export interface Commit {
  oid: string;
  parents: string[];
  author: { name: string; email: string };
  authoredAt: Date;
  committedAt: Date;
}
export interface Reference {
  name: string;
  oid: string;
}
export interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  oid: string;
}
export interface Change {
  status:
    "added" | "deleted" | "modified" | "typeChanged" | "renamed" | "copied";
  path: string;
  previousPath?: string;
}
export interface BlameGroup {
  commit: string;
  originalLine: number;
  finalLine: number;
  lineCount: number;
}
export interface DiffHunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}
export interface PatchFile {
  readonly status: Change["status"];
  readonly oldMode: string;
  readonly newMode: string;
  readonly oldBlob: string;
  readonly newBlob: string;
  readonly path: string;
  readonly previousPath?: string;
  readonly hunks?: readonly DiffHunk[];
}
export interface CommitPatch {
  readonly commit: string;
  readonly files: readonly PatchFile[];
}

export interface QueryOptions {
  readonly signal?: AbortSignal;
}
export interface CommitQuery extends QueryOptions {
  readonly from?: readonly string[];
  readonly exclude?: readonly string[];
  readonly firstParent?: boolean;
  readonly topological?: boolean;
  readonly merges?: boolean;
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
  readonly paths?: readonly string[];
}
export interface FileChangesOptions extends QueryOptions {
  readonly exclude?: string;
}
export interface FileChangesQuery extends FileChangesOptions {
  readonly tip: string;
}
export interface CommitFileChanges {
  readonly commit: string;
  readonly paths: string[];
}
export interface TreeQuery extends QueryOptions {
  readonly revision: string;
  readonly recursive?: boolean;
  readonly paths?: readonly string[];
  readonly resolved?: boolean;
}
export interface DiffQuery extends QueryOptions {
  readonly from: string;
  readonly to: string;
  readonly detectRenames?: boolean;
  readonly paths?: readonly string[];
  readonly resolved?: boolean;
}
export interface BlameQuery extends QueryOptions {
  readonly revision: string;
  readonly path: string;
  readonly ignoreWhitespace?: boolean;
  readonly lines?: readonly [number, number];
  readonly resolved?: boolean;
}
export interface DiffTreesQuery extends QueryOptions {
  readonly commits?: readonly string[];
  readonly pairs?: readonly (readonly [string, string])[];
  readonly withHunks?: boolean;
  readonly detectRenames?: boolean;
  readonly detectCopies?: boolean;
  readonly ignoreWhitespace?: boolean;
  readonly firstParent?: boolean;
  readonly pathspecs?: readonly string[];
  readonly pathFilter?: (path: string, previousPath?: string) => boolean;
}
export interface CombinedMergeFilesQuery extends QueryOptions {
  readonly commits: readonly string[];
}
export interface MergeConflictPaths {
  readonly commit: string;
  readonly paths: readonly string[];
}

export interface GitConnection extends AsyncDisposable {
  readonly supportsResolvedRevisions?: boolean;
  resolve(revision: string): Promise<string>;
  commits(query: CommitQuery): AsyncIterable<Commit>;
  fileChanges?(query: FileChangesQuery): AsyncIterable<CommitFileChanges>;
  diffTrees?(query: DiffTreesQuery): AsyncIterable<CommitPatch>;
  combinedMergeFiles?(
    query: CombinedMergeFilesQuery,
  ): AsyncIterable<MergeConflictPaths>;
  isHistoryCacheable?(query: QueryOptions): Promise<boolean>;
  refs(query: QueryOptions): AsyncIterable<Reference>;
  tree(query: TreeQuery): AsyncIterable<TreeEntry>;
  diff(query: DiffQuery): AsyncIterable<Change>;
  blame(query: BlameQuery): AsyncIterable<BlameGroup>;
}
export interface GitDriver {
  open(path: string): Promise<GitConnection>;
}
