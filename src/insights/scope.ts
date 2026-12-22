import { GitError, gitRecords } from "../git/drivers/process";

export type ChangeScope =
  | { readonly kind: "staged" }
  | { readonly kind: "worktree" }
  | { readonly kind: "ref"; readonly base: string; readonly target: string };

const EMPTY_TREE_IDS = {
  sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
  sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321",
} as const;

const DIFF_FLAGS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-relative",
  "--name-status",
  "-z",
  "--find-renames",
] as const;

const DIFF_STATUS = /^[ACDMRTUXB][0-9]*$/;

function validateRevision(revision: string): void {
  if (
    revision.length === 0 ||
    revision.startsWith("-") ||
    revision.includes("\0") ||
    /[\r\n]/.test(revision)
  ) {
    throw new RangeError(`Invalid revision: ${JSON.stringify(revision)}`);
  }
}

async function readGitOutput(
  root: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  let output = "";
  for await (const record of gitRecords(root, [...args], "\0", signal)) {
    output += record;
  }
  return output.trim();
}

async function resolveCommit(
  root: string,
  revision: string,
  signal?: AbortSignal,
): Promise<string> {
  validateRevision(revision);
  const oid = await readGitOutput(
    root,
    ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`],
    signal,
  );
  if (oid === "") {
    throw new Error(`Revision does not resolve to a commit: ${revision}`);
  }
  return oid;
}

async function resolveOptionalHead(
  root: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    return await readGitOutput(
      root,
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD^{commit}"],
      signal,
    );
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return undefined;
    throw error;
  }
}

async function emptyTreeId(
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  const format = await readGitOutput(
    root,
    ["rev-parse", "--show-object-format"],
    signal,
  );
  if (format === "sha1") return EMPTY_TREE_IDS.sha1;
  if (format === "sha256") return EMPTY_TREE_IDS.sha256;
  throw new Error(`Unsupported Git object format: ${format}`);
}

async function collectPathList(
  root: string,
  args: readonly string[],
  paths: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  for await (const record of gitRecords(root, [...args], "\0", signal)) {
    if (record !== "") paths.add(record);
  }
}

async function collectDiffPaths(
  root: string,
  args: readonly string[],
  paths: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  let pendingStatus: string | undefined;
  let renameSource: string | undefined;

  for await (const record of gitRecords(root, [...args], "\0", signal)) {
    if (pendingStatus === undefined) {
      if (!DIFF_STATUS.test(record)) {
        throw new Error(
          `Unexpected git diff status: ${JSON.stringify(record)}`,
        );
      }
      pendingStatus = record;
      renameSource = undefined;
      continue;
    }

    const kind = pendingStatus[0];
    if ((kind === "R" || kind === "C") && renameSource === undefined) {
      renameSource = record;
      continue;
    }

    if (kind === "R" || kind === "C") {
      paths.add(renameSource!);
      paths.add(record);
    } else {
      paths.add(record);
    }
    pendingStatus = undefined;
    renameSource = undefined;
  }

  if (pendingStatus !== undefined) {
    throw new Error("Incomplete git diff output");
  }
}

function sortedPaths(paths: ReadonlySet<string>): readonly string[] {
  return [...paths].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

async function workingBase(
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  return (
    (await resolveOptionalHead(root, signal)) ??
    (await emptyTreeId(root, signal))
  );
}

async function addUnmergedPaths(
  root: string,
  paths: Set<string>,
  signal?: AbortSignal,
): Promise<void> {
  for await (const record of gitRecords(
    root,
    [
      "--no-optional-locks",
      "ls-files",
      "--unmerged",
      "--full-name",
      "-z",
      "--",
    ],
    "\0",
    signal,
  )) {
    const separator = record.indexOf("\t");
    if (separator < 0) {
      throw new Error(
        `Unexpected git unmerged record: ${JSON.stringify(record)}`,
      );
    }
    paths.add(record.slice(separator + 1));
  }
}

export async function changedPaths(
  root: string,
  scope: ChangeScope,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  signal?.throwIfAborted();
  const paths = new Set<string>();

  switch (scope.kind) {
    case "staged": {
      const base = await workingBase(root, signal);
      await collectDiffPaths(
        root,
        ["--no-optional-locks", "diff", "--cached", ...DIFF_FLAGS, base, "--"],
        paths,
        signal,
      );
      await addUnmergedPaths(root, paths, signal);
      break;
    }
    case "worktree": {
      const base = await workingBase(root, signal);
      await collectDiffPaths(
        root,
        ["--no-optional-locks", "diff", ...DIFF_FLAGS, base, "--"],
        paths,
        signal,
      );
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-files",
          "--others",
          "--exclude-standard",
          "--full-name",
          "-z",
          "--",
        ],
        paths,
        signal,
      );
      await addUnmergedPaths(root, paths, signal);
      break;
    }
    case "ref": {
      const base = await resolveCommit(root, scope.base, signal);
      const target = await resolveCommit(root, scope.target, signal);
      const mergeBase = await readGitOutput(
        root,
        ["--no-optional-locks", "merge-base", base, target],
        signal,
      );
      if (mergeBase === "") {
        throw new Error(
          `No merge base between ${scope.base} and ${scope.target}`,
        );
      }
      await collectDiffPaths(
        root,
        ["--no-optional-locks", "diff", ...DIFF_FLAGS, mergeBase, target, "--"],
        paths,
        signal,
      );
      break;
    }
  }

  signal?.throwIfAborted();
  return sortedPaths(paths);
}

export async function targetPaths(
  root: string,
  scope: ChangeScope,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  signal?.throwIfAborted();
  const paths = new Set<string>();

  switch (scope.kind) {
    case "staged": {
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-files",
          "--cached",
          "--full-name",
          "-z",
          "--",
        ],
        paths,
        signal,
      );
      break;
    }
    case "worktree": {
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-files",
          "--cached",
          "--full-name",
          "-z",
          "--",
        ],
        paths,
        signal,
      );
      const deleted = new Set<string>();
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-files",
          "--deleted",
          "--full-name",
          "-z",
          "--",
        ],
        deleted,
        signal,
      );
      for (const path of deleted) paths.delete(path);
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-files",
          "--others",
          "--exclude-standard",
          "--full-name",
          "-z",
          "--",
        ],
        paths,
        signal,
      );
      break;
    }
    case "ref": {
      const target = await resolveCommit(root, scope.target, signal);
      await collectPathList(
        root,
        [
          "--no-optional-locks",
          "ls-tree",
          "-r",
          "-z",
          "--name-only",
          "--full-tree",
          target,
          "--",
        ],
        paths,
        signal,
      );
      break;
    }
  }

  signal?.throwIfAborted();
  return sortedPaths(paths);
}
