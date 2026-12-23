export function reconcileSnapshot(
  cursor: string,
  stamps: readonly string[],
): { index: number; removed: boolean } {
  if (cursor === "latest") return { index: stamps.length - 1, removed: false };
  const index = stamps.indexOf(cursor);
  return index < 0
    ? { index: stamps.length - 1, removed: true }
    : { index, removed: false };
}

export function playbackStart(selected: number, last: number): number | null {
  if (last < 1) return null;
  return selected >= last ? 0 : Math.max(0, selected);
}

/** Playback pace at 1×: one snapshot interval on average per second. */
export const SNAPSHOT_STEP_MS = 1000;
/** The longest frame playback trusts, so a stalled tab cannot jump ahead. */
export const MAX_FRAME_MS = 250;

/** How long the whole history takes to play at a speed. */
export function playbackSpanMs(last: number, rate: number): number {
  return (Math.max(1, last) * SNAPSHOT_STEP_MS) / Math.max(0.01, rate);
}

/**
 * Moves the playhead, a 0 to 1 position on the time axis, forward by the time
 * a frame took. Real time between frames maps to history time, so irregular
 * snapshot spacing plays at its true pace.
 */
export function advancePlayhead(
  position: number,
  elapsedMs: number,
  last: number,
  rate: number,
): { position: number; finished: boolean } {
  const elapsed = Math.min(MAX_FRAME_MS, Math.max(0, elapsedMs));
  const next = Math.min(1, position + elapsed / playbackSpanMs(last, rate));
  return { position: next, finished: next >= 1 };
}

/**
 * The latest snapshot at or before a playhead position. Readings always come
 * from this real snapshot; only the playhead itself moves between snapshots.
 */
export function snapshotAtPosition(
  positions: readonly number[],
  position: number,
): number {
  let found = 0;
  for (let index = 0; index < positions.length; index++) {
    if (positions[index]! <= position + 1e-9) found = index;
    else break;
  }
  return found;
}

/**
 * Calls `frame` with the milliseconds since the previous frame until it returns
 * false or the returned cancel function runs. The first frame has zero elapsed
 * time, so starting never jumps.
 */
export function runFrames(
  frame: (elapsedMs: number) => boolean,
  scheduler: {
    request: (callback: (now: number) => void) => number;
    cancel: (handle: number) => void;
  },
): () => void {
  let previous: number | null = null;
  let handle: number | null = null;
  const tick = (now: number) => {
    const elapsed = previous === null ? 0 : now - previous;
    previous = now;
    handle = frame(elapsed) ? scheduler.request(tick) : null;
  };
  handle = scheduler.request(tick);
  return () => {
    if (handle !== null) scheduler.cancel(handle);
    handle = null;
  };
}

/** Where a paused playhead stood: the snapshot on show and the exact position between snapshots. */
export interface PausedPlayhead {
  stamp: string;
  position: number;
}

/**
 * The position to resume from, or null to start at the selected snapshot.
 * A pause is kept only while the same snapshot is still selected and the
 * position still falls between it and the next one, so a seek, a step or a
 * refreshed timeline always snaps to a real snapshot.
 */
export function resumePosition(
  paused: PausedPlayhead | null,
  stamps: readonly string[],
  positions: readonly number[],
  selected: number,
): number | null {
  if (paused === null || stamps[selected] !== paused.stamp) return null;
  const start = positions[selected];
  const next = positions[selected + 1];
  if (start === undefined || paused.position < start) return null;
  if (next !== undefined && paused.position >= next) return null;
  return paused.position;
}
