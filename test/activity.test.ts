import { describe, expect, test } from "vite-plus/test";
import { buildContributorActivity } from "../src/analysis/activity";
import type { Commit } from "../src/git/driver";

let nextOid = 0;
function commit(
  name: string,
  email: string,
  day: string,
  parents: string[] = [],
): Commit {
  return {
    oid: (++nextOid).toString(16).padStart(40, "0"),
    parents,
    author: { name, email },
    authoredAt: new Date(day),
    committedAt: new Date(day),
  };
}

describe("contributor activity", () => {
  test("groups author aliases, excludes bots and merges, and uses UTC days", () => {
    const result = buildContributorActivity(
      [
        commit("Alice", "alice@example.com", "2024-02-29T23:30:00-02:00"),
        commit("A. Alice", "ALICE@example.com", "2024-02-29T01:00:00Z"),
        commit("Build[bot]", "build@example.com", "2024-03-01T01:00:00Z"),
        commit("Alice", "alice@example.com", "2024-03-01T02:00:00Z", [
          "a",
          "b",
        ]),
        commit("Future", "future@example.com", "2024-04-01T00:00:00Z"),
      ],
      Date.parse("2024-03-02T00:00:00Z") / 1000,
    );
    expect(result.contributors).toHaveLength(1);
    expect(result.contributors[0]!.days).toEqual([
      { dayUtc: "2024-02-29", commits: 1 },
      { dayUtc: "2024-03-01", commits: 1 },
    ]);
    expect(JSON.stringify(result)).not.toContain("example.com");
    expect(result.policy).toMatchObject({
      identity: "author",
      merges: "exclude",
      bots: "exclude",
      traversal: "reachable",
    });
  });
  test("keeps same-name identities distinct and redacts names containing emails", () => {
    const result = buildContributorActivity(
      [
        commit(
          "Sam sam@private.test",
          "a@private.test",
          "2023-01-01T00:00:00Z",
        ),
        commit(
          "Sam sam@private.test",
          "b@private.test",
          "2023-01-01T00:00:00Z",
        ),
      ],
      1700000000,
    );
    expect(result.contributors).toHaveLength(2);
    expect(result.contributors[0]!.id).not.toBe(result.contributors[1]!.id);
    expect(JSON.stringify(result)).not.toContain("@private.test");
  });
  test("uses the earliest eligible commit OID deterministically and keeps it for later additions", () => {
    const first = commit("Alice", "alice@example.com", "2024-01-01T00:00:00Z");
    const tied = commit(
      "Alice Alias",
      "ALICE@example.com",
      "2024-01-01T00:00:00Z",
    );
    first.oid = "b".repeat(40);
    tied.oid = "a".repeat(40);
    const later = commit("Alice", "alice@example.com", "2024-02-01T00:00:00Z");
    const merge = commit("Alice", "alice@example.com", "2023-01-01T00:00:00Z", [
      "a",
      "b",
    ]);
    const anchor = Date.parse("2025-01-01T00:00:00Z") / 1000;
    const original = buildContributorActivity([first, tied, merge], anchor);
    const reordered = buildContributorActivity([merge, tied, first], anchor);
    const appended = buildContributorActivity(
      [first, tied, merge, later],
      anchor,
    );
    expect(original).toEqual(reordered);
    expect(original.contributors[0]!.id).toBe(tied.oid);
    expect(appended.contributors[0]!.id).toBe(tied.oid);
    expect(JSON.stringify(appended)).not.toContain("alice@example.com");
  });
  test("uses committer time for UTC buckets, observation start and cutoff", () => {
    const included = commit(
      "Author",
      "author@example.com",
      "2030-01-01T00:00:00Z",
    );
    included.committedAt = new Date("2024-02-29T23:30:00-02:00");
    const excluded = commit(
      "Later",
      "later@example.com",
      "2020-01-01T00:00:00Z",
    );
    excluded.committedAt = new Date("2024-03-02T00:00:01Z");
    const result = buildContributorActivity(
      [included, excluded],
      Date.parse("2024-03-02T00:00:00Z") / 1000,
    );
    expect(result.observationStartUtc).toBe("2024-03-01T01:30:00.000Z");
    expect(result.contributors).toHaveLength(1);
    expect(result.contributors[0]!.name).toBe("Author");
    expect(result.contributors[0]!.days).toEqual([
      { dayUtc: "2024-03-01", commits: 1 },
    ]);
    expect(result.policy.excludedAfterAnchor).toBe(1);
  });
  test("reports all reachable future-dated commits even when otherwise ineligible", () => {
    const anchor = Date.parse("2024-03-01T00:00:00Z") / 1000;
    const atAnchor = commit(
      "Author",
      "author@example.com",
      "2024-03-01T00:00:00Z",
    );
    const futureMerge = commit(
      "Author",
      "author@example.com",
      "2024-03-02T00:00:00Z",
      ["a", "b"],
    );
    const futureBot = commit(
      "Build[bot]",
      "build@example.com",
      "2024-03-03T00:00:00Z",
    );
    const result = buildContributorActivity(
      [atAnchor, futureMerge, futureBot],
      anchor,
    );
    expect(result.policy.excludedAfterAnchor).toBe(2);
    expect(result.contributors[0]!.days).toEqual([
      { dayUtc: "2024-03-01", commits: 1 },
    ]);
    expect(
      buildContributorActivity([atAnchor], anchor).policy.excludedAfterAnchor,
    ).toBeUndefined();
  });
  test("has a bounded empty observation and rejects invalid anchors", () => {
    const result = buildContributorActivity([], 0);
    expect(result.observationStartUtc).toBe(result.observationEndUtc);
    expect(result.contributors).toEqual([]);
    expect(() => buildContributorActivity([], NaN)).toThrow();
  });
});
