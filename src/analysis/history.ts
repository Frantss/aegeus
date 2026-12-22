import type { Change, Commit } from "../git/driver";
import type { Repository } from "../git";
import type { Store } from "../storage";
import { isPathSelected, type PathSelection } from "./files";
import { collectForwardSnapshots } from "./forward";

export interface HistoryOptions {
  readonly ref: string;
  readonly interval: number;
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly allFiles: boolean;
  readonly workers: number;
  readonly ignoreWhitespace: boolean;
  readonly blameAmbiguousRenames?: boolean;
  readonly blameCacheScope?: string;
  readonly signal?: AbortSignal;
}

export type FileChange = {
  path: string;
  lines: Map<string, number> | null;
};

export type Snapshot = {
  commit: Commit;
  changes: FileChange[];
};

export interface History {
  readonly commits: Map<string, Commit>;
  readonly snapshots: AsyncIterable<Snapshot>;
}

const TREE_CHUNK_SIZE = 256;

function withSignal<T extends { signal(signal: AbortSignal): T }>(
  query: T,
  signal?: AbortSignal,
): T {
  return signal === undefined ? query : query.signal(signal);
}

function comparePaths(left: FileChange, right: FileChange) {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

export async function analyzeHistory(
  repo: Repository,
  options: HistoryOptions,
): Promise<History> {
  return buildHistory(repo, options);
}

export async function collectHistoryWithStore(
  repo: Repository,
  store: Store,
  options: HistoryOptions,
): Promise<History> {
  return buildHistory(repo, options, store);
}

async function buildHistory(
  repo: Repository,
  options: HistoryOptions,
  store?: Store,
): Promise<History> {
  validateHistoryOptions(options);
  const tip = await repo.resolve(`${options.ref}^{commit}`);
  const commits =
    store === undefined
      ? await collectRepositoryCommits(repo, tip, options.signal)
      : await ensureCommits(repo, store, tip, options.signal);
  if (!commits.has(tip))
    throw new Error(`Commit ${tip} is not reachable from ${options.ref}`);

  const samples = sampleFirstParent(commits, tip, options.interval);
  const useForward =
    repo.supportsDiffTrees &&
    samples.length > 0 &&
    (store === undefined ||
      !store.hasBlameForCommit(
        samples[0]!.oid,
        options.ignoreWhitespace,
        options.blameCacheScope,
      ));

  return {
    commits,
    snapshots: useForward
      ? collectForwardSnapshots(repo, commits, samples, options, store)
      : generateSnapshots(repo, samples, options, store),
  };
}

function validateHistoryOptions(options: HistoryOptions): void {
  if (!Number.isFinite(options.interval) || options.interval < 0)
    throw new RangeError("Expected a nonnegative interval in seconds");
  if (!Number.isFinite(options.workers) || options.workers < 1)
    throw new RangeError("Expected at least one blame worker");
  options.signal?.throwIfAborted();
}

async function collectRepositoryCommits(
  repo: Repository,
  tip: string,
  signal?: AbortSignal,
): Promise<Map<string, Commit>> {
  const commits = new Map<string, Commit>();
  for await (const commit of withSignal(repo.commits().from(tip), signal))
    commits.set(commit.oid, commit);
  return commits;
}

export async function ensureCommits(
  repo: Repository,
  store: Store,
  tip: string,
  signal?: AbortSignal,
): Promise<Map<string, Commit>> {
  const stored = storedCommits(store, tip, signal);
  if (stored !== undefined) return stored;

  const commits = new Map<string, Commit>();
  const missing: Commit[] = [];
  for await (const commit of withSignal(repo.commits().from(tip), signal)) {
    if (commits.has(commit.oid)) continue;
    const persisted = store.getCommit(commit.oid);
    commits.set(commit.oid, persisted ?? commit);
    if (persisted === undefined) missing.push(commit);
  }
  if (missing.length > 0) store.putCommits(missing);
  return commits;
}

function storedCommits(
  store: Store,
  tip: string,
  signal?: AbortSignal,
): Map<string, Commit> | undefined {
  const commits = new Map<string, Commit>();
  const pending = [tip];
  while (pending.length > 0) {
    signal?.throwIfAborted();
    const oid = pending.pop()!;
    if (commits.has(oid)) continue;
    const commit = store.getCommit(oid);
    if (commit === undefined) return undefined;
    commits.set(oid, commit);
    for (const parent of commit.parents)
      if (!commits.has(parent)) pending.push(parent);
  }
  return commits;
}

function sampleFirstParent(
  commits: Map<string, Commit>,
  tip: string,
  interval: number,
): Commit[] {
  const samples: Commit[] = [];
  let lastTime: number | undefined;
  let oid: string | undefined = tip;
  while (oid !== undefined) {
    const commit = commits.get(oid);
    if (commit === undefined) break;
    const time = Math.floor(commit.committedAt.getTime() / 1000);
    if (lastTime === undefined || time < lastTime - interval) {
      samples.push(commit);
      lastTime = time;
    }
    oid = commit.parents[0];
  }
  return samples.reverse();
}

async function* generateSnapshots(
  repo: Repository,
  samples: readonly Commit[],
  options: HistoryOptions,
  store?: Store,
): AsyncGenerator<Snapshot> {
  const selection: PathSelection = options;
  let tracked = new Set<string>();
  let previous: Commit | undefined;

  let bulkDeltas: Map<string, Change[]> | undefined;
  if (repo.supportsDiffTrees && samples.length > 1) {
    const pairs: [string, string][] = [];
    for (let i = 1; i < samples.length; i++) {
      pairs.push([samples[i]!.oid, samples[i - 1]!.oid]);
    }
    bulkDeltas = new Map();
    for await (const patch of repo.diffTrees({
      pairs,
      withHunks: false,
      detectRenames: false,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })) {
      const changes: Change[] = [];
      for (const file of patch.files) {
        if (file.newMode === "160000" && file.status !== "deleted") continue;
        if (file.status === "modified" && file.oldBlob === file.newBlob)
          continue;
        changes.push({
          status: file.status,
          path: file.path,
          ...(file.previousPath === undefined
            ? {}
            : { previousPath: file.previousPath }),
        });
      }
      bulkDeltas.set(patch.commit, changes);
    }
  }

  for (const commit of samples) {
    options.signal?.throwIfAborted();
    let changes: FileChange[];
    if (previous === undefined) {
      const paths: string[] = [];
      for await (const entry of withSignal(
        repo.tree(commit.oid).resolved().recursive(),
        options.signal,
      )) {
        if (entry.type === "blob" && isPathSelected(entry.path, selection))
          paths.push(entry.path);
      }
      paths.sort();
      const lines = await blamePaths(repo, commit, paths, options, store);
      changes = paths.map((path) => ({ path, lines: lines.get(path)! }));
      tracked = new Set(paths);
    } else {
      const delta =
        bulkDeltas?.get(commit.oid) ??
        (await withSignal(
          repo.diff(previous.oid, commit.oid).resolved(),
          options.signal,
        ).all());
      changes = await changesSince(
        repo,
        commit,
        delta,
        tracked,
        selection,
        options,
        store,
      );
    }
    previous = commit;
    yield { commit, changes };
  }
}

async function changesSince(
  repo: Repository,
  commit: Commit,
  delta: readonly Change[],
  tracked: Set<string>,
  selection: PathSelection,
  options: HistoryOptions,
  store?: Store,
): Promise<FileChange[]> {
  const additions = new Set<string>();
  const removals = new Set<string>();
  for (const change of delta) {
    if (change.status === "deleted") {
      if (tracked.has(change.path)) removals.add(change.path);
      continue;
    }
    if (change.previousPath !== undefined && tracked.has(change.previousPath))
      removals.add(change.previousPath);
    if (isPathSelected(change.path, selection)) additions.add(change.path);
  }

  const cachedForCommit = store?.getBlamesForCommit(
    commit.oid,
    options.ignoreWhitespace,
    options.blameCacheScope,
  );
  if (cachedForCommit !== undefined) {
    for (const path of cachedForCommit.keys()) {
      if (isPathSelected(path, selection) && !removals.has(path)) {
        additions.add(path);
      }
    }
  }

  const blobs = new Set<string>();
  const prefetched = new Map<string, Map<string, number>>();
  const unknown: string[] = [];
  for (const path of additions) {
    const cached =
      cachedForCommit?.get(path) ??
      store?.getBlame(
        commit.oid,
        path,
        options.ignoreWhitespace,
        options.blameCacheScope,
      );
    if (cached !== undefined) {
      blobs.add(path);
      prefetched.set(path, cached);
    } else {
      unknown.push(path);
    }
  }
  if (unknown.length > 0) {
    for (const path of await blobsAt(repo, commit.oid, unknown, options.signal))
      blobs.add(path);
  }
  const paths: string[] = [];
  for (const path of additions) {
    if (blobs.has(path)) paths.push(path);
    else if (tracked.has(path)) removals.add(path);
  }
  paths.sort();

  const lines = await blamePaths(
    repo,
    commit,
    paths,
    options,
    store,
    prefetched,
  );
  const changes: FileChange[] = [];
  for (const path of removals) {
    changes.push({ path, lines: null });
    tracked.delete(path);
  }
  for (const path of paths) {
    changes.push({ path, lines: lines.get(path)! });
    tracked.add(path);
  }
  return changes.sort(comparePaths);
}

async function blobsAt(
  repo: Repository,
  oid: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  const blobs = new Set<string>();
  for (let offset = 0; offset < paths.length; offset += TREE_CHUNK_SIZE) {
    const chunk = paths.slice(offset, offset + TREE_CHUNK_SIZE);
    for await (const entry of withSignal(
      repo
        .tree(oid)
        .resolved()
        .paths(...chunk),
      signal,
    ))
      if (entry.type === "blob") blobs.add(entry.path);
  }
  return blobs;
}

async function blamePaths(
  repo: Repository,
  commit: Commit,
  paths: readonly string[],
  options: HistoryOptions,
  store?: Store,
  prefetched?: ReadonlyMap<string, Map<string, number>>,
): Promise<Map<string, Map<string, number>>> {
  const results = new Map<string, Map<string, number>>();
  options.signal?.throwIfAborted();
  if (paths.length === 0) return results;

  const pending: string[] = [];
  for (const path of paths) {
    const cached =
      prefetched?.get(path) ??
      store?.getBlame(
        commit.oid,
        path,
        options.ignoreWhitespace,
        options.blameCacheScope,
      );
    if (cached !== undefined) results.set(path, new Map(cached));
    else pending.push(path);
  }
  if (pending.length === 0) return results;

  const controller = new AbortController();
  const forwardAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", forwardAbort, { once: true });
  let failure: { error: unknown } | undefined;
  let cursor = 0;

  const work = async () => {
    while (failure === undefined) {
      const index = cursor++;
      if (index >= pending.length) return;
      const path = pending[index]!;
      try {
        const lines = new Map<string, number>();
        let query = repo.blame(commit.oid, path).resolved();
        if (options.ignoreWhitespace) query = query.ignoreWhitespace();
        query = query.signal(controller.signal);
        for await (const group of query)
          lines.set(
            group.commit,
            (lines.get(group.commit) ?? 0) + group.lineCount,
          );
        results.set(path, lines);
        store?.putBlame(
          commit.oid,
          path,
          options.ignoreWhitespace,
          lines,
          options.blameCacheScope,
        );
      } catch (error) {
        if (failure === undefined) {
          failure = { error };
          controller.abort(error);
        }
        return;
      }
    }
  };

  const workerCount = Math.min(
    Math.max(1, Math.floor(options.workers)),
    pending.length,
  );
  try {
    await Promise.all(Array.from({ length: workerCount }, work));
  } finally {
    options.signal?.removeEventListener("abort", forwardAbort);
  }
  if (failure !== undefined) throw failure.error;
  return results;
}
