import type { Commit, CommitPatch, DiffHunk, PatchFile } from "../git/driver";
import type { Repository } from "../git";
import type { Store } from "../storage";
import {
  buildDiffPathspecs,
  isPathSelected,
  type PathSelection,
} from "./files";
import type { FileChange, HistoryOptions, Snapshot } from "./history";

const MAX_DIFF_WORKERS = 4;
const GITLINK_MODE = "160000";

interface FileState {
  readonly blobOid: string;
  readonly lines: Uint32Array;
  readonly ambiguous?: boolean;
}

type TreeState = Map<string, FileState>;

function comparePaths(left: FileChange, right: FileChange): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

function topologicalOrder(commits: ReadonlyMap<string, Commit>): {
  order: string[];
  childCount: Map<string, number>;
} {
  const children = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  const childCount = new Map<string, number>();

  for (const oid of commits.keys()) {
    inDegree.set(oid, 0);
    childCount.set(oid, 0);
  }

  for (const [oid, commit] of commits) {
    let degree = 0;
    const seenParents = new Set<string>();
    for (const parent of commit.parents) {
      if (!commits.has(parent) || seenParents.has(parent)) continue;
      seenParents.add(parent);
      degree++;
      let list = children.get(parent);
      if (list === undefined) {
        list = [];
        children.set(parent, list);
      }
      list.push(oid);
      childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
    }
    inDegree.set(oid, degree);
  }

  const queue: string[] = [];
  for (const [oid, degree] of inDegree) {
    if (degree === 0) queue.push(oid);
  }

  const order: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const oid = queue[head++]!;
    order.push(oid);
    const nextList = children.get(oid);
    if (nextList === undefined) continue;
    for (const child of nextList) {
      const nextDegree = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, nextDegree);
      if (nextDegree === 0) queue.push(child);
    }
  }

  return { order, childCount };
}

function applyHunks(
  oldLines: Uint32Array,
  hunks: readonly DiffHunk[],
  commitId: number,
): Uint32Array | undefined {
  if (hunks.length === 0) return oldLines;
  let delta = 0;
  for (const hunk of hunks) delta += hunk.newCount - hunk.oldCount;
  const newLength = oldLines.length + delta;
  if (newLength < 0) return undefined;

  const next = new Uint32Array(newLength);
  let oldPos = 0;
  let newPos = 0;

  for (const hunk of hunks) {
    const oldIdx = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (oldIdx < oldPos || oldIdx + hunk.oldCount > oldLines.length)
      return undefined;
    const unchanged = oldIdx - oldPos;
    if (unchanged > 0) {
      next.set(oldLines.subarray(oldPos, oldIdx), newPos);
      newPos += unchanged;
    }
    if (hunk.newCount > 0) {
      next.fill(commitId, newPos, newPos + hunk.newCount);
      newPos += hunk.newCount;
    }
    oldPos = oldIdx + hunk.oldCount;
  }

  const tail = oldLines.length - oldPos;
  if (tail > 0) {
    if (newPos + tail !== newLength) return undefined;
    next.set(oldLines.subarray(oldPos), newPos);
  } else if (newPos !== newLength) {
    return undefined;
  }

  return next;
}

function totalAddedLines(hunks: readonly DiffHunk[] | undefined): number {
  if (hunks === undefined || hunks.length === 0) return 0;
  let total = 0;
  for (const hunk of hunks) total += hunk.newCount;
  return total;
}

function summarizeLines(
  lines: Uint32Array,
  idToOid: readonly string[],
): Map<string, number> {
  const byId = new Map<number, number>();
  for (let i = 0; i < lines.length; i++) {
    const id = lines[i]!;
    byId.set(id, (byId.get(id) ?? 0) + 1);
  }
  const result = new Map<string, number>();
  for (const [id, count] of byId) {
    result.set(idToOid[id]!, count);
  }
  return result;
}

