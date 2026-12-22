export type ChangeRow = {
  commit: string;
  path: string;
};

export type ChangeCount = {
  path: string;
  count: number;
};

const MAX_INDEX = 0xffff_ffff;

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function boundedLimit(limit: number | undefined, total: number): number {
  if (limit === undefined) return total;
  if (Number.isNaN(limit) || limit <= 0) return 0;
  if (!Number.isFinite(limit)) return total;
  return Math.min(total, Math.floor(limit));
}

export class ChangeIndex {
  readonly commitCount: number;
  readonly fileCount: number;
  readonly edgeCount: number;

  private readonly commits: readonly string[];
  private readonly paths: readonly string[];
  private readonly commitIds: ReadonlyMap<string, number>;
  private readonly pathIds: ReadonlyMap<string, number>;
  private readonly commitOffsets: Uint32Array;
  private readonly commitPaths: Uint32Array;
  private readonly pathOffsets: Uint32Array;
  private readonly pathCommits: Uint32Array;

  private constructor(
    commits: readonly string[],
    paths: readonly string[],
    commitIds: ReadonlyMap<string, number>,
    pathIds: ReadonlyMap<string, number>,
    commitOffsets: Uint32Array,
    commitPaths: Uint32Array,
    pathOffsets: Uint32Array,
    pathCommits: Uint32Array,
    edgeCount: number,
  ) {
    this.commits = Object.freeze(commits);
    this.paths = Object.freeze(paths);
    this.commitIds = commitIds;
    this.pathIds = pathIds;
    this.commitOffsets = commitOffsets;
    this.commitPaths = commitPaths;
    this.pathOffsets = pathOffsets;
    this.pathCommits = pathCommits;
    this.commitCount = commits.length;
    this.fileCount = paths.length;
    this.edgeCount = edgeCount;
    Object.freeze(this);
  }

  static from(rows: Iterable<ChangeRow>): ChangeIndex {
    const incidence = new Map<string, Set<string>>();
    const pathKeys = new Set<string>();
    let edgeCount = 0;
    for (const { commit, path } of rows) {
      let files = incidence.get(commit);
      if (files === undefined) {
        files = new Set<string>();
        incidence.set(commit, files);
      }
      const previousSize = files.size;
      files.add(path);
      if (files.size !== previousSize) {
        edgeCount++;
        pathKeys.add(path);
      }
    }

    const commits = [...incidence.keys()].sort(compareStrings);
    const paths = [...pathKeys].sort(compareStrings);
    if (
      commits.length > MAX_INDEX ||
      paths.length > MAX_INDEX ||
      edgeCount > MAX_INDEX
    )
      throw new RangeError("ChangeIndex exceeds 32-bit index capacity");

    const commitIds = new Map<string, number>();
    for (let id = 0; id < commits.length; id++) commitIds.set(commits[id], id);
    const pathIds = new Map<string, number>();
    for (let id = 0; id < paths.length; id++) pathIds.set(paths[id], id);

    const commitOffsets = new Uint32Array(commits.length + 1);
    const commitPaths = new Uint32Array(edgeCount);
    const pathCounts = new Uint32Array(paths.length);
    let cursor = 0;
    for (let commitId = 0; commitId < commits.length; commitId++) {
      commitOffsets[commitId] = cursor;
      const pathIdList = [...incidence.get(commits[commitId])!].map((path) =>
        pathIds.get(path)!,
      );
      pathIdList.sort((left, right) => left - right);
      for (const pathId of pathIdList) {
        commitPaths[cursor++] = pathId;
        pathCounts[pathId]++;
      }
    }
    commitOffsets[commits.length] = cursor;

    const pathOffsets = new Uint32Array(paths.length + 1);
    let pathCursor = 0;
    for (let pathId = 0; pathId < paths.length; pathId++) {
      pathOffsets[pathId] = pathCursor;
      pathCursor += pathCounts[pathId];
    }
    pathOffsets[paths.length] = pathCursor;
    const pathCommits = new Uint32Array(edgeCount);
    const pathWritePositions = pathOffsets.slice(0, paths.length);
    for (let commitId = 0; commitId < commits.length; commitId++) {
      for (
        let edge = commitOffsets[commitId];
        edge < commitOffsets[commitId + 1];
        edge++
      ) {
        const pathId = commitPaths[edge];
        pathCommits[pathWritePositions[pathId]++] = commitId;
      }
    }

    return new ChangeIndex(
      commits,
      paths,
      commitIds,
      pathIds,
      commitOffsets,
      commitPaths,
      pathOffsets,
      pathCommits,
      edgeCount,
    );
  }

  filesOf(commit: string): string[] {
    const commitId = this.commitIds.get(commit);
    if (commitId === undefined) return [];
    const pathIds = this.pathIdsOf(commitId);
    const files = new Array<string>(pathIds.length);
    for (let index = 0; index < pathIds.length; index++) {
      files[index] = this.paths[pathIds[index]];
    }
    return files;
  }

  commitsOf(path: string): string[] {
    const pathId = this.pathIds.get(path);
    if (pathId === undefined) return [];
    const commitIds = this.commitIdsOf(pathId);
    const commits = new Array<string>(commitIds.length);
    for (let index = 0; index < commitIds.length; index++) {
      commits[index] = this.commits[commitIds[index]];
    }
    return commits;
  }

  hotspots(limit?: number): ChangeCount[] {
    const ranked = Array.from(
      { length: this.paths.length },
      (_, pathId) => pathId,
    );
    ranked.sort(
      (left, right) =>
        this.pathOffsets[right + 1] -
          this.pathOffsets[right] -
          (this.pathOffsets[left + 1] - this.pathOffsets[left]) || left - right,
    );
    const count = boundedLimit(limit, ranked.length);
    const result = new Array<ChangeCount>(count);
    for (let index = 0; index < count; index++) {
      const pathId = ranked[index];
      result[index] = {
        path: this.paths[pathId],
        count: this.pathOffsets[pathId + 1] - this.pathOffsets[pathId],
      };
    }
    return result;
  }

  coupling(path: string, limit?: number): ChangeCount[] {
    const pathId = this.pathIds.get(path);
    if (pathId === undefined) return [];
    const counts = new Map<number, number>();
    const commitIds = this.commitIdsOf(pathId);
    for (let index = 0; index < commitIds.length; index++) {
      const commitId = commitIds[index];
      const pathIds = this.pathIdsOf(commitId);
      for (let edge = 0; edge < pathIds.length; edge++) {
        const otherPathId = pathIds[edge];
        if (otherPathId === pathId) continue;
        counts.set(otherPathId, (counts.get(otherPathId) ?? 0) + 1);
      }
    }
    const ranked = [...counts.entries()].sort(
      (left, right) => right[1] - left[1] || left[0] - right[0],
    );
    const count = boundedLimit(limit, ranked.length);
    const result = new Array<ChangeCount>(count);
    for (let index = 0; index < count; index++) {
      const [otherPathId, cochangeCount] = ranked[index];
      result[index] = { path: this.paths[otherPathId], count: cochangeCount };
    }
    return result;
  }

  private pathIdsOf(commitId: number): Uint32Array {
    return this.commitPaths.subarray(
      this.commitOffsets[commitId],
      this.commitOffsets[commitId + 1],
    );
  }

  private commitIdsOf(pathId: number): Uint32Array {
    return this.pathCommits.subarray(
      this.pathOffsets[pathId],
      this.pathOffsets[pathId + 1],
    );
  }
}
