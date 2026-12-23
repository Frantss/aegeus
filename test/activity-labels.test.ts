import { describe, expect, test } from "vite-plus/test";
import { activityLabels } from "../src/web/activity-labels";

describe("activity contributor labels", () => {
  const contributors = [
    { id: "private-b@example.com", name: "Alex", days: [] },
    { id: "private-a@example.com", name: "Alex", days: [] },
    { id: "other@example.com", name: "Alex (1)", days: [] },
    { id: "third@example.com", name: "Sam", days: [] },
    { id: "fourth@example.com", name: "Pat <pat@example.com>", days: [] },
  ];

  test("disambiguates by stable identity without exposing it or colliding with names", () => {
    const labels = activityLabels(contributors);
    expect(labels.get("private-a@example.com")).toBe("Alex (2)");
    expect(labels.get("private-b@example.com")).toBe("Alex (3)");
    expect(labels.get("other@example.com")).toBe("Alex (1)");
    expect(labels.get("third@example.com")).toBe("Sam");
    expect(labels.get("fourth@example.com")).toBe("Pat <[redacted]>");
    expect([...labels.values()].every((label) => !label.includes("@"))).toBe(
      true,
    );
  });

  test("keeps identity labels stable when contributors are reordered", () => {
    const first = activityLabels(contributors);
    const reordered = activityLabels([...contributors].reverse());
    for (const person of contributors)
      expect(reordered.get(person.id)).toBe(first.get(person.id));
  });
});