async function blameToLineArray(
  repo: Repository,
  commitOid: string,
  path: string,
  ignoreWhitespace: boolean,
  oidToId: Map<string, number>,
  idToOid: string[],
  signal?: AbortSignal,
): Promise<Uint32Array> {
  let query = repo.blame(commitOid, path).resolved();
  if (ignoreWhitespace) query = query.ignoreWhitespace();
  if (signal !== undefined) query = query.signal(signal);

  const groups: { commitId: number; finalLine: number; lineCount: number }[] =
    [];
  let maxLine = 0;
  for await (const group of query) {
    let commitId = oidToId.get(group.commit);
    if (commitId === undefined) {
      commitId = idToOid.length;
      idToOid.push(group.commit);
      oidToId.set(group.commit, commitId);
    }
    const end = group.finalLine - 1 + group.lineCount;
    if (end > maxLine) maxLine = end;
    groups.push({
      commitId,
      finalLine: group.finalLine,
      lineCount: group.lineCount,
    });
  }

  const lines = new Uint32Array(maxLine);
  for (const group of groups) {
    lines.fill(
      group.commitId,
      group.finalLine - 1,
      group.finalLine - 1 + group.lineCount,
    );
  }
  return lines;
}

async function fetchAllPatches(
  repo: Repository,
  commits: ReadonlyMap<string, Commit>,
  nonMerges: readonly string[],
  merges: readonly string[],
  selection: PathSelection,
  options: HistoryOptions,
): Promise<{
  nonMergePatches: Map<string, CommitPatch>;
  mergeRawPatches: Map<string, CommitPatch>;
  prefetchedMergeDiffs: Map<string, Map<string, PatchFile>[]>;
  ambiguousPaths: Map<string, Set<string>>;
}> {
  const nonMergePatches = new Map<string, CommitPatch>();
  const mergeRawPatches = new Map<string, CommitPatch>();
  const prefetchedMergeDiffs = new Map<string, Map<string, PatchFile>[]>();
  const ambiguousPaths = new Map<string, Set<string>>();

  const maxWorkers = Math.min(
    Math.max(1, Math.floor(options.workers)),
    MAX_DIFF_WORKERS,
  );
  const pathspecs = options.blameAmbiguousRenames
    ? []
    : buildDiffPathspecs(selection);
  const pathFilter = (path: string) => isPathSelected(path, selection);

  const tasks: (() => Promise<void>)[] = [];

  if (merges.length > 0) {
    tasks.push(async () => {
      const pairs: [string, string][] = [];
      for (const oid of merges) {
        const firstParent = commits.get(oid)!.parents[0];
        if (firstParent !== undefined && commits.has(firstParent)) {
          pairs.push([oid, firstParent]);
        }
      }
      if (pairs.length === 0) return;
      for await (const patch of repo.diffTrees({
        pairs,
        withHunks: false,
        detectRenames: false,
        ...(pathspecs.length > 0 ? { pathspecs } : {}),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })) {
        mergeRawPatches.set(patch.commit, patch);
      }
    });

    tasks.push(async () => {
      const result = await prefetchMergeConflictDiffs(
        repo,
        commits,
        merges,
        selection,
        options,
      );
      for (const [k, v] of result) prefetchedMergeDiffs.set(k, v);
    });
  }

  if (nonMerges.length > 0) {
    const bucketCount = Math.min(maxWorkers, nonMerges.length);
    const buckets: string[][] = Array.from({ length: bucketCount }, () => []);
    for (let i = 0; i < nonMerges.length; i++) {
      buckets[i % bucketCount]!.push(nonMerges[i]!);
    }
    for (const bucket of buckets) {
      tasks.push(async () => {
        for await (const patch of repo.diffTrees({
          commits: bucket,
          withHunks: true,
          detectRenames: true,
          ignoreWhitespace: options.ignoreWhitespace,
          ...(pathspecs.length > 0 ? { pathspecs } : {}),
          pathFilter,
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        })) {
          nonMergePatches.set(patch.commit, patch);
        }
      });
    }
  }

  let cursor = 0;
  const runWorker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= tasks.length) return;
      await tasks[index]!();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(maxWorkers, tasks.length) }, runWorker),
  );

  if (options.blameAmbiguousRenames) {
    for (const patch of nonMergePatches.values()) {
      const sourceCount = patch.files.filter(
        (file) => file.status === "deleted" || file.status === "renamed",
      ).length;
      const destinationCount = patch.files.filter(
        (file) => file.status === "added" || file.status === "renamed",
      ).length;
      if (sourceCount < 2 || destinationCount < 2) continue;
      const paths = patch.files
        .filter(
          (file) =>
            file.status === "renamed" && isPathSelected(file.path, selection),
        )
        .map((file) => file.path);
      if (paths.length > 0) ambiguousPaths.set(patch.commit, new Set(paths));
    }
    const suspects = [...nonMergePatches.values()].filter(
      (patch) =>
        patch.files.some((file) => file.status === "added") &&
        patch.files.some(
          (file) =>
            (file.status === "added" || file.status === "renamed") &&
            isPathSelected(file.path, selection),
        ) &&
        patch.files.some(
          (file) => file.status === "deleted" || file.status === "renamed",
        ),
    );
    const originals = new Map(
      suspects.map((patch) => [
        patch.commit,
        new Map(patch.files.map((file) => [file.path, file])),
      ]),
    );
    for await (const patch of repo.diffTrees({
      commits: suspects.map((patch) => patch.commit),
      detectCopies: true,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })) {
      const original = originals.get(patch.commit);
      if (original === undefined) continue;
      for (const file of patch.files) {
        if (file.status !== "renamed" && file.status !== "copied") continue;
        const before = original.get(file.path);
        if (before === undefined || !isPathSelected(file.path, selection))
          continue;
        if (
          before.status === "added" ||
          (before.status === "renamed" &&
            before.previousPath !== file.previousPath)
        ) {
          let paths = ambiguousPaths.get(patch.commit);
          if (paths === undefined)
            ambiguousPaths.set(patch.commit, (paths = new Set()));
          paths.add(file.path);
        }
      }
    }
  }

  return {
    nonMergePatches,
    mergeRawPatches,
    prefetchedMergeDiffs,
    ambiguousPaths,
  };
}

