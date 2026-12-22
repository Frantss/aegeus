import { createHash } from "node:crypto";
import {
  analyzeHistory,
  collectHistoryWithStore,
  type HistoryOptions,
  type Snapshot,
} from "../analysis/history";
import { isPathSelected } from "../analysis/files";
import { GitError, type Commit, type Repository } from "../git";
import type { Store } from "../storage";
import {
  UNKNOWN_OWNER,
  UNKNOWN_OWNER_KEY,
  type Anchor,
  type ChangeEvent,
  type CollectSharedInputsOptions,
  type EventCoverage,
  type EventInputs,
  type OwnerIdentity,
  type OwnershipCoverage,
  type OwnershipInputs,
  type SharedAnalysisInputs,
} from "./contracts";

const DEFAULT_WORKERS = 2;
const CHANGE_BATCH_SIZE = 256;
const SINGLE_SNAPSHOT_INTERVAL = Number.MAX_SAFE_INTEGER;
const INSIGHTS_BLAME_SCOPE = "insights-v1";
const EMAIL_PATTERN = /[^\s<>()]+@[^\s<>()]+/g;
const REDACTED_EMAIL = "[redacted]";
const MISSING_BLAME_PATTERN = /no such|not found|does not exist|missing/i;

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function signalIsAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function epochMilliseconds(date: Date, field: string): number {
  const value = date.getTime();
  if (!Number.isSafeInteger(value))
    throw new RangeError(`Commit ${field} is not a valid timestamp`);
  return value;
}

function resolveWorkers(workers: number | undefined): number {
  const value = workers ?? DEFAULT_WORKERS;
  if (!Number.isFinite(value) || value < 1)
    throw new RangeError("Expected at least one worker");
  return Math.floor(value);
}

function normalizedName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function opaqueIdentityKey(kind: "email" | "name", value: string): string {
  return createHash("sha256")
    .update(kind)
    .update("\0")
    .update(value)
    .digest("hex");
}

function fallbackDisplayName(key: string): string {
  if (key === UNKNOWN_OWNER_KEY) return UNKNOWN_OWNER.displayName;
  return `Unknown (${key.slice(0, 8)})`;
}

