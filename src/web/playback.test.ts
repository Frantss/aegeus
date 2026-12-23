import { describe, expect, test } from "vite-plus/test";
import {
  MAX_FRAME_MS,
  advancePlayhead,
  playbackSpanMs,
  playbackStart,
  reconcileSnapshot,
  resumePosition,
  runFrames,
  snapshotAtPosition,
} from "./playback";

describe("snapshot playback", () => {
  test("cannot play an empty or single-snapshot history", () => {
    expect(playbackStart(0, -1)).toBeNull();
    expect(playbackStart(0, 0)).toBeNull();
  });

  test("starts at the selected snapshot and restarts at the end", () => {
    expect(playbackStart(1, 4)).toBe(1);
    expect(playbackStart(4, 4)).toBe(0);
  });

  test("plays the whole history at one snapshot interval per second on average", () => {
    expect(playbackSpanMs(4, 1)).toBe(4000);
    expect(playbackSpanMs(4, 2)).toBe(2000);
    expect(playbackSpanMs(4, 0.5)).toBe(8000);
  });

  test("moves the playhead continuously with elapsed time", () => {
    let position = 0;
    const seen: number[] = [];
    for (let frame = 0; frame < 30; frame++) {
      position = advancePlayhead(position, 16, 4, 1).position;
      seen.push(position);
    }
    for (let index = 1; index < seen.length; index++)
      expect(seen[index]! - seen[index - 1]!).toBeCloseTo(16 / 4000, 9);
    expect(seen[seen.length - 1]!).toBeLessThan(0.25);
    expect(advancePlayhead(0, 16, 4, 2).position).toBeCloseTo(32 / 4000, 9);
  });

  test("caps a stalled frame and finishes exactly at the end", () => {
    expect(advancePlayhead(0, 10_000, 4, 1).position).toBeCloseTo(
      MAX_FRAME_MS / 4000,
      9,
    );
    expect(advancePlayhead(0.5, -20, 4, 1).position).toBe(0.5);
    expect(advancePlayhead(0.99, 250, 4, 1)).toEqual({
      position: 1,
      finished: true,
    });
  });

  test("reads the latest real snapshot at or before the playhead", () => {
    const positions = [0, 0.05, 0.1, 0.8, 1];
    expect(snapshotAtPosition(positions, 0)).toBe(0);
    expect(snapshotAtPosition(positions, 0.07)).toBe(1);
    expect(snapshotAtPosition(positions, 0.5)).toBe(2);
    expect(snapshotAtPosition(positions, 0.8)).toBe(3);
    expect(snapshotAtPosition(positions, 1)).toBe(4);
  });

  test("runs frames from zero elapsed time until stopped or cancelled", () => {
    const queue: ((now: number) => void)[] = [];
    let cancelled = 0;
    const scheduler = {
      request: (callback: (now: number) => void) => queue.push(callback),
      cancel: () => cancelled++,
    };
    const elapsed: number[] = [];
    runFrames((ms) => {
      elapsed.push(ms);
      return elapsed.length < 3;
    }, scheduler);
    for (const now of [100, 116, 150, 200]) queue.shift()?.(now);
    expect(elapsed).toEqual([0, 16, 34]);
    expect(queue).toHaveLength(0);

    const cancel = runFrames(() => true, scheduler);
    queue.shift()?.(0);
    cancel();
    expect(cancelled).toBe(1);
  });

  test("resumes from the exact paused position between snapshots", () => {
    const stamps = ["a", "b", "c"];
    const positions = [0, 0.4, 1];
    expect(
      resumePosition({ stamp: "b", position: 0.55 }, stamps, positions, 1),
    ).toBe(0.55);
    expect(
      resumePosition({ stamp: "a", position: 0.1 }, stamps, positions, 0),
    ).toBe(0.1);
  });

  test("snaps to the snapshot after a seek, a step or a refresh", () => {
    const stamps = ["a", "b", "c"];
    const positions = [0, 0.4, 1];
    expect(resumePosition(null, stamps, positions, 1)).toBeNull();
    expect(
      resumePosition({ stamp: "b", position: 0.55 }, stamps, positions, 2),
    ).toBeNull();
    expect(
      resumePosition(
        { stamp: "b", position: 0.55 },
        ["a", "x", "c"],
        positions,
        1,
      ),
    ).toBeNull();
    expect(
      resumePosition({ stamp: "b", position: 0.3 }, stamps, positions, 1),
    ).toBeNull();
    expect(
      resumePosition({ stamp: "a", position: 0.4 }, stamps, positions, 0),
    ).toBeNull();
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
