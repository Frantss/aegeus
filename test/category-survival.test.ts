import { expect, test } from "vite-plus/test";
import {
  categoryCurves,
  chartMaximum,
  commonAge,
  curveAt,
  firstCrossing,
  sampleAt,
  stepPoints,
} from "../src/web/category-survival";
import { survivalCurve } from "../src/charts";

const year = 365.25 * 24 * 60 * 60;

test("uses independent category histories and their entry denominators", () => {
  const curves = categoryCurves({
    kind: "extension",
    categories: [
      {
        label: ".ts",
        histories: {
          a: [
            [0, 10],
            [year, 5],
            [2 * year, 1],
            [3 * year, 1],
          ],
        },
      },
      {
        label: ".js",
        histories: {
          b: [
            [0, 4],
            [year, 4],
            [2 * year, 4],
            [3 * year, 4],
          ],
        },
      },
      { label: "empty", histories: { c: [[0, 0]] } },
    ],
  });
  expect(curves.map((curve) => curve.denominator)).toEqual([10, 4, 0]);
  expect(curves[0]!.points).not.toEqual(curves[1]!.points);
  expect(curves[2]!.points).toEqual([]);
  expect(firstCrossing(curves[0]!.points)).toBe(1);
  expect(firstCrossing(curves[1]!.points)).toBeNull();
});

test("restricts sampled steps to common observed ages without extrapolation", () => {
  const curves = categoryCurves({
    kind: "directory",
    categories: [
      {
        label: "a",
        histories: {
          a: [
            [0, 10],
            [year, 8],
            [2 * year, 5],
            [3 * year, 4],
          ],
        },
      },
      {
        label: "b",
        histories: {
          b: [
            [0, 10],
            [2 * year, 8],
            [4 * year, 5],
          ],
        },
      },
    ],
  });
  expect(commonAge(curves)).toEqual([0, 3]);
  expect(curveAt(curves[0]!.points, -1)).toBeNull();
  expect(curveAt(curves[1]!.points, 5)).toBeNull();
  expect(curveAt(curves[0]!.points, 1.5)).toBe(80);
  expect(sampleAt(curves[0]!.points, 1.5)?.years).toBe(1);
  expect(stepPoints(curves[0]!.points, 0.5, 1.5)).toEqual([
    { years: 0.5, percent: 100 },
    { years: 1, percent: 100 },
    { years: 1, percent: 80 },
    { years: 1.5, percent: 80 },
  ]);
  expect(commonAge([curves[0]!, { ...curves[1]!, points: [] }])).toBeNull();
  expect(commonAge([])).toBeNull();
});

test("preserves estimator increases caused by category moves", () => {
  const [curve] = categoryCurves({
    kind: "language",
    categories: [
      {
        label: "TypeScript",
        histories: {
          a: [
            [0, 10],
            [year, 15],
            [2 * year, 15],
          ],
        },
      },
    ],
  });
  expect(curve!.points[1]!.percent).toBe(150);
});

test("includes the final observed loss but does not treat censoring as loss", () => {
  const loss = {
    a: [
      [0, 10],
      [year, 4],
    ] as [number, number][],
  };
  const censored = {
    a: [
      [0, 10],
      [year, 10],
    ] as [number, number][],
  };
  const [lost, retained] = categoryCurves({
    kind: "extension",
    categories: [
      { label: "loss", histories: loss },
      { label: "censored", histories: censored },
    ],
  });
  expect(lost!.points).toEqual([
    { years: 0, percent: 100 },
    { years: 1, percent: 40 },
  ]);
  expect(retained!.points).toEqual([
    { years: 0, percent: 100 },
    { years: 1, percent: 100 },
  ]);
  expect(firstCrossing(lost!.points)).toBe(1);
  expect(firstCrossing(retained!.points)).toBeNull();
  expect(commonAge([lost!, retained!])).toEqual([0, 1]);
  expect(survivalCurve(loss)).toEqual([{ years: 1, percent: 100 }]);
});

test("earlier censoring does not create a later 50% crossing", () => {
  const histories = {
    short: [
      [0, 10],
      [year, 10],
    ] as [number, number][],
    long: [
      [0, 10],
      [year, 10],
      [2 * year, 10],
    ] as [number, number][],
  };
  const [curve] = categoryCurves({
    kind: "author",
    categories: [{ label: "A", histories }],
  });
  expect(curve!.points).toEqual([
    { years: 0, percent: 100 },
    { years: 1, percent: 100 },
    { years: 2, percent: 100 },
  ]);
  expect(firstCrossing(curve!.points)).toBeNull();
  expect(survivalCurve(histories)[1]!.percent).toBe(50);
});

test("uses remaining counts for repeated losses and recoveries", () => {
  const curves = categoryCurves({
    kind: "extension",
    categories: [
      {
        label: "loss",
        histories: {
          a: [
            [0, 10],
            [year, 5],
            [2 * year, 0],
            [3 * year, 5],
          ],
        },
      },
      {
        label: "recovery",
        histories: {
          a: [
            [0, 10],
            [year, 5],
            [2 * year, 8],
            [3 * year, 12],
          ],
        },
      },
    ],
  });
  expect(curves[0]!.points.map((point) => point.percent)).toEqual([100, 50, 0]);
  expect(curves[0]!.points.at(-1)!.years).toBe(2);
  expect(curveAt(curves[0]!.points, 3)).toBeNull();
  expect(curves[1]!.points.map((point) => point.percent)).toEqual([
    100, 50, 80, 120,
  ]);
  expect(chartMaximum(curves)).toBe(125);
  expect(chartMaximum([])).toBe(100);
});

test("applies simultaneous loss before censoring and uses remaining counts later", () => {
  const [curve] = categoryCurves({
    kind: "directory",
    categories: [
      {
        label: "src",
        histories: {
          short: [
            [0, 10],
            [year, 5],
          ],
          long: [
            [0, 10],
            [year, 8],
            [2 * year, 4],
          ],
        },
      },
    ],
  });
  expect(curve!.points.map((point) => point.percent)).toEqual([100, 65, 32.5]);
  expect(firstCrossing(curve!.points)).toBe(2);
});
