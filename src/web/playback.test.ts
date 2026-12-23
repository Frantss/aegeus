import { describe, expect, test } from "bun:test";
import { playbackNext, playbackStart, reconcileSnapshot } from "./playback";

describe("snapshot playback", () => {
  test("cannot play an empty or single-snapshot history", () => {
    expect(playbackStart(0, -1)).toBeNull();
    expect(playbackStart(0, 0)).toBeNull();
  });

  test("starts at the selected snapshot and restarts at the end", () => {
    expect(playbackStart(1, 4)).toBe(1);
    expect(playbackStart(4, 4)).toBe(0);
  });

  test("advances only to snapshots and stops at the last", () => {
    expect(playbackNext(1, 3)).toEqual({ index: 2, finished: false });
    expect(playbackNext(2, 3)).toEqual({ index: 3, finished: true });
    expect(playbackNext(3, 3)).toEqual({ index: 3, finished: true });
  });

  test("reconciles manual selection by timestamp and keeps the tip following", () => {
    const refreshed = ["first", "inserted", "selected", "new tip"];
    expect(reconcileSnapshot("selected", refreshed)).toEqual({
      index: 2,
      removed: false,
    });
    expect(reconcileSnapshot("latest", refreshed)).toEqual({
      index: 3,
      removed: false,
    });
    expect(reconcileSnapshot("removed", refreshed)).toEqual({
      index: 3,
      removed: true,
    });
    expect(reconcileSnapshot("latest", [])).toEqual({
      index: -1,
      removed: false,
    });
  });
});
