import { createHash } from "node:crypto";
import type { Commit } from "../git";
import type { DashboardSignals } from "./dashboard-types";

const EMAIL =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi;
const normalize = (value: string) =>
  value.trim().replace(/\s+/g, " ").toLowerCase();

export function contributorAliasesFromCommits(
  commits: Iterable<Pick<Commit, "author">>,
  signal?: AbortSignal,
): NonNullable<DashboardSignals["contributorAliases"]> {
  const namesByIdentity = new Map<string, Map<string, number>>();
  const identitiesByName = new Map<string, Set<string>>();
  for (const { author } of commits) {
    signal?.throwIfAborted();
    const name = author.name.trim();
    const email = author.email.trim().toLowerCase();
    const value = email || normalize(name);
    if (!value || !name) continue;
    const key = createHash("sha256")
      .update(email ? "email" : "name")
      .update("\0")
      .update(value)
      .digest("hex");
    const names = namesByIdentity.get(key) ?? new Map<string, number>();
    names.set(name, (names.get(name) ?? 0) + 1);
    namesByIdentity.set(key, names);
    if (name.match(EMAIL)) continue;
    const identities =
      identitiesByName.get(normalize(name)) ?? new Set<string>();
    identities.add(key);
    identitiesByName.set(normalize(name), identities);
  }
  const result: { name: string; aliases: string[] }[] = [];
  for (const names of namesByIdentity.values()) {
    signal?.throwIfAborted();
    const mostFrequent =
      [...names].sort(
        ([a, ac], [b, bc]) => bc - ac || (a < b ? -1 : a > b ? 1 : 0),
      )[0]?.[0] ?? "";
    const rawName = mostFrequent;
    const withoutEmail = rawName
      .replace(EMAIL, " ")
      .replace(/[<>()[\]{}"'.,;:]/g, " ")
      .trim();
    if (!withoutEmail) continue;
    const name = rawName.replace(EMAIL, "[redacted]").trim() || "Unknown";
    if (
      name === "Unknown" ||
      (identitiesByName.get(normalize(name))?.size ?? 0) > 1
    )
      continue;
    const aliases = [...names.keys()]
      .filter(
        (alias) =>
          !alias.match(EMAIL) &&
          identitiesByName.get(normalize(alias))?.size === 1,
      )
      .sort();
    if (aliases.length > 0) result.push({ name, aliases });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
