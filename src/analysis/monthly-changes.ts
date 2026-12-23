import type { MonthlyChanges } from "./dashboard-contracts";
import { isPathSelected, type PathSelection } from "./files";
import { gitRecords } from "../git/drivers/process";
import {
  BINARY_POLICY,
  RENAME_POLICY,
  attributeFingerprint,
  cacheKey,
  historicalDirectories,
  readCache,
  writeCache,
} from "./monthly-changes-cache";

interface Options {
  readonly root: string;
  readonly anchorOid: string;
  readonly selection: PathSelection;
  readonly ignoreWhitespace: boolean;
  readonly signal?: AbortSignal;
  readonly cacheDirectory?: string;
}

interface Change {
  readonly added: number | null;
  readonly deleted: number | null;
  readonly path: string;
  readonly previousPath?: string;
}

interface CommitChanges {
  readonly oid: string;
  readonly month: string;
  readonly changes: Change[];
}

async function readChanges(
  options: Options,
  detectRenames: boolean,
): Promise<CommitChanges[]> {
  const args = [
    "-c",
    "diff.external=",
    "-c",
    "diff.renames=false",
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--root",
    "--no-ext-diff",
    "--no-textconv",
    "--no-show-signature",
    "--no-relative",
    "--numstat",
    "-z",
    "--format=format:%x00COMMIT%x00%H%x00%ct%x00",
    detectRenames ? "--find-renames" : "--no-renames",
    ...(options.ignoreWhitespace ? ["--ignore-all-space"] : []),
    options.anchorOid,
    "--",
  ];
  const commits: CommitChanges[] = [];
  let current: CommitChanges | undefined;
  let state: "record" | "oid" | "time" | "old" | "new" = "record";
  let oid = "";
  let pending: Omit<Change, "path"> | undefined;
  let oldPath = "";
  let firstRecord = false;
  for await (const raw of gitRecords(
    options.root,
    args,
    "\0",
    options.signal,
  )) {
    if (state === "oid") {
      oid = raw;
      state = "time";
      continue;
    }
    if (state === "time") {
      const date = new Date(Number(raw) * 1000);
      if (!Number.isFinite(date.getTime()))
        throw new Error("Invalid Git commit timestamp");
      current = { oid, month: date.toISOString().slice(0, 7), changes: [] };
      commits.push(current);
      firstRecord = true;
      state = "record";
      continue;
    }
    if (state === "old") {
      oldPath = raw;
      state = "new";
      continue;
    }
    if (state === "new") {
      if (!current || !pending) throw new Error("Invalid Git rename record");
      current.changes.push({ ...pending, previousPath: oldPath, path: raw });
      state = "record";
      continue;
    }
    if (raw === "COMMIT") {
      state = "oid";
      continue;
    }
    if (raw === "" || raw === "\n") continue;
    const record = firstRecord && raw.startsWith("\n") ? raw.slice(1) : raw;
    firstRecord = false;
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(record);
    if (!match || !current) throw new Error("Invalid Git numstat record");
    const added = match[1] === "-" ? null : Number(match[1]);
    const deleted = match[2] === "-" ? null : Number(match[2]);
    if (match[3] === "") {
      pending = { added, deleted };
      state = "old";
    } else current.changes.push({ added, deleted, path: match[3]! });
  }
  if (state !== "record") throw new Error("Incomplete Git numstat output");
  return commits;
}

