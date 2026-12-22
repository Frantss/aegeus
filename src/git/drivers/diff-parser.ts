import type {
  Change,
  CombinedMergeFilesQuery,
  CommitPatch,
  DiffHunk,
  DiffTreesQuery,
  MergeConflictPaths,
  PatchFile,
} from "../driver";
import { GitError } from "./process";

const COMMIT_PREFIX = new TextEncoder().encode("===COMMIT ");
const DIFF_GIT_PREFIX = new TextEncoder().encode("diff --git ");
const HUNK_PREFIX = new TextEncoder().encode("@@ -");

const STATUS_MAP: Record<number, Change["status"]> = {
  65: "added", // A
  68: "deleted", // D
  77: "modified", // M
  84: "typeChanged", // T
  82: "renamed", // R
  67: "copied", // C
};

interface MutablePatchFile {
  status: Change["status"];
  oldMode: string;
  newMode: string;
  oldBlob: string;
  newBlob: string;
  path: string;
  previousPath?: string;
  hunks?: DiffHunk[];
}

function startsWithBytes(
  buf: Uint8Array,
  offset: number,
  len: number,
  prefix: Uint8Array,
): boolean {
  if (len - offset < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buf[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function parseHunkHeader(
  buf: Uint8Array,
  start: number,
  end: number,
): DiffHunk | undefined {
  // Format: @@ -oldStart[,oldCount] +newStart[,newCount] @@...
  let i = start + 4; // skip "@@ -"
  let oldStart = 0;
  let hasDigits = false;
  while (i < end) {
    const b = buf[i]!;
    if (b >= 48 && b <= 57) {
      oldStart = oldStart * 10 + (b - 48);
      hasDigits = true;
      i++;
    } else {
      break;
    }
  }
  if (!hasDigits) return undefined;

  let oldCount = 1;
  if (i < end && buf[i] === 44) {
    // ','
    i++;
    oldCount = 0;
    while (i < end) {
      const b = buf[i]!;
      if (b >= 48 && b <= 57) {
        oldCount = oldCount * 10 + (b - 48);
        i++;
      } else {
        break;
      }
    }
  }

  // expect " +"
  if (i + 1 >= end || buf[i] !== 32 || buf[i + 1] !== 43) return undefined;
  i += 2;

  let newStart = 0;
  hasDigits = false;
  while (i < end) {
    const b = buf[i]!;
    if (b >= 48 && b <= 57) {
      newStart = newStart * 10 + (b - 48);
      hasDigits = true;
      i++;
    } else {
      break;
    }
  }
  if (!hasDigits) return undefined;

  let newCount = 1;
  if (i < end && buf[i] === 44) {
    // ','
    i++;
    newCount = 0;
    while (i < end) {
      const b = buf[i]!;
      if (b >= 48 && b <= 57) {
        newCount = newCount * 10 + (b - 48);
        i++;
      } else {
        break;
      }
    }
  }

  return { oldStart, oldCount, newStart, newCount };
}

class ByteReader {
  private buf = new Uint8Array(262_144);
  private pos = 0;
  private len = 0;
  private eof = false;

  constructor(
    private readonly reader: ReadableStreamDefaultReader<Uint8Array>,
    private readonly signal?: AbortSignal,
  ) {}

  private async fill(): Promise<boolean> {
    if (this.eof) return false;
    if (this.pos > 0) {
      if (this.pos < this.len) {
        this.buf.copyWithin(0, this.pos, this.len);
        this.len -= this.pos;
      } else {
        this.len = 0;
      }
      this.pos = 0;
    }
    this.signal?.throwIfAborted();
    let chunk: Awaited<ReturnType<typeof this.reader.read>>;
    try {
      chunk = await this.reader.read();
    } catch (error) {
      this.signal?.throwIfAborted();
      throw error;
    }
    if (chunk.done) {
      this.eof = true;
      return false;
    }
    const data = chunk.value;
    if (this.len + data.length > this.buf.length) {
      let nextCap = this.buf.length * 2;
      while (nextCap < this.len + data.length) nextCap *= 2;
      const next = new Uint8Array(nextCap);
      next.set(this.buf.subarray(0, this.len), 0);
      this.buf = next;
    }
    this.buf.set(data, this.len);
    this.len += data.length;
    return true;
  }

  async ensure(minBytes: number): Promise<boolean> {
    while (this.len - this.pos < minBytes) {
      if (!(await this.fill())) return this.len - this.pos >= minBytes;
    }
    return true;
  }

  peekByte(): number {
    return this.pos < this.len ? this.buf[this.pos]! : -1;
  }

  skipByte(): void {
    this.pos++;
  }

  startsWith(prefix: Uint8Array): boolean {
    return startsWithBytes(this.buf, this.pos, this.len, prefix);
  }

  async readUntil(delimiter: number): Promise<Uint8Array | undefined> {
    for (;;) {
      const idx = this.buf.indexOf(delimiter, this.pos);
      if (idx !== -1 && idx < this.len) {
        const slice = this.buf.subarray(this.pos, idx);
        this.pos = idx + 1;
        return slice;
      }
      if (!(await this.fill())) {
        if (this.pos < this.len) {
          const slice = this.buf.subarray(this.pos, this.len);
          this.pos = this.len;
          return slice;
        }
        return undefined;
      }
    }
  }

  async readLineBounds(): Promise<
    { buf: Uint8Array; start: number; end: number } | undefined
  > {
    for (;;) {
      const idx = this.buf.indexOf(10, this.pos);
      if (idx !== -1 && idx < this.len) {
        const start = this.pos;
        this.pos = idx + 1;
        return { buf: this.buf, start, end: idx };
      }
      if (!(await this.fill())) {
        if (this.pos < this.len) {
          const start = this.pos;
          const end = this.len;
          this.pos = this.len;
          return { buf: this.buf, start, end };
        }
        return undefined;
      }
    }
  }
}

async function drainStderr(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return text;
  }
}

export async function* streamDiffTrees(
  cwd: string,
  query: DiffTreesQuery,
): AsyncGenerator<CommitPatch> {
  const { signal } = query;
  signal?.throwIfAborted();

  const inputLines: string[] = [];
  if (query.commits !== undefined) {
    for (const oid of query.commits) inputLines.push(oid);
  }
  if (query.pairs !== undefined) {
    for (const [child, parent] of query.pairs) {
      inputLines.push(`${child} ${parent}`);
    }
  }
  if (inputLines.length === 0) return;

  const withHunks = query.withHunks === true;
  const hasPathspecs =
    query.pathspecs !== undefined && query.pathspecs.length > 0;
  const args = [
    "diff-tree",
    "--stdin",
    "-r",
    "--root",
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    ...(query.detectCopies
      ? ["-M", "-C", "-l0"]
      : [query.detectRenames ? "-M" : "--no-renames"]),
    ...(query.firstParent ? ["-m", "--first-parent"] : []),
    ...(withHunks ? ["-p", "-U0", "--text"] : []),
    ...(withHunks && query.ignoreWhitespace ? ["-w"] : []),
    "--format====COMMIT %H",
    ...(hasPathspecs ? ["--", ...query.pathspecs!] : []),
  ];

  const stdinPayload = `${inputLines.join("\n")}\n`;
  const gitArgs = hasPathspecs
    ? ["git", "--no-pager", ...args]
    : ["git", "--no-pager", "--literal-pathspecs", ...args];
  const child = Bun.spawn(gitArgs, {
    cwd,
    stdin: new Blob([stdinPayload]),
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdoutReader = child.stdout.getReader();
  const stderrReader = child.stderr.getReader();
  const abort = () => {
    child.kill("SIGKILL");
    stdoutReader.cancel().catch(() => {});
    stderrReader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });

  const stderrPromise = drainStderr(stderrReader);
  const decoder = new TextDecoder();
  const reader = new ByteReader(stdoutReader, signal);

  let currentCommit: string | undefined;
  let rawFiles: MutablePatchFile[] = [];
  let selectedFlags: boolean[] = [];
  let inPatch = false;
  let fileIndex = -1;
  let pendingSecondTypeChange = false;
  let currentHunks: DiffHunk[] | undefined;

  try {
    for (;;) {
      signal?.throwIfAborted();

      if (!inPatch) {
        if (!(await reader.ensure(1))) break;
        const firstByte = reader.peekByte();
        if (firstByte === 10) {
          // '\n'
          reader.skipByte();
          continue;
        }
        if (firstByte === 0) {
          // '\0' separator between raw entries and -p patches
          reader.skipByte();
          inPatch = true;
          fileIndex = -1;
          pendingSecondTypeChange = false;
          currentHunks = undefined;
          continue;
        }
        if (firstByte === 58) {
          // ':' raw diff line
          const metaBytes = await reader.readUntil(0);
          if (metaBytes === undefined)
            throw new Error("Incomplete git diff-tree raw metadata");
          const meta = decoder.decode(metaBytes);
          // Format: :<oldMode> <newMode> <oldBlob> <newBlob> <status>
          const parts = meta.slice(1).split(" ");
          if (parts.length < 5)
            throw new Error(`Invalid git diff-tree raw metadata: ${meta}`);
          const [oldMode, newMode, oldBlob, newBlob, rawStatus] = parts as [
            string,
            string,
            string,
            string,
            string,
          ];
          const statusCode = rawStatus.charCodeAt(0);
          const status = STATUS_MAP[statusCode];
          if (status === undefined)
            throw new Error(`Unsupported git diff-tree status: ${rawStatus}`);

          const path1Bytes = await reader.readUntil(0);
          if (path1Bytes === undefined)
            throw new Error("Incomplete git diff-tree path");
          const path1 = decoder.decode(path1Bytes);

          let path = path1;
          let previousPath: string | undefined;
          if (status === "renamed" || status === "copied") {
            const path2Bytes = await reader.readUntil(0);
            if (path2Bytes === undefined)
              throw new Error("Incomplete git diff-tree renamed path");
            previousPath = path1;
            path = decoder.decode(path2Bytes);
          }

          const wantsHunks =
            withHunks &&
            newMode !== "160000" &&
            status !== "deleted" &&
            (query.pathFilter === undefined ||
              query.pathFilter(path, previousPath));

          const entry: MutablePatchFile = {
            status,
            oldMode,
            newMode,
            oldBlob,
            newBlob,
            path,
            ...(previousPath === undefined ? {} : { previousPath }),
            ...(wantsHunks ? { hunks: [] } : {}),
          };
          rawFiles.push(entry);
          selectedFlags.push(wantsHunks);
          continue;
        }

        // Expect "===COMMIT <oid>\0"
        if (await reader.ensure(COMMIT_PREFIX.length)) {
          if (reader.startsWith(COMMIT_PREFIX)) {
            if (currentCommit !== undefined) {
              yield {
                commit: currentCommit,
                files: rawFiles as readonly PatchFile[],
              };
            }
            const headerBytes = await reader.readUntil(0);
            if (headerBytes === undefined)
              throw new Error("Incomplete git diff-tree commit header");
            currentCommit = decoder.decode(
              headerBytes.subarray(COMMIT_PREFIX.length),
            );
            rawFiles = [];
            selectedFlags = [];
            continue;
          }
        }

        throw new Error(
          `Unexpected byte ${firstByte} in git diff-tree raw stream`,
        );
      } else {
        // In patch section (-p -U0)
        if (!(await reader.ensure(1))) break;
        if (
          (await reader.ensure(COMMIT_PREFIX.length)) &&
          reader.startsWith(COMMIT_PREFIX)
        ) {
          inPatch = false;
          continue;
        }

        const line = await reader.readLineBounds();
        if (line === undefined) break;
        const { buf, start, end } = line;

        if (startsWithBytes(buf, start, end, DIFF_GIT_PREFIX)) {
          if (pendingSecondTypeChange) {
            pendingSecondTypeChange = false;
            currentHunks = selectedFlags[fileIndex]
              ? rawFiles[fileIndex]?.hunks
              : undefined;
          } else {
            fileIndex++;
            const entry = rawFiles[fileIndex];
            if (entry !== undefined && entry.status === "typeChanged") {
              // First block of a typeChanged file is the deletion of the old mode;
              // skip its hunks and collect hunks on the second block.
              pendingSecondTypeChange = true;
              currentHunks = undefined;
            } else {
              currentHunks = selectedFlags[fileIndex]
                ? entry?.hunks
                : undefined;
            }
          }
        } else if (
          currentHunks !== undefined &&
          startsWithBytes(buf, start, end, HUNK_PREFIX)
        ) {
          const hunk = parseHunkHeader(buf, start, end);
          if (hunk !== undefined) currentHunks.push(hunk);
        }
      }
    }

    if (currentCommit !== undefined) {
      yield {
        commit: currentCommit,
        files: rawFiles as readonly PatchFile[],
      };
    }

    const exitCode = (await child.exited) ?? 1;
    signal?.throwIfAborted();
    if (exitCode !== 0) throw new GitError(exitCode, await stderrPromise);
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!child.killed) child.kill("SIGKILL");
    try {
      await stdoutReader.cancel();
    } catch {
      // Reader already closed.
    }
    await child.exited;
    try {
      await stderrReader.cancel();
    } catch {
      // Reader already closed.
    }
    await stderrPromise;
  }
}

export async function* streamCombinedMergeFiles(
  cwd: string,
  query: CombinedMergeFilesQuery,
): AsyncGenerator<MergeConflictPaths> {
  const { signal, commits } = query;
  signal?.throwIfAborted();
  if (commits.length === 0) return;

  const child = Bun.spawn(
    [
      "git",
      "--no-pager",
      "--literal-pathspecs",
      "diff-tree",
      "--stdin",
      "-r",
      "--cc",
      "--name-only",
      "-z",
      "--format====COMMIT %H",
    ],
    {
      cwd,
      stdin: new Blob([`${commits.join("\n")}\n`]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const stdoutReader = child.stdout.getReader();
  const stderrReader = child.stderr.getReader();
  const abort = () => {
    child.kill("SIGKILL");
    stdoutReader.cancel().catch(() => {});
    stderrReader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });

  const stderrPromise = drainStderr(stderrReader);
  const decoder = new TextDecoder();
  let buffer = "";
  let currentCommit: string | undefined;
  let paths: string[] = [];

  try {
    for (;;) {
      signal?.throwIfAborted();
      let chunk: Awaited<ReturnType<typeof stdoutReader.read>>;
      try {
        chunk = await stdoutReader.read();
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\0");
      buffer = parts.pop()!;
      for (const part of parts) {
        if (part === "") continue;
        if (part.startsWith("===COMMIT ")) {
          if (currentCommit !== undefined && paths.length > 0) {
            yield { commit: currentCommit, paths };
          }
          currentCommit = part.slice(10);
          paths = [];
        } else {
          paths.push(part);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer !== "" && !buffer.startsWith("===COMMIT ")) {
      paths.push(buffer);
    }
    if (currentCommit !== undefined && paths.length > 0) {
      yield { commit: currentCommit, paths };
    }

    const exitCode = (await child.exited) ?? 1;
    signal?.throwIfAborted();
    if (exitCode !== 0) throw new GitError(exitCode, await stderrPromise);
  } finally {
    signal?.removeEventListener("abort", abort);
    if (!child.killed) child.kill("SIGKILL");
    try {
      await stdoutReader.cancel();
    } catch {
      // Reader already closed.
    }
    await child.exited;
    try {
      await stderrReader.cancel();
    } catch {
      // Reader already closed.
    }
    await stderrPromise;
  }
}
