import type { ContributorActivity } from "../analysis/dashboard-contracts";

export function activityLabels(
  contributors: ContributorActivity["contributors"],
): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const { id, name } of contributors) {
    const safeName =
      name
        .replace(
          /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?/gi,
          "[redacted]",
        )
        .trim() || "Unknown";
    const ids = groups.get(safeName) ?? [];
    ids.push(id);
    groups.set(safeName, ids);
  }
  const used = new Set(groups.keys());
  const labels = new Map<string, string>();
  for (const [name, ids] of groups) {
    if (ids.length === 1) {
      labels.set(ids[0]!, name);
      continue;
    }
    ids.sort();
    let suffix = 1;
    for (const id of ids) {
      let label = `${name} (${suffix++})`;
      while (used.has(label)) label = `${name} (${suffix++})`;
      used.add(label);
      labels.set(id, label);
    }
  }
  return labels;
}
