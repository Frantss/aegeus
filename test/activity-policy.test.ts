import { describe, expect, test } from "vite-plus/test";
import { activityPolicyLabel } from "../src/web/activity-policy";
import type { ContributorActivity } from "../src/analysis/dashboard-contracts";

describe("activity policy label", () => {
  const policy: ContributorActivity["policy"] = {
    traversal: "reachable",
    merges: "exclude",
    identity: "author",
    bots: "exclude",
    botRule: "bot rule",
  };

  test("distinguishes commit date from author identity", () => {
    expect(activityPolicyLabel(policy)).toBe(
      "Non-merge commits · UTC committer date · Bots excluded · Author identity",
    );
  });

  test("reflects included merges, bots and committer identity", () => {
    expect(
      activityPolicyLabel({
        ...policy,
        merges: "include",
        bots: "include",
        identity: "committer",
      }),
    ).toBe(
      "Merges included · UTC committer date · Bots included · Committer identity",
    );
  });
});
