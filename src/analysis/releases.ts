import { spawn } from "node:child_process";
import type { Release } from "./dashboard-contracts";

async function git(
  root: string,
  args: string[],
  signal?: AbortSignal,
  input?: string,
): Promise<Buffer> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd: root, signal, stdio: "pipe" });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(output))
        : reject(
            new Error(
              `git ${args[0]} failed: ${Buffer.concat(errors).toString().trim()}`,
            ),
          ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

const MAX_TAG_BYTES = 1024 * 1024;
const MAX_BATCH_BYTES = 8 * MAX_TAG_BYTES;
const MAX_BATCH_OBJECTS = 1024;

async function readTags(
  root: string,
  ids: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const metadata = await git(
    root,
    ["cat-file", "--batch-check"],
    signal,
    `${ids.join("\n")}\n`,
  );
  const batches: string[][] = [];
  let batch: string[] = [];
  let batchBytes = 0;
  for (const [index, line] of metadata
    .toString()
    .trimEnd()
    .split("\n")
    .entries()) {
    const [, type, rawSize] = line.split(" ");
    const size = Number(rawSize);
    if (
      type !== "tag" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_TAG_BYTES
    )
      continue;
    if (
      batch.length >= MAX_BATCH_OBJECTS ||
      batchBytes + size > MAX_BATCH_BYTES
    ) {
      batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    batch.push(ids[index]!);
    batchBytes += size;
  }
  if (batch.length) batches.push(batch);
  const objects = new Map<string, string>();
  for (const ids of batches) {
    const result = await git(
      root,
      ["cat-file", "--batch"],
      signal,
      `${ids.join("\n")}\n`,
    );
    let offset = 0;
    for (const id of ids) {
      const end = result.indexOf(10, offset);
      if (end < 0) break;
      const header = result.toString("utf8", offset, end).split(" ");
      offset = end + 1;
      if (header[1] === "missing") continue;
      const size = Number(header[2]);
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        offset + size >= result.length
      )
        break;
      if (header[1] === "tag" && size <= MAX_TAG_BYTES)
        objects.set(id, result.toString("utf8", offset, offset + size));
      offset += size + 1;
    }
  }
  return objects;
}

export async function collectReleases(
  root: string,
  anchorOid: string,
  signal?: AbortSignal,
): Promise<readonly Release[]> {
  const refs = (
    await git(
      root,
      [
        "for-each-ref",
        "--format=%(refname:strip=2)%00%(objectname)",
        "refs/tags",
      ],
      signal,
    )
  )
    .toString()
    .trimEnd();
  if (!refs) return [];
  const tags = refs.split("\n").map((line) => {
    const [name, oid] = line.split("\0");
    return {
      name: name!,
      oid: oid!,
      tagTimeUtc: null as string | null,
      seen: new Set<string>(),
    };
  });
  let pending = tags;
  while (pending.length) {
    const objects = await readTags(
      root,
      [...new Set(pending.map((tag) => tag.oid))],
      signal,
    );
    const next: typeof tags = [];
    for (const tag of pending) {
      const object = objects.get(tag.oid);
      if (!object || tag.seen.has(tag.oid)) continue;
      tag.seen.add(tag.oid);
      const target = /^object ([0-9a-f]+)$/m.exec(object)?.[1];
      const seconds = /^tagger .* ([0-9]+) [+-][0-9]{4}$/m.exec(object)?.[1];
      if (tag.seen.size === 1 && seconds) {
        const time = new Date(Number(seconds) * 1000);
        if (Number.isFinite(time.getTime()))
          tag.tagTimeUtc = time.toISOString();
      }
      if (target) {
        tag.oid = target;
        next.push(tag);
      }
    }
    pending = next;
  }
  const history = (
    await git(root, ["log", "--format=%H%x00%cI", anchorOid, "--"], signal)
  ).toString();
  const commits = new Map(
    history
      .trimEnd()
      .split("\n")
      .map((line) => {
        const [oid, date] = line.split("\0");
        const time = Date.parse(date ?? "");
        return [
          oid!,
          Number.isFinite(time) ? new Date(time).toISOString() : null,
        ] as const;
      }),
  );
  return tags
    .flatMap((tag) => {
      const commitTimeUtc = commits.get(tag.oid);
      return commitTimeUtc
        ? [
            {
              name: tag.name,
              commit: tag.oid,
              commitTimeUtc,
              tagTimeUtc: tag.tagTimeUtc,
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        (a.tagTimeUtc ?? a.commitTimeUtc).localeCompare(
          b.tagTimeUtc ?? b.commitTimeUtc,
        ) ||
        a.name.localeCompare(b.name) ||
        a.commit.localeCompare(b.commit),
    );
}
