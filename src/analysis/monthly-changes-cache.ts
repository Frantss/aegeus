import { createHash, randomUUID } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { MonthlyChanges } from "./dashboard-contracts";
import type { PathSelection } from "./files";
import { gitCli } from "../git/drivers/cli";
import { gitRecords } from "../git/drivers/process";

const VERSION = 2;
export const RENAME_POLICY =
  "First-parent renames within selection count edits; entering or leaving counts the full selected side. Copies count as additions.";
export const BINARY_POLICY =
  "Months containing selected binary changes have unavailable line counts; filtered binary changes are excluded.";

interface CacheOptions {
  readonly root: string;
  readonly anchorOid: string;
  readonly selection: PathSelection;
  readonly ignoreWhitespace: boolean;
  readonly signal?: AbortSignal;
  readonly cacheDirectory?: string;
}

async function output(options: CacheOptions, args: string[]): Promise<string> {
  let text = "";
  for await (const record of gitRecords(
    options.root,
    args,
    "\0",
    options.signal,
  ))
    text += `${record}\0`;
  return text.replace(/\0$/, "").replace(/\n$/, "");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function inheritedEnvironment(signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const child = Bun.spawn(["env", "-0"], { stdout: "pipe", stderr: "ignore" });
  const abort = () => child.kill();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const text = await new Response(child.stdout).text();
    const status = await child.exited;
    signal?.throwIfAborted();
    if (status !== 0) throw new Error("Cannot inspect Git environment");
    return text.split("\0").filter(Boolean).sort();
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export async function cacheKey(
  options: CacheOptions,
): Promise<{ key: string; worktree: string } | undefined> {
  if (options.cacheDirectory === undefined) return undefined;
  options.signal?.throwIfAborted();
  const connection = await gitCli().open(options.root);
  if (!(await connection.isHistoryCacheable!({ signal: options.signal })))
    return undefined;
  try {
    const env = await inheritedEnvironment(options.signal);
    const value = (name: string) =>
      env.find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1);
    if (
      value("GIT_ATTR_SOURCE") !== undefined ||
      value("GIT_REPLACE_REF_BASE") !== undefined ||
      value("GIT_GRAFT_FILE") !== undefined
    )
      return undefined;
    const [gitDirectory, worktree, config, version, attributesPath, execPath] =
      await Promise.all([
        output(options, ["rev-parse", "--absolute-git-dir"]),
        output(options, ["rev-parse", "--show-toplevel"]),
        output(options, ["config", "--null", "--list", "--show-origin"]),
        output(options, ["--version"]),
        output(options, ["rev-parse", "--git-path", "info/attributes"]),
        output(options, ["--exec-path"]),
      ]);
    options.signal?.throwIfAborted();
    if (/(?:^|\0)core\.attributesfile\n/i.test(config)) return undefined;
    const home = value("HOME");
    const xdg =
      value("XDG_CONFIG_HOME") ?? (home ? join(home, ".config") : undefined);
    const sources = [
      resolve(options.root, attributesPath),
      join(resolve(execPath, "../.."), "etc", "gitattributes"),
      "/etc/gitattributes",
      "/usr/local/etc/gitattributes",
      "/opt/homebrew/etc/gitattributes",
      ...(xdg ? [join(xdg, "git", "attributes")] : []),
    ];
    if ((await Promise.all(sources.map(exists))).some(Boolean))
      return undefined;
    const key = JSON.stringify({
      version: VERSION,
      gitDirectory: await realpath(gitDirectory),
      worktree: await realpath(worktree),
      gitVersion: version,
      config,
      env,
      anchorOid: options.anchorOid.toLowerCase(),
      include: [...new Set(options.selection.include)].sort(),
      exclude: [...new Set(options.selection.exclude)].sort(),
      allFiles: options.selection.allFiles,
      ignoreWhitespace: options.ignoreWhitespace,
    });
    return { key: createHash("sha256").update(key).digest("hex"), worktree };
  } catch {
    options.signal?.throwIfAborted();
    return undefined;
  }
}

function validDirectory(directory: unknown): directory is string {
  return (
    typeof directory === "string" &&
    !directory.includes("\0") &&
    !directory.includes("\ufffd") &&
    !(process.platform === "win32" && directory.includes("\\")) &&
    (directory === "" ||
      directory
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."))
  );
}

export async function historicalDirectories(
  options: CacheOptions,
  worktree: string,
): Promise<string[]> {
  const directories = new Set([""]);
  const args = [
    "-C",
    worktree,
    "-c",
    "diff.external=",
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--root",
    "--no-ext-diff",
    "--no-textconv",
    "--no-show-signature",
    "--no-renames",
    "--no-relative",
    "--format=",
    "--name-only",
    "-z",
    options.anchorOid,
    "--",
  ];
  for await (const path of gitRecords(
    options.root,
    args,
    "\0",
    options.signal,
  )) {
    const segments = path.split("/");
    segments.pop();
    let directory = "";
    for (const segment of segments) {
      directory = directory ? `${directory}/${segment}` : segment;
      if (!validDirectory(directory)) throw new Error("Invalid Git path");
      directories.add(directory);
    }
  }
  return [...directories].sort();
}

export async function attributeFingerprint(
  options: CacheOptions,
  worktree: string,
  directories: readonly string[],
): Promise<string> {
  const hash = createHash("sha256");
  const directorySet = new Set(directories);
  for await (const record of gitRecords(
    options.root,
    ["-C", worktree, "ls-files", "--stage", "-z"],
    "\0",
    options.signal,
  )) {
    const tab = record.indexOf("\t");
    if (tab < 0) throw new Error("Invalid Git index record");
    const path = record.slice(tab + 1);
    const slash = path.lastIndexOf("/");
    if (
      path.slice(slash + 1) === ".gitattributes" &&
      directorySet.has(slash < 0 ? "" : path.slice(0, slash))
    )
      hash.update(record).update("\0");
  }
  for (let start = 0; start < directories.length; start += 64) {
    options.signal?.throwIfAborted();
    const entries = await Promise.all(
      directories.slice(start, start + 64).map(async (directory) => {
        if (!validDirectory(directory))
          throw new Error("Invalid cached attribute directory");
        const path = join(worktree, directory, ".gitattributes");
        try {
          const stat = await lstat(path);
          if (!stat.isFile())
            throw new Error("Unsupported Git attributes file");
          return createHash("sha256")
            .update(await readFile(path, { signal: options.signal }))
            .digest("hex");
        } catch (error) {
          options.signal?.throwIfAborted();
          if (
            (error as NodeJS.ErrnoException).code === "ENOENT" ||
            (error as NodeJS.ErrnoException).code === "ENOTDIR"
          )
            return "absent";
          throw error;
        }
      }),
    );
    for (let index = 0; index < entries.length; index++)
      hash
        .update(directories[start + index]!)
        .update("\0")
        .update(entries[index]!)
        .update("\0");
  }
  return hash.digest("hex");
}

function valid(value: unknown): value is MonthlyChanges {
  if (!value || typeof value !== "object") return false;
  const data = value as MonthlyChanges;
  if (
    data.renamePolicy !== RENAME_POLICY ||
    data.binaryPolicy !== BINARY_POLICY ||
    !Array.isArray(data.months)
  )
    return false;
  let previous = "";
  for (const month of data.months) {
    if (
      !month ||
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(month.monthUtc) ||
      month.monthUtc <= previous
    )
      return false;
    if (previous) {
      const [year, number] = previous.split("-").map(Number);
      const next =
        number === 12
          ? `${year! + 1}-01`
          : `${year}-${String(number! + 1).padStart(2, "0")}`;
      if (month.monthUtc !== next) return false;
    }
    const count = (n: unknown) =>
      typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    if (!(
      (month.addedLines === null && month.deletedLines === null) ||
      (count(month.addedLines) && count(month.deletedLines))
    ))
      return false;
    previous = month.monthUtc;
  }
  return true;
}

export async function readCache(
  options: CacheOptions,
  context: { key: string; worktree: string },
): Promise<MonthlyChanges | undefined> {
  try {
    const content = await readFile(
      join(options.cacheDirectory!, `monthly-changes-${context.key}.json`),
      { encoding: "utf8", signal: options.signal },
    );
    const payload: unknown = JSON.parse(content);
    if (
      payload &&
      typeof payload === "object" &&
      (payload as { key?: unknown }).key === context.key &&
      valid((payload as { data?: unknown }).data) &&
      Array.isArray((payload as { directories?: unknown }).directories) &&
      (payload as { directories: unknown[] }).directories.every(
        validDirectory,
      ) &&
      (payload as { attributes?: unknown }).attributes ===
        (await attributeFingerprint(
          options,
          context.worktree,
          (payload as { directories: string[] }).directories,
        ))
    )
      return (payload as { data: MonthlyChanges }).data;
  } catch {
    options.signal?.throwIfAborted();
  }
  return undefined;
}

export async function writeCache(
  options: CacheOptions,
  key: string,
  data: MonthlyChanges,
  directories: readonly string[],
  attributes: string,
): Promise<void> {
  const target = join(options.cacheDirectory!, `monthly-changes-${key}.json`);
  const temporary = join(
    dirname(target),
    `.monthly-changes-${randomUUID()}.tmp`,
  );
  try {
    options.signal?.throwIfAborted();
    await mkdir(dirname(target), { recursive: true });
    await writeFile(
      temporary,
      JSON.stringify({ key, data, directories, attributes }),
      {
        flag: "wx",
        mode: 0o600,
        signal: options.signal,
      },
    );
    options.signal?.throwIfAborted();
    await rename(temporary, target);
  } catch {
    options.signal?.throwIfAborted();
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
