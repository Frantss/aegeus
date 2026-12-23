import { describe, expect, test } from "vite-plus/test";
import {
  readoutPlacement,
  readoutText,
  readoutWidth,
  type ReadoutContent,
} from "./chart-readout";

const at = (x: number, y: number, extra: Partial<ReadoutContent> = {}) => ({
  title: "Apr 2, 2024",
  rows: [{ label: "Lines", value: "61,517" }],
  x,
  y,
  ...extra,
});

describe("chart readout", () => {
  test("sits right of the point it reads", () => {
    expect(readoutPlacement(at(100, 40), 800, 300)).toEqual({
      left: 112,
      width: 160,
      top: 26,
    });
  });

  test("widens for long lines, up to a limit", () => {
    const short = readoutWidth(at(0, 0));
    const long = readoutWidth(
      at(0, 0, {
        rows: [{ label: "JavaScript", value: "44,571 lines · 100.0%" }],
      }),
    );
    expect(long).toBeGreaterThan(short);
    expect(
      readoutWidth(at(0, 0, { rows: [{ label: "x".repeat(90), value: "1" }] })),
    ).toBe(320);
  });

  test("flips left at the right edge and stays inside the host", () => {
    const place = readoutPlacement(at(760, 40), 800, 300);
    expect(place.left).toBe(760 - 12 - place.width);
    expect(place.left + place.width).toBeLessThanOrEqual(800);
  });

  test("never leaves a narrow host", () => {
    const place = readoutPlacement(at(150, 40), 300, 300);
    expect(place.left).toBeGreaterThanOrEqual(0);
    expect(place.left + place.width).toBeLessThanOrEqual(300);
    const tiny = readoutPlacement(at(60, 40), 120, 300);
    expect(tiny.left).toBe(0);
  });

  test("hangs from below for points low in the chart, and above for strips", () => {
    expect(readoutPlacement(at(10, 250), 800, 300)).toMatchObject({
      bottom: 36,
    });
    expect(
      readoutPlacement(at(10, 0, { placement: "above" }), 800, 32),
    ).toMatchObject({ bottom: 44 });
  });

  test("reads as one sentence for screen readers", () => {
    expect(
      readoutText({
        title: "2024-03-01",
        rows: [
          { label: "src", value: "1,200" },
          { label: "Total", value: "1,500", total: true },
        ],
        x: 0,
        y: 0,
      }),
    ).toBe("2024-03-01. src: 1,200. Total: 1,500");
  });
});