function sanitizeDisplayName(rawName: string, key: string): string {
  const withoutEmails = rawName
    .replace(EMAIL_PATTERN, " ")
    .replace(/[<>()[\]{}"'.,;:]/g, " ")
    .trim();
  if (withoutEmails.length === 0) return fallbackDisplayName(key);
  return rawName.replace(EMAIL_PATTERN, REDACTED_EMAIL);
}

function isMissingBlameError(error: unknown): boolean {
  return (
    error instanceof GitError &&
    error.exitCode === 128 &&
    MISSING_BLAME_PATTERN.test(error.stderr)
  );
}

function mostFrequentName(
  counts: ReadonlyMap<string, number>,
): string | undefined {
  let bestName: string | undefined;
  let bestCount = -1;
  for (const [name, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && (bestName === undefined || name < bestName))
    ) {
      bestName = name;
      bestCount = count;
    }
  }
  return bestName;
}

interface IdentityRegistry {
  authorForCommit(oid: string): OwnerIdentity;
  identityForOrigin(oid: string): OwnerIdentity;
}

function createIdentityRegistry(
  commits: ReadonlyMap<string, Commit>,
): IdentityRegistry {
  const keyByCommit = new Map<string, string>();
  const keys = new Set<string>();
  const namesByKey = new Map<string, Map<string, number>>();

  for (const [oid, commit] of commits) {
    const email = commit.author.email.trim().toLowerCase();
    const rawName = commit.author.name.trim();
    const normalized = normalizedName(commit.author.name);
    const key =
      email.length > 0
        ? opaqueIdentityKey("email", email)
        : normalized.length > 0
          ? opaqueIdentityKey("name", normalized)
          : UNKNOWN_OWNER_KEY;
    keyByCommit.set(oid, key);
    if (key === UNKNOWN_OWNER_KEY) continue;
    keys.add(key);
    if (rawName.length === 0) continue;
    let counts = namesByKey.get(key);
    if (counts === undefined) {
      counts = new Map<string, number>();
      namesByKey.set(key, counts);
    }
    counts.set(rawName, (counts.get(rawName) ?? 0) + 1);
  }

  const identityByKey = new Map<string, OwnerIdentity>();
  identityByKey.set(UNKNOWN_OWNER_KEY, UNKNOWN_OWNER);
  for (const key of keys) {
    const counts = namesByKey.get(key);
    const rawName = counts === undefined ? undefined : mostFrequentName(counts);
    identityByKey.set(
      key,
      Object.freeze({
        key,
        displayName:
          rawName === undefined
            ? fallbackDisplayName(key)
            : sanitizeDisplayName(rawName, key),
      }),
    );
  }

  const identityOrUnknown = (key: string | undefined): OwnerIdentity => {
    if (key === undefined) return UNKNOWN_OWNER;
    return identityByKey.get(key) ?? UNKNOWN_OWNER;
  };

  return {
    authorForCommit(oid: string): OwnerIdentity {
      return identityOrUnknown(keyByCommit.get(oid));
    },
    identityForOrigin(oid: string): OwnerIdentity {
      return identityOrUnknown(keyByCommit.get(oid));
    },
  };
}

function firstParentChain(
  commits: ReadonlyMap<string, Commit>,
  tip: string,
): string[] | undefined {
  const chain: string[] = [];
  const seen = new Set<string>();
  let oid: string | undefined = tip;
  while (oid !== undefined) {
    if (seen.has(oid)) return undefined;
    const commit = commits.get(oid);
    if (commit === undefined) return undefined;
    seen.add(oid);
    chain.push(oid);
    oid = commit.parents[0];
  }
  return chain;
}

async function collectFirstParentChanges(
  repo: Repository,
  store: Store | undefined,
  cacheable: boolean,
  tip: string,
  chainNewestFirst: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, string[]>> {
  const rowsByCommit = new Map<string, string[]>();

  if (cacheable && store !== undefined) {
    let boundary: string | undefined;
    for (let index = chainNewestFirst.length - 1; index >= 0; index--) {
      const oid = chainNewestFirst[index]!;
      if (!store.hasChanges(oid)) break;
      boundary = oid;
    }

    if (boundary !== tip) {
      const query: { exclude?: string; signal?: AbortSignal } = {};
      if (boundary !== undefined) query.exclude = boundary;
      if (signal !== undefined) query.signal = signal;
      const fetched: { commit: string; paths: string[] }[] = [];
      for await (const row of repo.fileChanges(tip, query)) {
        signal?.throwIfAborted();
        fetched.push({ commit: row.commit, paths: row.paths });
      }
      signal?.throwIfAborted();
      for (
        let offset = 0;
        offset < fetched.length;
        offset += CHANGE_BATCH_SIZE
      ) {
        signal?.throwIfAborted();
        store.putChanges(fetched.slice(offset, offset + CHANGE_BATCH_SIZE));
      }
    }

    for (const row of store.changes(tip)) {
      let paths = rowsByCommit.get(row.commit);
      if (paths === undefined) {
        paths = [];
        rowsByCommit.set(row.commit, paths);
      }
      paths.push(row.path);
    }
    return rowsByCommit;
  }

  const query: { signal?: AbortSignal } =
    signal === undefined ? {} : { signal };
  for await (const row of repo.fileChanges(tip, query)) {
    signal?.throwIfAborted();
    rowsByCommit.set(row.commit, [...row.paths]);
  }
  signal?.throwIfAborted();
  return rowsByCommit;
}

async function collectAnchorPaths(
  repo: Repository,
  tip: string,
  selection: CollectSharedInputsOptions["selection"],
  signal?: AbortSignal,
): Promise<string[]> {
  let tree = repo.tree(tip).resolved().recursive();
  if (signal !== undefined) tree = tree.signal(signal);
  const paths: string[] = [];
  for await (const entry of tree) {
    signal?.throwIfAborted();
    if (entry.type === "blob" && isPathSelected(entry.path, selection))
      paths.push(entry.path);
  }
  signal?.throwIfAborted();
  paths.sort(compareStrings);
  return paths;
}

function collectEvents(
  commits: ReadonlyMap<string, Commit>,
  chainNewestFirst: readonly string[],
  rowsByCommit: ReadonlyMap<string, readonly string[]>,
  selection: CollectSharedInputsOptions["selection"],
  maxCommitFiles: number,
  registry: IdentityRegistry,
): EventInputs {
  const touch: ChangeEvent[] = [];
  const cochange: ChangeEvent[] = [];
  let mergeCommits = 0;
  let emptyCommits = 0;
  let oversizedCommits = 0;

  for (let index = chainNewestFirst.length - 1; index >= 0; index--) {
    const oid = chainNewestFirst[index]!;
    const commit = commits.get(oid);
    if (commit === undefined)
      throw new Error(`Missing commit metadata for ${oid}`);
    const committedAt = epochMilliseconds(commit.committedAt, "committedAt");
    const isMerge = commit.parents.length > 1;
    if (isMerge) mergeCommits++;

    const selected = new Set<string>();
    for (const path of rowsByCommit.get(oid) ?? []) {
      if (isPathSelected(path, selection)) selected.add(path);
    }
    const paths = [...selected].sort(compareStrings);
    if (paths.length === 0) {
      emptyCommits++;
      continue;
    }

    const event: ChangeEvent = {
      commit: oid,
      committedAt,
      author: registry.authorForCommit(oid),
      isMerge,
      paths,
    };
    touch.push(event);
    if (isMerge) continue;
    if (paths.length > maxCommitFiles) {
      oversizedCommits++;
      continue;
    }
    cochange.push(event);
  }

  const coverage: EventCoverage = {
    totalCommits: chainNewestFirst.length,
    mergeCommits,
    emptyCommits,
    oversizedCommits,
    touchEventCount: touch.length,
    cochangeEventCount: cochange.length,
    maxCommitFiles,
  };
  return { touch, cochange, coverage };
}

async function blameFile(
  repo: Repository,
  revision: string,
  path: string,
  ignoreWhitespace: boolean,
  signal?: AbortSignal,
): Promise<Map<string, number>> {
  let query = repo.blame(revision, path).resolved();
  if (ignoreWhitespace) query = query.ignoreWhitespace();
  if (signal !== undefined) query = query.signal(signal);
  const lines = new Map<string, number>();
  for await (const group of query) {
    signal?.throwIfAborted();
    lines.set(group.commit, (lines.get(group.commit) ?? 0) + group.lineCount);
  }
  signal?.throwIfAborted();
  return lines;
}

type FallbackBlameResult =
  | {
      readonly kind: "attributed";
      readonly lines: ReadonlyMap<string, number>;
      readonly reused: boolean;
    }
  | { readonly kind: "missing" };

interface FallbackBlameInput {
  readonly repo: Repository;
  readonly store: Store | undefined;
  readonly cacheable: boolean;
  readonly tip: string;
  readonly paths: readonly string[];
  readonly ignoreWhitespace: boolean;
  readonly cachedTipPaths: ReadonlySet<string> | undefined;
  readonly workers: number;
  readonly signal: AbortSignal | undefined;
}

async function blamePathsWithFallback(
  input: FallbackBlameInput,
): Promise<Map<string, FallbackBlameResult>> {
  const results = new Map<string, FallbackBlameResult>();
  if (input.paths.length === 0) return results;
  input.signal?.throwIfAborted();

  const controller = new AbortController();
  const forwardAbort = () => controller.abort(input.signal?.reason);
  input.signal?.addEventListener("abort", forwardAbort, { once: true });
  let failure: { error: unknown } | undefined;
  let cursor = 0;

  const work = async () => {
    while (failure === undefined && !signalIsAborted(input.signal)) {
      const index = cursor++;
      if (index >= input.paths.length) return;
      const path = input.paths[index]!;
      try {
        const cached =
          input.cacheable &&
          input.store !== undefined &&
          input.cachedTipPaths?.has(path) === true
            ? input.store.getBlame(
                input.tip,
                path,
                input.ignoreWhitespace,
                INSIGHTS_BLAME_SCOPE,
              )
            : undefined;
        if (cached !== undefined) {
          results.set(path, {
            kind: "attributed",
            lines: cached,
            reused: true,
          });
          continue;
        }
        let lines: Map<string, number>;
        try {
          lines = await blameFile(
            input.repo,
            input.tip,
            path,
            input.ignoreWhitespace,
            controller.signal,
          );
        } catch (error) {
          if (signalIsAborted(input.signal) || failure !== undefined) return;
          if (isMissingBlameError(error)) {
            results.set(path, { kind: "missing" });
            continue;
          }
          throw error;
        }
        if (input.cacheable && input.store !== undefined)
          input.store.putBlame(
            input.tip,
            path,
            input.ignoreWhitespace,
            lines,
            INSIGHTS_BLAME_SCOPE,
          );
        results.set(path, {
          kind: "attributed",
          lines,
          reused: false,
        });
      } catch (error) {
        if (signalIsAborted(input.signal)) return;
        if (failure === undefined) {
          failure = { error };
          controller.abort(error);
        }
        return;
      }
    }
  };

  const workerCount = Math.min(
    Math.max(1, Math.floor(input.workers)),
    input.paths.length,
  );
  try {
    await Promise.all(Array.from({ length: workerCount }, work));
  } finally {
    input.signal?.removeEventListener("abort", forwardAbort);
  }
  input.signal?.throwIfAborted();
  if (failure !== undefined) throw failure.error;
  return results;
}

function sortedCounts(
  counts: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const entries = [...counts].sort(([left], [right]) =>
    compareStrings(left, right),
  );
  return new Map(entries);
}

function emptyOwnership(ignoreWhitespace: boolean): OwnershipInputs {
  const coverage: OwnershipCoverage = {
    blameRowsReused: 0,
    blameRowsFallback: 0,
    missingFiles: [],
    unknownLines: 0,
    ignoreWhitespace,
  };
  return {
    owners: new Map(),
    linesByFile: new Map(),
    coverage,
  };
}

export async function collectSharedInputs(
  options: CollectSharedInputsOptions & {
    readonly includeOwnership?: boolean;
    readonly workers?: number;
  },
): Promise<SharedAnalysisInputs> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const workers = resolveWorkers(options.workers);
  const store = options.store as Store | undefined;
  const repo = options.repository;
  const tip = await repo.resolve(`${options.ref}^{commit}`);
  signal?.throwIfAborted();

  const cacheable =
    store !== undefined && (await repo.isHistoryCacheable(signal));
  signal?.throwIfAborted();

  const historyOptions: HistoryOptions = {
    ref: tip,
    interval: SINGLE_SNAPSHOT_INTERVAL,
    include: options.selection.include,
    exclude: options.selection.exclude,
    allFiles: options.selection.allFiles,
    workers,
    ignoreWhitespace: options.ignoreWhitespace,
    blameAmbiguousRenames: true,
    blameCacheScope: INSIGHTS_BLAME_SCOPE,
    ...(signal === undefined ? {} : { signal }),
  };
  const history =
    cacheable && store !== undefined
      ? await collectHistoryWithStore(repo, store, historyOptions)
      : await analyzeHistory(repo, historyOptions);
  signal?.throwIfAborted();

  const anchorCommit = history.commits.get(tip);
  if (anchorCommit === undefined)
    throw new Error(`Commit ${tip} is not reachable from ${options.ref}`);
  const anchor: Anchor = {
    oid: tip,
    committedAt: epochMilliseconds(anchorCommit.committedAt, "committedAt"),
  };
  const registry = createIdentityRegistry(history.commits);
  const paths = await collectAnchorPaths(repo, tip, options.selection, signal);
  const chain = firstParentChain(history.commits, tip);
  if (chain === undefined)
    throw new Error(`Unable to trace first-parent history from ${options.ref}`);
  const rowsByCommit = await collectFirstParentChanges(
    repo,
    store,
    cacheable,
    tip,
    chain,
    signal,
  );
  const events = collectEvents(
    history.commits,
    chain,
    rowsByCommit,
    options.selection,
    options.config.maxCommitFiles,
    registry,
  );

  if (options.includeOwnership === false)
    return {
      anchor,
      paths,
      events,
      ownership: emptyOwnership(options.ignoreWhitespace),
    };

  let cachedTipPaths: ReadonlySet<string> | undefined;
  if (
    cacheable &&
    store !== undefined &&
    store.hasBlameForCommit(tip, options.ignoreWhitespace, INSIGHTS_BLAME_SCOPE)
  ) {
    const cached = store.getBlamesForCommit(
      tip,
      options.ignoreWhitespace,
      INSIGHTS_BLAME_SCOPE,
    );
    if (cached !== undefined) cachedTipPaths = new Set(cached.keys());
  }

  let snapshot: Snapshot | undefined;
  try {
    for await (const candidate of history.snapshots) {
      signal?.throwIfAborted();
      if (candidate.commit.oid === tip) snapshot = candidate;
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!isMissingBlameError(error)) throw error;
    snapshot = undefined;
  }
  signal?.throwIfAborted();

  const snapshotLines = new Map<string, ReadonlyMap<string, number>>();
  if (snapshot !== undefined) {
    for (const change of snapshot.changes) {
      if (change.lines !== null) snapshotLines.set(change.path, change.lines);
    }
  }

  let blameRowsReused = 0;
  let blameRowsFallback = 0;
  const attributed = new Map<string, ReadonlyMap<string, number>>();
  for (const path of paths) {
    const lines = snapshotLines.get(path);
    if (lines === undefined) continue;
    attributed.set(path, lines);
    if (cachedTipPaths?.has(path)) blameRowsReused++;
    else blameRowsFallback++;
  }
  const fallbackPaths = paths.filter((path) => !snapshotLines.has(path));
  const fallbackResults = await blamePathsWithFallback({
    repo,
    store,
    cacheable,
    tip,
    paths: fallbackPaths,
    ignoreWhitespace: options.ignoreWhitespace,
    cachedTipPaths,
    workers,
    signal,
  });
  const missingFiles: string[] = [];
  for (const path of fallbackPaths) {
    const result = fallbackResults.get(path);
    if (result === undefined || result.kind === "missing") {
      missingFiles.push(path);
      continue;
    }
    attributed.set(path, result.lines);
    if (result.reused) blameRowsReused++;
    else blameRowsFallback++;
  }

  let unknownLines = 0;
  const linesByFile = new Map<string, ReadonlyMap<string, number>>();
  const ownersByKey = new Map<string, OwnerIdentity>();
  for (const path of paths) {
    const originLines = attributed.get(path);
    if (originLines === undefined) continue;
    const fileOwners = new Map<string, number>();
    for (const [originOid, lineCount] of originLines) {
      if (lineCount <= 0) continue;
      const identity = registry.identityForOrigin(originOid);
      fileOwners.set(
        identity.key,
        (fileOwners.get(identity.key) ?? 0) + lineCount,
      );
      ownersByKey.set(identity.key, identity);
      if (identity.key === UNKNOWN_OWNER_KEY) unknownLines += lineCount;
    }
    linesByFile.set(path, sortedCounts(fileOwners));
  }

  const owners = new Map(
    [...ownersByKey].sort(([left], [right]) => compareStrings(left, right)),
  );
  const ownership: OwnershipInputs = {
    owners,
    linesByFile,
    coverage: {
      blameRowsReused,
      blameRowsFallback,
      missingFiles,
      unknownLines,
      ignoreWhitespace: options.ignoreWhitespace,
    },
  };
  return { anchor, paths, events, ownership };
}
