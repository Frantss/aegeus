import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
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
  FileChangesQuery,
  GitConnection,
  GitDriver,
  MergeConflictPaths,
  QueryOptions,
  Reference,
  TreeEntry,
  TreeQuery,
} from "../driver";
import { streamCombinedMergeFiles, streamDiffTrees } from "./diff-parser";
import { GitError, gitRecords } from "./process";

const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

async function output(cwd: string, args: string[], signal?: AbortSignal) {
  let result = "";
  for await (const record of gitRecords(cwd, args, "\0", signal))
    result += record;
  return result.replace(/\n$/, "");
}

class CliConnection implements GitConnection {
  readonly supportsResolvedRevisions = true;

  constructor(private readonly cwd: string) {}

  private async resolveRevision(
    revision: string,
    type: "commit" | "tree",
    resolved: boolean | undefined,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (resolved === true && FULL_OBJECT_ID.test(revision))
      return `${revision}^{${type}}`;
    return this.object(revision, type, signal);
  }

  private async object(
    revision: string,
    type: "object" | "commit" | "tree",
    signal?: AbortSignal,
  ) {
    const oid = await output(
      this.cwd,
      ["rev-parse", "--verify", "--end-of-options", revision],
      signal,
    );
    if (type === "object") return oid;
    return output(
      this.cwd,
      ["rev-parse", "--verify", "--end-of-options", `${oid}^{${type}}`],
      signal,
    );
  }

  resolve(revision: string) {
    return this.object(revision, "object");
  }

  async isHistoryCacheable(query: QueryOptions = {}): Promise<boolean> {
    const { signal } = query;
    signal?.throwIfAborted();
    const shallow = await output(
      this.cwd,
      ["rev-parse", "--is-shallow-repository"],
      signal,
    );
    if (shallow === "true") return false;
    if (await this.hasGrafts(signal)) return false;
    const replacements = await output(
      this.cwd,
      ["for-each-ref", "--count=1", "--format=%(refname)", "refs/replace/"],
      signal,
    );
    return replacements === "";
  }

