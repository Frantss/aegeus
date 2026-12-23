import type { Series } from "../analysis/datasets";
import { languageForExtension } from "../analysis/language-families";

export function extensionChoices(
  series: Series,
): { name: string; indexes: number[] }[] {
  const choices = new Map<string, number[]>();
  series.labels.forEach((label, index) => {
    const family = languageForExtension(label);
    const indexes = choices.get(family) ?? [];
    indexes.push(index);
    choices.set(family, indexes);
  });
  return [...choices].map(([name, indexes]) => ({ name, indexes }));
}

export function pairValues(
  series: Series,
  first: readonly number[],
  second: readonly number[],
  index: number,
) {
  const sum = (indexes: readonly number[]) =>
    indexes.reduce(
      (total, position) => total + (series.y[position]?.[index] ?? 0),
      0,
    );
  const a = sum(first),
    b = sum(second),
    total = a + b;
  return {
    first: a,
    second: b,
    firstShare: total > 0 ? (a / total) * 100 : null,
    secondShare: total > 0 ? (b / total) * 100 : null,
  };
}

export function shareChange(
  value: number,
  before: number,
  total: number,
  totalBefore: number,
): number | null {
  return total > 0 && totalBefore > 0
    ? (value / total) * 100 - (before / totalBefore) * 100
    : null;
}