export async function collectMonthlyChanges(
  options: Options,
): Promise<MonthlyChanges> {
  options.signal?.throwIfAborted();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(options.anchorOid)) {
    throw new Error("anchorOid must be a full Git object ID");
  }
  for await (const shallow of gitRecords(
    options.root,
    ["rev-parse", "--is-shallow-repository"],
    "\n",
    options.signal,
  )) {
    if (shallow === "true")
      throw new Error(
        "Monthly changes are unavailable for shallow repositories",
      );
  }
  const context = await cacheKey(options);
  if (context !== undefined) {
    const cached = await readCache(options, context);
    options.signal?.throwIfAborted();
    if (cached !== undefined) return cached;
  }
  let cacheInputs: { directories: string[]; attributes: string } | undefined;
  if (context !== undefined) {
    try {
      const directories = await historicalDirectories(
        options,
        context.worktree,
      );
      const attributes = await attributeFingerprint(
        options,
        context.worktree,
        directories,
      );
      cacheInputs = { directories, attributes };
    } catch (error) {
      options.signal?.throwIfAborted();
    }
  }
  const commits = await readChanges(options, true);
  const boundary = new Set<string>();
  for (const commit of commits) {
    for (const change of commit.changes) {
      if (change.previousPath === undefined) continue;
      const oldSelected = isPathSelected(
        change.previousPath,
        options.selection,
      );
      const newSelected = isPathSelected(change.path, options.selection);
      if (oldSelected !== newSelected)
        boundary.add(
          `${commit.oid}\0${oldSelected ? change.previousPath : change.path}`,
        );
    }
  }
  const fullCounts = new Map<string, Change>();
  if (boundary.size > 0) {
    for (const commit of await readChanges(options, false)) {
      for (const change of commit.changes) {
        const key = `${commit.oid}\0${change.path}`;
        if (boundary.has(key)) fullCounts.set(key, change);
      }
    }
  }
  const totals = new Map<
    string,
    { added: number; deleted: number; unavailable: boolean }
  >();
  for (const commit of commits) {
    const total = totals.get(commit.month) ?? {
      added: 0,
      deleted: 0,
      unavailable: false,
    };
    totals.set(commit.month, total);
    for (const change of commit.changes) {
      const selected = isPathSelected(change.path, options.selection);
      const oldSelected =
        change.previousPath === undefined
          ? selected
          : isPathSelected(change.previousPath, options.selection);
      if (!selected && !oldSelected) continue;
      let counted = change;
      if (selected !== oldSelected) {
        const path = selected ? change.path : change.previousPath!;
        const full = fullCounts.get(`${commit.oid}\0${path}`);
        if (!full) throw new Error("Missing Git rename boundary counts");
        counted = {
          ...full,
          added: selected ? full.added : 0,
          deleted: oldSelected ? full.deleted : 0,
        };
      }
      if (counted.added === null || counted.deleted === null)
        total.unavailable = true;
      else {
        total.added += counted.added;
        total.deleted += counted.deleted;
      }
    }
  }
  const ordered = [...totals.keys()].sort();
  const months: {
    monthUtc: string;
    addedLines: number | null;
    deletedLines: number | null;
  }[] = [];
  if (ordered.length > 0) {
    const [year, month] = ordered[0]!.split("-").map(Number);
    const cursor = new Date(Date.UTC(year!, month! - 1, 1));
    const end = ordered.at(-1)!;
    while (cursor.toISOString().slice(0, 7) <= end) {
      const monthUtc = cursor.toISOString().slice(0, 7);
      const total = totals.get(monthUtc);
      months.push({
        monthUtc,
        addedLines: total?.unavailable ? null : (total?.added ?? 0),
        deletedLines: total?.unavailable ? null : (total?.deleted ?? 0),
      });
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  }
  const result: MonthlyChanges = {
    months,
    renamePolicy: RENAME_POLICY,
    binaryPolicy: BINARY_POLICY,
  };
  options.signal?.throwIfAborted();
  if (context !== undefined && cacheInputs !== undefined) {
    try {
      const current = await cacheKey(options);
      if (
        current?.key === context.key &&
        (await attributeFingerprint(
          options,
          context.worktree,
          cacheInputs.directories,
        )) === cacheInputs.attributes
      )
        await writeCache(
          options,
          context.key,
          result,
          cacheInputs.directories,
          cacheInputs.attributes,
        );
    } catch (error) {
      options.signal?.throwIfAborted();
    }
  }
  options.signal?.throwIfAborted();
  return result;
}
