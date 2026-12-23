import type { Commit } from "../git/driver";
import type { ContributorActivity } from "./dashboard-contracts";

const EMAIL =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi;
const BOT = /(?:\[bot\]|\bbot\b)/i;

export function buildContributorActivity(
  commits: readonly Commit[],
  anchorSeconds: number,
): ContributorActivity {
  const end = new Date(anchorSeconds * 1000);
  if (!Number.isFinite(end.getTime()))
    throw new RangeError("Invalid activity anchor");
  const observed = commits.filter(
    (commit) =>
      Number.isFinite(commit.committedAt.getTime()) &&
      commit.committedAt <= end,
  );
  const excludedAfterAnchor = commits.filter(
    (commit) => commit.committedAt.getTime() > end.getTime(),
  ).length;
  const first = observed.reduce(
    (time, commit) => Math.min(time, commit.committedAt.getTime()),
    end.getTime(),
  );
  const people = new Map<
    string,
    {
      names: Map<string, number>;
      days: Map<string, number>;
      firstTime: number;
      firstOid: string;
    }
  >();
  for (const commit of observed) {
    const { name, email } = commit.author;
    if (commit.parents.length > 1 || BOT.test(name) || BOT.test(email))
      continue;
    const identity =
      email.trim().toLowerCase() ||
      name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!identity) continue;
    const key = `${email.trim() ? "email" : "name"}\0${identity}`;
    const time = commit.committedAt.getTime();
    const person = people.get(key) ?? {
      names: new Map(),
      days: new Map(),
      firstTime: time,
      firstOid: commit.oid,
    };
    if (
      time < person.firstTime ||
      (time === person.firstTime && commit.oid < person.firstOid)
    ) {
      person.firstTime = time;
      person.firstOid = commit.oid;
    }
    const safeName =
      name.replace(EMAIL, "[redacted]").trim().replace(/\s+/g, " ") ||
      "Unknown";
    person.names.set(safeName, (person.names.get(safeName) ?? 0) + 1);
    const day = commit.committedAt.toISOString().slice(0, 10);
    person.days.set(day, (person.days.get(day) ?? 0) + 1);
    people.set(key, person);
  }
  return {
    observationStartUtc: new Date(first).toISOString(),
    observationEndUtc: end.toISOString(),
    policy: {
      traversal: "reachable",
      merges: "exclude",
      identity: "author",
      bots: "exclude",
      botRule:
        "Author name or email contains [bot] or the word bot, case-insensitive.",
      ...(excludedAfterAnchor > 0 ? { excludedAfterAnchor } : {}),
    },
    contributors: [...people.values()]
      .map((person) => ({
        id: person.firstOid,
        name: [...person.names].sort(
          ([a, ac], [b, bc]) => bc - ac || a.localeCompare(b),
        )[0]![0],
        days: [...person.days]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([dayUtc, commits]) => ({ dayUtc, commits })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  };
}
