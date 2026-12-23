import { describe, expect, test } from "vite-plus/test";
import type { Datasets } from "../analysis/datasets";
import { completeMonths, turnoverIntervals } from "./change-data";

const time = (s: string) => Date.parse(`${s}T00:00:00Z`) / 1000;
const series = {
  labels: [],
  y: [],
  ts: [
    "2024-01-10T00:00:00",
    "2024-01-20T00:00:00",
    "2024-03-10T00:00:00",
    "2024-04-10T00:00:00",
  ],
};
const data: Datasets = {
  cohorts: series,
  authors: series,
  dirs: series,
  domains: series,
  exts: series,
  survival: {
    a: [
      [time("2024-01-10"), 10],
      [time("2024-01-20"), 8],
      [time("2024-03-10"), 3],
      [time("2024-04-10"), 0],
    ],
    b: [
      [time("2024-03-10"), 9],
      [time("2024-04-10"), 12],
    ],
  },
};

describe("change chart data", () => {
  test("excludes incomplete and future monthly totals without inventing values", () => {
    const monthly = {
      months: [
        { monthUtc: "2024-01", addedLines: 10, deletedLines: null },
        { monthUtc: "2024-02", addedLines: 7, deletedLines: 2 },
      ],
      renamePolicy: "",
      binaryPolicy: "",
    };
    expect(completeMonths(monthly, time("2024-02-15"))).toEqual([
      monthly.months[0]!,
    ]);
    expect(completeMonths(undefined, time("2024-02-15"))).toEqual([]);
  });
  test("uses last actual monthly observations and reconciles origin deltas", () => {
    const rows = turnoverIntervals(data, time("2024-03-31"));
    expect(rows).toEqual([
      {
        start: time("2024-01-20"),
        end: time("2024-03-10"),
        previous: 8,
        current: 12,
        loss: 5,
        gain: 9,
        percent: 62.5,
      },
    ]);
    expect(rows[0]!.previous - rows[0]!.loss + rows[0]!.gain).toBe(
      rows[0]!.current,
    );
  });
  test("snapshot intervals retain intra-month loss and regain without double counting", () => {
    const samples = {
      ...data,
      cohorts: {
        ...series,
        ts: [
          "2024-01-01T00:00:00",
          "2024-01-10T00:00:00",
          "2024-01-20T00:00:00",
          "2024-02-01T00:00:00",
        ],
      },
      survival: {
        a: [
          [time("2024-01-01"), 10],
          [time("2024-01-10"), 4],
          [time("2024-01-20"), 10],
          [time("2024-02-01"), 8],
        ] as [number, number][],
        b: [
          [time("2024-01-20"), 3],
          [time("2024-02-01"), 3],
        ] as [number, number][],
      },
    };
    const snapshots = turnoverIntervals(
      samples,
      time("2024-02-01"),
      "snapshot",
    );
    expect(snapshots.map(({ loss, gain }) => [loss, gain])).toEqual([
      [6, 0],
      [0, 9],
      [2, 0],
    ]);
    expect(
      snapshots.every(
        (row) => row.previous - row.loss + row.gain === row.current,
      ),
    ).toBe(true);
    expect(turnoverIntervals(samples, time("2024-02-01"))).toEqual([
      {
        start: time("2024-01-20"),
        end: time("2024-02-01"),
        previous: 13,
        current: 11,
        loss: 2,
        gain: 0,
        percent: (2 / 13) * 100,
      },
    ]);
    expect(
      turnoverIntervals(samples, time("2024-01-10"), "snapshot"),
    ).toHaveLength(1);
  });
  test("does not fill missing observations after an origin appears", () => {
    const incomplete = {
      ...data,
      survival: {
        a: [
          [time("2024-01-20"), 8],
          [time("2024-04-10"), 2],
        ] as [number, number][],
      },
    };
    expect(turnoverIntervals(incomplete, time("2024-04-30"))).toEqual([]);
  });
  test("reports no percentage when the prior snapshot is empty", () => {
    const empty = {
      ...data,
      survival: {
        a: [
          [time("2024-01-20"), 0],
          [time("2024-03-10"), 4],
        ] as [number, number][],
      },
    };
    expect(turnoverIntervals(empty, time("2024-03-31"))[0]!.percent).toBeNull();
  });
});
