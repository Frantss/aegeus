import type { Commit, Repository } from "../git";
import type { Store } from "../storage";
import { ChangeIndex } from "../collections/changes";
import {
  analyzeHistory,
  collectHistoryWithStore,
  ensureCommits,
  type History,
  type HistoryOptions,
} from "../analysis/history";

const CHANGE_GROUP_SIZE = 256;

export async function collectHistory(
  repo: Repository,
  store: Store,
  options: HistoryOptions,
): Promise<History> {
  if (await repo.isHistoryCacheable(options.signal))
    return collectHistoryWithStore(repo, store, options);
  return analyzeHistory(repo, options);
}

export async function collectChanges(
  repo: Repository,
  store: Store,
  options: { ref: string; signal?: AbortSignal },
): Promise<ChangeIndex> {
  options.signal?.throwIfAborted();
  const tip = await repo.resolve(`${options.ref}^{commit}`);
  if (!(await repo.isHistoryCacheable(options.signal)))
    return collectFreshChanges(repo, tip, options.signal);
  const commits = await ensureCommits(repo, store, tip, options.signal);
  if (!commits.has(tip))
    throw new Error(`Commit ${tip} is not reachable from ${options.ref}`);
  await persistChanges(repo, store, tip, commits, options.signal);
  options.signal?.throwIfAborted();
  return ChangeIndex.from(store.changes(tip));
}

async function collectFreshChanges(
  repo: Repository,
  tip: string,
  signal?: AbortSignal,
): Promise<ChangeIndex> {
  const rows: { commit: string; path: string }[] = [];
  const query: { signal?: AbortSignal } =
    signal === undefined ? {} : { signal };
  for await (const row of repo.fileChanges(tip, query)) {
    signal?.throwIfAborted();
    for (const path of row.paths) rows.push({ commit: row.commit, path });
  }
  signal?.throwIfAborted();
  return ChangeIndex.from(rows);
}

async function persistChanges(
  repo: Repository,
  store: Store,
  tip: string,
  commits: Map<string, Commit>,
  signal?: AbortSignal,
): Promise<void> {
  const chain = firstParentChain(commits, tip);
  const boundary =
    chain === undefined ? undefined : completeChangesPrefix(store, chain);
  if (boundary === tip) return;

  const query: { exclude?: string; signal?: AbortSignal } = {};
  if (boundary !== undefined) query.exclude = boundary;
  if (signal !== undefined) query.signal = signal;

  const rows: { commit: string; paths: string[] }[] = [];
  for await (const row of repo.fileChanges(tip, query)) {
    signal?.throwIfAborted();
    rows.push({ commit: row.commit, paths: row.paths });
  }
  rows.reverse();
  for (let offset = 0; offset < rows.length; offset += CHANGE_GROUP_SIZE) {
    signal?.throwIfAborted();
    store.putChanges(rows.slice(offset, offset + CHANGE_GROUP_SIZE));
  }
}

function firstParentChain(
  commits: Map<string, Commit>,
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

function completeChangesPrefix(
  store: Store,
  chainNewestFirst: readonly string[],
): string | undefined {
  let boundary: string | undefined;
  for (let index = chainNewestFirst.length - 1; index >= 0; index--) {
    const oid = chainNewestFirst[index]!;
    if (!store.hasChanges(oid)) break;
    boundary = oid;
  }
  return boundary;
}