function applyMergeParentGaps(
  target: Uint32Array,
  mergeCommitId: number,
  oldLines: Uint32Array,
  hunks: readonly DiffHunk[],
): void {
  let oldPos = 0;
  let newPos = 0;

  for (const hunk of hunks) {
    const oldIdx = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const gap = oldIdx - oldPos;
    if (gap > 0) {
      const limit = Math.min(
        gap,
        oldLines.length - oldPos,
        target.length - newPos,
      );
      for (let k = 0; k < limit; k++) {
        if (target[newPos + k] === mergeCommitId) {
          target[newPos + k] = oldLines[oldPos + k]!;
        }
      }
    }
    oldPos = oldIdx + hunk.oldCount;
    newPos += gap + hunk.newCount;
  }

  const tail = Math.min(oldLines.length - oldPos, target.length - newPos);
  for (let k = 0; k < tail; k++) {
    if (target[newPos + k] === mergeCommitId) {
      target[newPos + k] = oldLines[oldPos + k]!;
    }
  }
}

async function prefetchMergeConflictDiffs(
  repo: Repository,
  commits: ReadonlyMap<string, Commit>,
  merges: readonly string[],
  selection: PathSelection,
  options: HistoryOptions,
): Promise<Map<string, Map<string, PatchFile>[]>> {
  const result = new Map<string, Map<string, PatchFile>[]>();
  if (merges.length === 0) return result;

  const conflictPathsByMerge = new Map<string, Set<string>>();
  for await (const entry of repo.combinedMergeFiles({
    commits: merges,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })) {
    const selected = new Set<string>();
    for (const path of entry.paths) {
      if (isPathSelected(path, selection)) selected.add(path);
    }
    if (selected.size > 0) conflictPathsByMerge.set(entry.commit, selected);
  }

  if (conflictPathsByMerge.size === 0) return result;

  const pairs: [string, string][] = [];
  const pairOwner: string[] = [];
  const allConflictPaths = new Set<string>();

  for (const [mergeOid, paths] of conflictPathsByMerge) {
    for (const path of paths) allConflictPaths.add(path);
    const parents = commits
      .get(mergeOid)!
      .parents.filter((p) => commits.has(p));
    result.set(mergeOid, []);
    for (const parent of parents) {
      pairs.push([mergeOid, parent]);
      pairOwner.push(mergeOid);
    }
  }

  let pairIndex = 0;
  for await (const patch of repo.diffTrees({
    pairs,
    withHunks: true,
    detectRenames: true,
    ignoreWhitespace: options.ignoreWhitespace,
    pathFilter: (path) => allConflictPaths.has(path),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })) {
    const mergeOid = pairOwner[pairIndex++]!;
    const wanted = conflictPathsByMerge.get(mergeOid)!;
    const byPath = new Map<string, PatchFile>();
    for (const file of patch.files) {
      if (wanted.has(file.path)) byPath.set(file.path, file);
    }
    result.get(mergeOid)!.push(byPath);
  }

  return result;
}

