import { describe, expect, test } from "vite-plus/test";
import { languageForExtension } from "../src/analysis/language-families";
import {
  extensionChoices,
  pairValues,
  shareChange,
} from "../src/web/comparison-data";

describe("extension comparison", () => {
  const series = {
    labels: [".js", ".jsx", ".ts", ".odd", ""],
    y: [
      [2, 0],
      [3, 0],
      [5, 0],
      [8, 0],
      [1, 0],
    ],
    ts: ["a", "b"],
  };
  test("groups only known families and preserves raw categories", () => {
    expect(languageForExtension(".mjs")).toBe("JavaScript");
    expect(languageForExtension(".cts")).toBe("TypeScript");
    expect(languageForExtension(".odd")).toBe(".odd");
    expect(languageForExtension("")).toBe("");
    expect(extensionChoices(series)).toEqual([
      { name: "JavaScript", indexes: [0, 1] },
      { name: "TypeScript", indexes: [2] },
      { name: ".odd", indexes: [3] },
      { name: "", indexes: [4] },
    ]);
  });
  test("normalizes against the pair and handles zero totals", () => {
    expect(pairValues(series, [0, 1], [2], 0)).toEqual({
      first: 5,
      second: 5,
      firstShare: 50,
      secondShare: 50,
    });
    expect(pairValues(series, [0, 1], [2], 1).firstShare).toBeNull();
  });
  test("share change is in percentage points and guards zero totals", () => {
    expect(shareChange(30, 10, 100, 100)).toBe(20);
    expect(shareChange(10, 30, 100, 100)).toBe(-20);
    expect(shareChange(0, 0, 0, 100)).toBeNull();
  });
});
