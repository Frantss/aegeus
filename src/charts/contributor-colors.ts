import { mixColors, type Theme } from "./themes";

export type ContributorAliases = {
  readonly name: string;
  readonly aliases: readonly string[];
};

export type ContributorColorScale = (name: string) => string;

function normalize(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function neutral(name: string): boolean {
  return (
    name === "" ||
    name === "other" ||
    name === "unknown" ||
    name.startsWith("unknown (")
  );
}

function fallbackColor(index: number, theme: Theme): string {
  const hue = ((index * 137.50776405003785) % 360) / 60;
  const saturation = 0.7 + (index % 3) * 0.06;
  const lightness =
    theme.name === "light"
      ? 0.29 + (index % 5) * 0.006
      : 0.7 + (index % 5) * 0.012;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = chroma * (1 - Math.abs((hue % 2) - 1));
  const offset = lightness - chroma / 2;
  const channels =
    hue < 1
      ? [chroma, x, 0]
      : hue < 2
        ? [x, chroma, 0]
        : hue < 3
          ? [0, chroma, x]
          : hue < 4
            ? [0, x, chroma]
            : hue < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return `#${channels
    .map((channel) =>
      Math.round((channel + offset) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function createContributorColorScale(
  names: readonly string[],
  theme: Theme,
  aliases: readonly ContributorAliases[] = [],
): ContributorColorScale {
  const validAliases = Array.isArray(aliases)
    ? aliases.filter(
        (entry) =>
          entry !== null &&
          typeof entry === "object" &&
          typeof entry.name === "string" &&
          Array.isArray(entry.aliases) &&
          entry.aliases.every((alias: unknown) => typeof alias === "string"),
      )
    : [];
  const aliasToName = new Map<string, string>();
  for (const entry of validAliases) {
    const canonical = normalize(entry.name);
    for (const name of [entry.name, ...entry.aliases]) {
      const key = normalize(name);
      if (!neutral(key)) aliasToName.set(key, canonical);
    }
  }
  const canonicalName = (name: string) => {
    const key = normalize(name);
    return aliasToName.get(key) ?? key;
  };
  const ordered = [
    ...new Set(
      [...names, ...validAliases.map((entry) => entry.name)]
        .map(canonicalName)
        .filter((name) => !neutral(name)),
    ),
  ].sort();
  const indices = new Map(ordered.map((name, index) => [name, index]));
  const base = theme.chart.categorical;
  const palette = [0, 0.15, 0.3, 0.45].flatMap((amount) =>
    base.map((color) =>
      mixColors(color, theme.name === "light" ? "#000000" : "#ffffff", amount),
    ),
  );
  const used = new Set([...palette, theme.chart.other]);
  let candidate = 0;
  while (palette.length < ordered.length && candidate < 65536) {
    const color = fallbackColor(candidate++, theme);
    if (!used.has(color)) {
      used.add(color);
      palette.push(color);
    }
  }
  return (name) => {
    const canonical = canonicalName(name);
    if (neutral(canonical)) return theme.chart.other;
    const index = indices.get(canonical);
    if (index === undefined) return theme.chart.other;
    return palette[index % palette.length] ?? theme.chart.other;
  };
}