async function resolveMergeConflicts(
  repo: Repository,
  mergeOid: string,
  mergeCommitId: number,
  parents: readonly string[],
  conflictEntries: readonly PatchFile[],
  stateByCommit: ReadonlyMap<string, TreeState>,
  prefetchedDiffs: Map<string, PatchFile>[] | undefined,
  options: HistoryOptions,
  oidToId: Map<string, number>,
  idToOid: string[],
): Promise<Map<string, FileState>> {
  const resolved = new Map<string, FileState>();
  const presentParents = parents.filter((parent) => stateByCommit.has(parent));
  const conflictPaths = new Set(conflictEntries.map((entry) => entry.path));

  let parentDiffs: Map<string, PatchFile>[];
  if (
    prefetchedDiffs !== undefined &&
    prefetchedDiffs.length === presentParents.length
  ) {
    parentDiffs = prefetchedDiffs;
  } else {
    parentDiffs = [];
    if (presentParents.length > 0) {
      const pairs: [string, string][] = presentParents.map((parent) => [
        mergeOid,
        parent,
      ]);
      for await (const patch of repo.diffTrees({
        pairs,
        withHunks: true,
        detectRenames: true,
        ignoreWhitespace: options.ignoreWhitespace,
        pathFilter: (path) => conflictPaths.has(path),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      })) {
        const byPath = new Map<string, PatchFile>();
        for (const file of patch.files) {
          if (conflictPaths.has(file.path)) byPath.set(file.path, file);
        }
        parentDiffs.push(byPath);
      }
    }
  }

  for (const entry of conflictEntries) {
    const path = entry.path;
    let newLength: number | undefined;

    for (let i = 0; i < presentParents.length; i++) {
      const parentTree = stateByCommit.get(presentParents[i]!)!;
      const diffEntry = parentDiffs[i]?.get(path);
      if (diffEntry === undefined) {
        const same = parentTree.get(path);
        if (same !== undefined) {
          newLength = same.lines.length;
          break;
        }
        continue;
      }
      if (diffEntry.status === "added" || diffEntry.status === "typeChanged") {
        newLength = totalAddedLines(diffEntry.hunks);
        break;
      }
      const sourcePath = diffEntry.previousPath ?? path;
      const oldState = parentTree.get(sourcePath);
      if (oldState !== undefined) {
        let delta = 0;
        for (const h of diffEntry.hunks ?? []) delta += h.newCount - h.oldCount;
        const candidate = oldState.lines.length + delta;
        if (candidate >= 0) {
          newLength = candidate;
          break;
        }
      }
    }

    if (newLength === undefined) {
      const lines = await blameToLineArray(
        repo,
        mergeOid,
        path,
        options.ignoreWhitespace,
        oidToId,
        idToOid,
        options.signal,
      );
      resolved.set(path, { blobOid: entry.newBlob, lines });
      continue;
    }

    const mergedLines = new Uint32Array(newLength).fill(mergeCommitId);

    for (let i = 0; i < presentParents.length; i++) {
      const parentTree = stateByCommit.get(presentParents[i]!)!;
      const diffEntry = parentDiffs[i]?.get(path);
      if (diffEntry === undefined) {
        const same = parentTree.get(path);
        if (same !== undefined && same.lines.length === newLength) {
          for (let k = 0; k < newLength; k++) {
            if (mergedLines[k] === mergeCommitId)
              mergedLines[k] = same.lines[k]!;
          }
        }
        continue;
      }
      if (
        diffEntry.status === "added" ||
        diffEntry.status === "deleted" ||
        diffEntry.status === "typeChanged"
      ) {
        continue;
      }
      const sourcePath = diffEntry.previousPath ?? path;
      const oldState = parentTree.get(sourcePath);
      if (oldState === undefined) continue;
      applyMergeParentGaps(
        mergedLines,
        mergeCommitId,
        oldState.lines,
        diffEntry.hunks ?? [],
      );
    }

    const ambiguous = presentParents.some((parent, index) => {
      const source = parentDiffs[index]?.get(path)?.previousPath ?? path;
      return stateByCommit.get(parent)?.get(source)?.ambiguous === true;
    });
    resolved.set(path, {
      blobOid: entry.newBlob,
      lines: mergedLines,
      ambiguous,
    });
  }

  return resolved;
}

