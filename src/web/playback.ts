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

export function playbackNext(
  selected: number,
  last: number,
): { index: number; finished: boolean } {
  const index = Math.max(0, Math.min(selected + 1, last));
  return { index, finished: index >= last };
}
