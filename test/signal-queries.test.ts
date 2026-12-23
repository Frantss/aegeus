import { expect, test } from "bun:test";
import type { DashboardOwnership } from "../src/insights/dashboard-types";
import { ownershipMatching } from "../src/web/signal-queries";

function owner(name: string, lines: number): DashboardOwnership {
  return {
    module: { id: name, name, fileCount: 1 },
    totalLines: lines,
    contributors: [
      {
        name: "Contributor",
        lines,
        share: 1,
        latestModuleTouch: null,
        unknown: false,
      },
    ],
    missingFiles: [],
    unknownLines: 0,
  };
}

test("ownership search covers the full ranked list and respects the minimum", () => {
  const rows = Array.from({ length: 30 }, (_, index) =>
    owner(`Module ${index}`, 100 - index),
  );
  expect(ownershipMatching(rows, 0, "")).toHaveLength(30);
  expect(
    ownershipMatching(rows, 0, " MODULE 29 ").map((row) => row.module.name),
  ).toEqual(["Module 29"]);
  expect(ownershipMatching(rows, 80, "module 29")).toEqual([]);
  expect(rows[0]?.module.name).toBe("Module 0");
});
