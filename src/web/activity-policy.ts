import type { ContributorActivity } from "../analysis/dashboard-contracts";

export function activityPolicyLabel(
  policy: ContributorActivity["policy"],
): string {
  return [
    policy.merges === "exclude" ? "Non-merge commits" : "Merges included",
    "UTC committer date",
    policy.bots === "exclude" ? "Bots excluded" : "Bots included",
    `${policy.identity === "author" ? "Author" : "Committer"} identity`,
  ].join(" · ");
}