  private async hasGrafts(signal?: AbortSignal): Promise<boolean> {
    const gitPath = await output(
      this.cwd,
      ["rev-parse", "--git-path", "info/grafts"],
      signal,
    );
    if (gitPath === "") return false;
    let text: string;
    try {
      text = await readFile(resolve(this.cwd, gitPath), {
        encoding: "utf8",
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    signal?.throwIfAborted();
    return text.split(/\r?\n/).some((line) => {
      const trimmed = line.trim();
      return trimmed !== "" && !trimmed.startsWith("#");
    });
  }

  async *commits(query: CommitQuery): AsyncGenerator<Commit> {
    const args = [
      "log",
      "-z",
      "--no-decorate",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct",
    ];
    if (query.firstParent) args.push("--first-parent");
    if (query.topological) args.push("--topo-order");
    if (query.merges !== undefined)
      args.push(query.merges ? "--merges" : "--no-merges");
    if (query.since !== undefined) args.push(`--since=${query.since}`);
    if (query.until !== undefined) args.push(`--until=${query.until}`);
    if (query.limit !== undefined) args.push(`--max-count=${query.limit}`);
    const from = query.from?.length ? query.from : ["HEAD"];
    for (const revision of from) {
      try {
        args.push(await this.object(revision, "commit", query.signal));
      } catch (error) {
        if (
          !query.from?.length &&
          error instanceof GitError &&
          error.exitCode === 128
        )
          return;
        throw error;
      }
    }
    for (const revision of query.exclude ?? [])
      args.push(`^${await this.object(revision, "commit", query.signal)}`);
    args.push("--", ...(query.paths ?? []));
    const fields: string[] = [];
    for await (const record of gitRecords(this.cwd, args, "\0", query.signal)) {
      fields.push(record);
      if (fields.length === 6) {
        const [oid, parents, name, email, authoredAt, committedAt] = fields;
        yield {
          oid,
          parents: parents ? parents.split(" ") : [],
          author: { name, email },
          authoredAt: new Date(Number(authoredAt) * 1000),
          committedAt: new Date(Number(committedAt) * 1000),
        };
        fields.length = 0;
      }
    }
    if (fields.length) throw new Error("Incomplete git log record");
  }

  async *fileChanges(
    query: FileChangesQuery,
  ): AsyncGenerator<CommitFileChanges> {
    const tip = await this.object(query.tip, "commit", query.signal);
    const exclude =
      query.exclude === undefined
        ? undefined
        : await this.object(query.exclude, "commit", query.signal);
    const args = [
      "log",
      "-z",
      "--no-decorate",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--first-parent",
      "--diff-merges=first-parent",
      "--no-renames",
      "--name-only",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--no-relative",
      "--format=%x00%H",
      tip,
    ];
    if (exclude !== undefined) args.push(`^${exclude}`);
    args.push("--");

    let state: "marker" | "commit" | "paths" = "marker";
    let commit = "";
    let paths: string[] = [];
    let firstPath = false;
    for await (const record of gitRecords(this.cwd, args, "\0", query.signal)) {
      if (state === "marker") {
        if (record !== "") throw new Error("Invalid git log record");
        state = "commit";
        continue;
      }
      if (state === "commit") {
        if (record === "") throw new Error("Invalid git log record");
        commit = record;
        paths = [];
        firstPath = true;
        state = "paths";
        continue;
      }
      if (record === "") {
        query.signal?.throwIfAborted();
        yield { commit, paths };
        query.signal?.throwIfAborted();
        state = "commit";
        continue;
      }
      if (firstPath) {
        if (!record.startsWith("\n")) throw new Error("Invalid git log record");
        paths.push(record.slice(1));
        firstPath = false;
      } else {
        paths.push(record);
      }
    }
    if (state === "paths") {
      query.signal?.throwIfAborted();
      yield { commit, paths };
      query.signal?.throwIfAborted();
    } else if (state === "commit") {
      throw new Error("Incomplete git log record");
    }
  }

  async *refs(query: QueryOptions): AsyncGenerator<Reference> {
    for await (const record of gitRecords(
      this.cwd,
      ["for-each-ref", "--format=%(refname)%00%(objectname)"],
      "\n",
      query.signal,
    )) {
      const separator = record.indexOf("\0");
      if (separator < 0) throw new Error("Invalid git ref record");
      yield {
        name: record.slice(0, separator),
        oid: record.slice(separator + 1),
      };
    }
  }

  async *tree(query: TreeQuery): AsyncGenerator<TreeEntry> {
    const revision = await this.resolveRevision(
      query.revision,
      "tree",
      query.resolved,
      query.signal,
    );
    const args = [
      "ls-tree",
      "-z",
      ...(query.recursive ? ["-r"] : []),
      "--full-tree",
      revision,
      "--",
      ...(query.paths ?? []),
    ];
    for await (const record of gitRecords(this.cwd, args, "\0", query.signal)) {
      const tab = record.indexOf("\t");
      const match = /^(\d+) (blob|tree|commit) ([0-9a-f]+)$/.exec(
        record.slice(0, tab),
      );
      if (tab < 0 || !match) throw new Error("Invalid git tree record");
      yield {
        mode: match[1],
        type: match[2] as TreeEntry["type"],
        oid: match[3],
        path: record.slice(tab + 1),
      };
    }
  }

  async *diff(query: DiffQuery): AsyncGenerator<Change> {
    const from = await this.resolveRevision(
      query.from,
      "tree",
      query.resolved,
      query.signal,
    );
    const to = await this.resolveRevision(
      query.to,
      "tree",
      query.resolved,
      query.signal,
    );
    const args = [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-status",
      "-z",
      query.detectRenames ? "--find-renames" : "--no-renames",
      "--diff-filter=ACDMRT",
      from,
      to,
      "--",
      ...(query.paths ?? []),
    ];
    let status = "";
    let previousPath: string | undefined;
    const statuses: Record<string, Change["status"]> = {
      A: "added",
      D: "deleted",
      M: "modified",
      T: "typeChanged",
      R: "renamed",
      C: "copied",
    };
    for await (const record of gitRecords(this.cwd, args, "\0", query.signal)) {
      if (!status) {
        status = record[0];
        if (!statuses[status]) throw new Error("Invalid git diff status");
      } else if (
        (status === "R" || status === "C") &&
        previousPath === undefined
      ) {
        previousPath = record;
      } else {
        yield {
          status: statuses[status],
          path: record,
          ...(previousPath === undefined ? {} : { previousPath }),
        };
        status = "";
        previousPath = undefined;
      }
    }
    if (status) throw new Error("Incomplete git diff record");
  }

  async *blame(query: BlameQuery): AsyncGenerator<BlameGroup> {
    const revision = await this.resolveRevision(
      query.revision,
      "commit",
      query.resolved,
      query.signal,
    );
    const args = [
      "blame",
      "--porcelain",
      ...(query.ignoreWhitespace ? ["-w"] : []),
      ...(query.lines ? ["-L", `${query.lines[0]},${query.lines[1]}`] : []),
      revision,
      "--",
      query.path,
    ];
    for await (const record of gitRecords(this.cwd, args, "\n", query.signal)) {
      const match = /^([0-9a-f]+) (\d+) (\d+) (\d+)$/.exec(record);
      if (match)
        yield {
          commit: match[1],
          originalLine: Number(match[2]),
          finalLine: Number(match[3]),
          lineCount: Number(match[4]),
        };
    }
  }

  diffTrees(query: DiffTreesQuery): AsyncIterable<CommitPatch> {
    return streamDiffTrees(this.cwd, query);
  }

  combinedMergeFiles(
    query: CombinedMergeFilesQuery,
  ): AsyncIterable<MergeConflictPaths> {
    return streamCombinedMergeFiles(this.cwd, query);
  }

  async [Symbol.asyncDispose]() {}
}

export function gitCli(): GitDriver {
  return {
    async open(path) {
      const gitDir = await output(path, ["rev-parse", "--absolute-git-dir"]);
      const bare = await output(path, ["rev-parse", "--is-bare-repository"]);
      const cwd =
        bare === "true"
          ? gitDir
          : await output(path, ["rev-parse", "--show-toplevel"]);
      return new CliConnection(cwd);
    },
  };
}
