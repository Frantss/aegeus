import type {
  BlameGroup,
  BlameQuery,
  Change,
  CombinedMergeFilesQuery,
  Commit,
  CommitFileChanges,
  CommitPatch,
  CommitQuery,
  DiffQuery,
  DiffTreesQuery,
  FileChangesOptions,
  FileChangesQuery,
  GitConnection,
  MergeConflictPaths,
  QueryOptions,
  Reference,
  TreeEntry,
  TreeQuery,
} from "./driver";

function acceptedQuery<T extends { readonly resolved?: boolean }>(
  connection: GitConnection,
  query: T,
): T {
  if (
    connection.supportsResolvedRevisions === true ||
    query.resolved === undefined
  )
    return query;
  const { resolved: _resolved, ...rest } = query;
  void _resolved;
  return rest as T;
}

abstract class Rows<
  T,
  Options extends QueryOptions,
> implements AsyncIterable<T> {
  constructor(
    protected readonly execute: (query: Options) => AsyncIterable<T>,
    protected readonly options: Options,
  ) {}

  [Symbol.asyncIterator]() {
    return this.execute(this.options)[Symbol.asyncIterator]();
  }

  async all(): Promise<T[]> {
    const rows: T[] = [];
    for await (const row of this) rows.push(row);
    return rows;
  }

  async first(): Promise<T | undefined> {
    for await (const row of this) return row;
  }
}

class Refs extends Rows<Reference, QueryOptions> {
  signal(signal: AbortSignal) {
    return new Refs(this.execute, { signal });
  }
}

class Commits extends Rows<Commit, CommitQuery> {
  private with(options: CommitQuery) {
    return new Commits(this.execute, { ...this.options, ...options });
  }

  signal(signal: AbortSignal) {
    return this.with({ signal });
  }
  from(...from: string[]) {
    return this.with({ from });
  }
  exclude(...exclude: string[]) {
    return this.with({ exclude });
  }
  firstParent() {
    return this.with({ firstParent: true });
  }
  topological() {
    return this.with({ topological: true });
  }
  merges() {
    return this.with({ merges: true });
  }
  noMerges() {
    return this.with({ merges: false });
  }
  since(since: string) {
    return this.with({ since });
  }
  until(until: string) {
    return this.with({ until });
  }
  paths(...paths: string[]) {
    return this.with({ paths });
  }
  limit(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RangeError("Expected a nonnegative commit limit");
    return this.with({ limit });
  }
}

class Tree extends Rows<TreeEntry, TreeQuery> {
  signal(signal: AbortSignal) {
    return new Tree(this.execute, { ...this.options, signal });
  }
  resolved() {
    return new Tree(this.execute, { ...this.options, resolved: true });
  }
  recursive() {
    return new Tree(this.execute, { ...this.options, recursive: true });
  }
  paths(...paths: string[]) {
    return new Tree(this.execute, { ...this.options, paths });
  }
}

class Diff extends Rows<Change, DiffQuery> {
  signal(signal: AbortSignal) {
    return new Diff(this.execute, { ...this.options, signal });
  }
  resolved() {
    return new Diff(this.execute, { ...this.options, resolved: true });
  }
  detectRenames() {
    return new Diff(this.execute, { ...this.options, detectRenames: true });
  }
  paths(...paths: string[]) {
    return new Diff(this.execute, { ...this.options, paths });
  }
}

class Blame extends Rows<BlameGroup, BlameQuery> {
  signal(signal: AbortSignal) {
    return new Blame(this.execute, { ...this.options, signal });
  }
  resolved() {
    return new Blame(this.execute, { ...this.options, resolved: true });
  }
  ignoreWhitespace() {
    return new Blame(this.execute, { ...this.options, ignoreWhitespace: true });
  }
  lines(start: number, end: number) {
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 1 ||
      end < start
    )
      throw new RangeError("Expected a one-based inclusive line range");
    return new Blame(this.execute, { ...this.options, lines: [start, end] });
  }
}

async function* fallbackFileChanges(
  connection: GitConnection,
  query: FileChangesQuery,
): AsyncGenerator<CommitFileChanges> {
  const { tip, exclude, signal } = query;
  signal?.throwIfAborted();
  for await (const commit of connection.commits({
    from: [tip],
    ...(exclude === undefined ? {} : { exclude: [exclude] }),
    firstParent: true,
    ...(signal === undefined ? {} : { signal }),
  })) {
    signal?.throwIfAborted();
    const paths: string[] = [];
    if (commit.parents.length === 0) {
      for await (const entry of connection.tree({
        revision: commit.oid,
        recursive: true,
        ...(signal === undefined ? {} : { signal }),
      })) {
        if (entry.type !== "tree") paths.push(entry.path);
      }
    } else {
      for await (const change of connection.diff({
        from: commit.parents[0]!,
        to: commit.oid,
        detectRenames: false,
        ...(signal === undefined ? {} : { signal }),
      })) {
        paths.push(change.path);
        if (change.previousPath !== undefined) paths.push(change.previousPath);
      }
    }
    signal?.throwIfAborted();
    yield { commit: commit.oid, paths };
    signal?.throwIfAborted();
  }
}

export class Repository implements AsyncDisposable {
  constructor(private readonly connection: GitConnection) {}

  get supportsDiffTrees(): boolean {
    return this.connection.diffTrees !== undefined;
  }

  diffTrees(query: DiffTreesQuery): AsyncIterable<CommitPatch> {
    if (this.connection.diffTrees === undefined)
      throw new Error("Git driver does not support bulk diffTrees");
    return this.connection.diffTrees(query);
  }

  combinedMergeFiles(
    query: CombinedMergeFilesQuery,
  ): AsyncIterable<MergeConflictPaths> {
    if (this.connection.combinedMergeFiles === undefined)
      throw new Error("Git driver does not support combinedMergeFiles");
    return this.connection.combinedMergeFiles(query);
  }

  resolve(revision = "HEAD") {
    return this.connection.resolve(revision);
  }
  isHistoryCacheable(signal?: AbortSignal): Promise<boolean> {
    if (this.connection.isHistoryCacheable === undefined)
      return Promise.resolve(true);
    return this.connection.isHistoryCacheable(
      signal === undefined ? {} : { signal },
    );
  }
  commits() {
    return new Commits((query) => this.connection.commits(query), {});
  }
  fileChanges(
    tip: string,
    options: FileChangesOptions = {},
  ): AsyncIterable<CommitFileChanges> {
    const query: FileChangesQuery = { tip, ...options };
    return this.connection.fileChanges
      ? this.connection.fileChanges(query)
      : fallbackFileChanges(this.connection, query);
  }
  refs() {
    return new Refs((query) => this.connection.refs(query), {});
  }
  tree(revision: string) {
    return new Tree(
      (query) => this.connection.tree(acceptedQuery(this.connection, query)),
      { revision },
    );
  }
  diff(from: string, to: string) {
    return new Diff(
      (query) => this.connection.diff(acceptedQuery(this.connection, query)),
      { from, to },
    );
  }
  blame(revision: string, path: string) {
    return new Blame(
      (query) => this.connection.blame(acceptedQuery(this.connection, query)),
      {
        revision,
        path,
      },
    );
  }
  [Symbol.asyncDispose]() {
    return this.connection[Symbol.asyncDispose]();
  }
}
