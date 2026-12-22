import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Store } from "../storage";
import { abortError, throwIfAborted } from "./repository";

export interface DatabaseOptions {
  readonly database?: string;
  readonly noCache?: boolean;
}

const MEMORY_DATABASE = ":memory:";

export function cacheDirectory(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const xdg = env["XDG_CACHE_HOME"];
  if (xdg !== undefined && xdg !== "" && isAbsolute(xdg))
    return join(xdg, "theseus");
  if (platform === "darwin")
    return join(homeDirectory(env), "Library", "Caches", "theseus");
  if (platform === "win32") {
    const local = env["LOCALAPPDATA"];
    return local !== undefined && local !== ""
      ? join(local, "theseus", "Cache")
      : join(homeDirectory(env), "AppData", "Local", "theseus", "Cache");
  }
  return join(homeDirectory(env), ".cache", "theseus");
}

function homeDirectory(env: NodeJS.ProcessEnv): string {
  const home = env["HOME"] ?? env["USERPROFILE"];
  return home !== undefined && home !== "" ? home : homedir();
}

export async function resolveDatabasePath(
  repoPath: string,
  options: DatabaseOptions,
  signal?: AbortSignal,
): Promise<string> {
  if (signal !== undefined) throwIfAborted(signal);
  if (options.noCache === true) return MEMORY_DATABASE;
  if (options.database !== undefined) {
    if (options.database === MEMORY_DATABASE) return MEMORY_DATABASE;
    const explicit = resolve(options.database);
    await mkdir(dirname(explicit), { recursive: true });
    if (signal !== undefined) throwIfAborted(signal);
    return explicit;
  }

  const identity = await canonicalRepositoryIdentity(repoPath, signal);
  const digest = createHash("sha256").update(identity).digest("hex");
  const target = join(cacheDirectory(), `${digest}.sqlite`);
  await mkdir(dirname(target), { recursive: true });
  if (signal !== undefined) throwIfAborted(signal);
  return target;
}

async function canonicalRepositoryIdentity(
  repoPath: string,
  signal?: AbortSignal,
): Promise<string> {
  const canonicalInput = await realpath(resolve(repoPath));
  if (signal !== undefined) throwIfAborted(signal);
  let gitDirectory: string;
  try {
    gitDirectory = await gitOutput(
      canonicalInput,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      signal,
    );
  } catch {
    if (signal?.aborted) throw abortError(signal);
    const relative = await gitOutput(
      canonicalInput,
      ["rev-parse", "--git-common-dir"],
      signal,
    );
    gitDirectory = resolve(canonicalInput, relative);
  }
  if (signal !== undefined) throwIfAborted(signal);
  return await realpath(gitDirectory);
}

async function gitOutput(
  cwd: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  if (signal !== undefined) throwIfAborted(signal);
  const child = Bun.spawn(["git", "--no-pager", "-C", cwd, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const abort = () => child.kill("SIGKILL");
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (signal?.aborted) throw abortError(signal);
    if (exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed: ${stderr.trim() || "unknown error"}`,
      );
    }
    return stdout.trim();
  } finally {
    signal?.removeEventListener("abort", abort);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}

let storeOpening: Promise<void> = Promise.resolve();

function sourceProjectRoot(): string | undefined {
  const modulePath = fileURLToPath(import.meta.url);
  if (!existsSync(modulePath)) return undefined;
  const here = dirname(modulePath);
  if (basename(here) !== "cli" || basename(dirname(here)) !== "src")
    return undefined;
  const root = resolve(here, "..", "..");
  return existsSync(join(root, "reylo", "migrations")) ? root : undefined;
}

// Reylo finds SQL modules and migrations relative to process.cwd() in source
// runs. Serialize that switch around openStore only; bundled builds embed them.
export async function openDatabase(path: string): Promise<Store> {
  const root = sourceProjectRoot();
  if (root === undefined) {
    const { openStore } = await import("../storage");
    return openStore(path);
  }
  let release!: () => void;
  const previous = storeOpening;
  storeOpening = new Promise<void>((resolvePromise) => {
    release = resolvePromise;
  });
  await previous;
  const original = process.cwd();
  try {
    if (resolve(original) !== root) process.chdir(root);
    await import("reylo/register");
    const { openStore } = await import("../storage");
    return await openStore(path);
  } finally {
    try {
      if (resolve(process.cwd()) !== original) process.chdir(original);
    } finally {
      release();
    }
  }
}
