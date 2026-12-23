import type { DashboardOwnership } from "../insights/dashboard-types";

const matches = (name: string, query: string) =>
  name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

export function ownershipMatching(
  rows: readonly DashboardOwnership[],
  minimum: number,
  query: string,
): DashboardOwnership[] {
  return rows
    .filter(
      (row) => row.totalLines >= minimum && matches(row.module.name, query),
    )
    .sort(
      (a, b) =>
        (b.contributors[0]?.lines ?? 0) - (a.contributors[0]?.lines ?? 0),
    );
}