export async function* collectForwardSnapshots(
  repo: Repository,
  commits: ReadonlyMap<string, Commit>,
  samples: readonly Commit[],
  options: HistoryOptions,
  store?: Store,
): AsyncGenerator<Snapshot> {
  options.signal?.throwIfAborted();
  if (samples.length === 0) return;

  const selection: PathSelection = options;
  const { order, childCount } = topologicalOrder(commits);

  const oidToId = new Map<string, number>();
  const idToOid: string[] = [];
  for (const oid of order) {
    oidToId.set(oid, idToOid.length);
    idToOid.push(oid);
  }

  const nonMerges: string[] = [];
  const merges: string[] = [];
  for (const oid of order) {
    const commit = commits.get(oid)!;
    const presentParents = commit.parents.filter((p) => commits.has(p));
    if (presentParents.length <= 1) nonMerges.push(oid);
    else merges.push(oid);
  }

  const {
    nonMergePatches,
    mergeRawPatches,
    prefetchedMergeDiffs,
    ambiguousPaths,
  } = await fetchAllPatches(
    repo,
    commits,
    nonMerges,
    merges,
    selection,
    options,
  );

  const sampleSet = new Set(samples.map((sample) => sample.oid));
  const stateByCommit = new Map<string, TreeState>();
  const remainingChildren = new Map(childCount);

  let previousSampleTree: TreeState | undefined;
  const pendingBlameWrites: {
    commit: string;
    path: string;
    ignoreWhitespace: boolean;
    lines: Map<string, number>;
    scope?: string;
  }[] = [];

  for (const oid of order) {
    options.signal?.throwIfAborted();
    const commit = commits.get(oid)!;
    const commitId = oidToId.get(oid)!;
    const presentParents = commit.parents.filter((p) => commits.has(p));

    let tree: TreeState;
    if (presentParents.length <= 1) {
      const parentOid = presentParents[0];
      const parentTree =
        parentOid === undefined ? undefined : stateByCommit.get(parentOid);
      tree = parentTree === undefined ? new Map() : new Map(parentTree);

      const patch = nonMergePatches.get(oid);
      if (patch !== undefined) {
        nonMergePatches.delete(oid);
        const ambiguous = ambiguousPaths.get(oid);
        for (const file of patch.files) {
          if (file.status === "deleted" || file.newMode === GITLINK_MODE) {
            tree.delete(file.path);
            if (file.previousPath !== undefined) tree.delete(file.previousPath);
            continue;
          }
          if (
            file.status === "renamed" &&
            file.previousPath !== undefined &&
            file.previousPath !== file.path
          ) {
            tree.delete(file.previousPath);
          }
          if (!isPathSelected(file.path, selection)) continue;

          if (file.status === "added" || file.status === "typeChanged") {
            const count = totalAddedLines(file.hunks);
            tree.set(file.path, {
              blobOid: file.newBlob,
              lines: new Uint32Array(count).fill(commitId),
              ambiguous: ambiguous?.has(file.path),
            });
            continue;
          }

          const sourcePath = file.previousPath ?? file.path;
          const prev = parentTree?.get(sourcePath);
          if (prev !== undefined && prev.blobOid === file.newBlob) {
            tree.set(
              file.path,
              ambiguous?.has(file.path) ? { ...prev, ambiguous: true } : prev,
            );
            continue;
          }

          let nextLines: Uint32Array | undefined;
          if (prev !== undefined) {
            nextLines = applyHunks(prev.lines, file.hunks ?? [], commitId);
          }
          if (nextLines === undefined) {
            nextLines = await blameToLineArray(
              repo,
              oid,
              file.path,
              options.ignoreWhitespace,
              oidToId,
              idToOid,
              options.signal,
            );
          }
          tree.set(file.path, {
            blobOid: file.newBlob,
            lines: nextLines,
            ambiguous: prev?.ambiguous || ambiguous?.has(file.path),
          });
        }
      }
    } else {
      const firstParentTree = stateByCommit.get(presentParents[0]!)!;
      tree = new Map(firstParentTree);

      const rawPatch = mergeRawPatches.get(oid);
      if (rawPatch !== undefined) {
        mergeRawPatches.delete(oid);
        const conflicts: PatchFile[] = [];

        for (const file of rawPatch.files) {
          if (file.status === "deleted" || file.newMode === GITLINK_MODE) {
            tree.delete(file.path);
            continue;
          }
          if (!isPathSelected(file.path, selection)) continue;

          let matched: FileState | undefined;
          for (let i = 1; i < presentParents.length; i++) {
            const candidate = stateByCommit
              .get(presentParents[i]!)
              ?.get(file.path);
            if (candidate !== undefined && candidate.blobOid === file.newBlob) {
              matched = candidate;
              break;
            }
          }

          if (matched !== undefined) {
            tree.set(file.path, matched);
          } else {
            conflicts.push(file);
          }
        }

        if (conflicts.length > 0) {
          const prefetched = prefetchedMergeDiffs.get(oid);
          prefetchedMergeDiffs.delete(oid);
          const resolved = await resolveMergeConflicts(
            repo,
            oid,
            commitId,
            presentParents,
            conflicts,
            stateByCommit,
            prefetched,
            options,
            oidToId,
            idToOid,
          );
          for (const [path, state] of resolved) tree.set(path, state);
        }
      }
    }

    if ((remainingChildren.get(oid) ?? 0) > 0) {
      stateByCommit.set(oid, tree);
    }

    const seenParents = new Set<string>();
    for (const parent of presentParents) {
      if (seenParents.has(parent)) continue;
      seenParents.add(parent);
      const nextCount = (remainingChildren.get(parent) ?? 1) - 1;
      remainingChildren.set(parent, nextCount);
      if (nextCount <= 0) stateByCommit.delete(parent);
    }

    if (sampleSet.has(oid)) {
      if (options.blameAmbiguousRenames) {
        const ambiguousFiles = [...tree].filter(([, state]) => state.ambiguous);
        let cursor = 0;
        const resolve = async () => {
          for (;;) {
            const entry = ambiguousFiles[cursor++];
            if (entry === undefined) return;
            const [path, state] = entry;
            const lines = await blameToLineArray(
              repo,
              oid,
              path,
              options.ignoreWhitespace,
              oidToId,
              idToOid,
              options.signal,
            );
            tree.set(path, { blobOid: state.blobOid, lines });
          }
        };
        await Promise.all(
          Array.from(
            { length: Math.min(options.workers, ambiguousFiles.length) },
            resolve,
          ),
        );
      }
      const changes: FileChange[] = [];
      if (previousSampleTree === undefined) {
        for (const [path, state] of tree) {
          const lines = summarizeLines(state.lines, idToOid);
          changes.push({ path, lines });
          if (store !== undefined) {
            pendingBlameWrites.push({
              commit: oid,
              path,
              ignoreWhitespace: options.ignoreWhitespace,
              lines,
              ...(options.blameCacheScope === undefined
                ? {}
                : { scope: options.blameCacheScope }),
            });
          }
        }
      } else {
        for (const path of previousSampleTree.keys()) {
          if (!tree.has(path)) changes.push({ path, lines: null });
        }
        for (const [path, state] of tree) {
          if (previousSampleTree.get(path) === state) continue;
          const lines = summarizeLines(state.lines, idToOid);
          changes.push({ path, lines });
          if (store !== undefined) {
            pendingBlameWrites.push({
              commit: oid,
              path,
              ignoreWhitespace: options.ignoreWhitespace,
              lines,
              ...(options.blameCacheScope === undefined
                ? {}
                : { scope: options.blameCacheScope }),
            });
          }
        }
      }
      changes.sort(comparePaths);
      previousSampleTree = new Map(tree);
      yield { commit, changes };
    }
  }

  if (store !== undefined && pendingBlameWrites.length > 0) {
    store.putBlames(pendingBlameWrites);
  }
}
