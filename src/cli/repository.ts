import type { History } from "../analysis/history";
import type { Repository } from "../git";

export function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("Interrupted");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

export function raceAbort<T>(
  signal: AbortSignal,
  promise: Promise<T>,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function emptyHistory(): History {
  return {
    commits: new Map(),
    snapshots: (async function* () {})(),
  };
}

export async function resolveOptionalTip(
  repo: Repository,
  ref: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (signal !== undefined) throwIfAborted(signal);
  try {
    const resolution = repo.resolve(ref);
    return signal === undefined
      ? await resolution
      : await raceAbort(signal, resolution);
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    let commits = repo.commits().limit(1);
    if (signal !== undefined) commits = commits.signal(signal);
    const first =
      signal === undefined
        ? await commits.first()
        : await raceAbort(signal, commits.first());
    if (first === undefined) return undefined;
    throw error;
  }
}
