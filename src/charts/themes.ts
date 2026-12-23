export const THEME_NAMES = ["light", "dark"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];
export const DEFAULT_THEME: ThemeName = "light";

/** A viewer's choice: a theme, or "system" to follow the operating system. */
export const THEME_PREFERENCES = ["system", ...THEME_NAMES] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";
/** The localStorage key that keeps a viewer's preference between visits. */
export const THEME_STORAGE_KEY = "aegeus-theme";

/** Colors for the report page. Each key becomes the CSS variable `--<kebab-case key>`. */
export interface PageColors {
  paper: string;
  paperRaised: string;
  surface: string;
  ink: string;
  inkSoft: string;
  muted: string;
  rule: string;
  ruleStrong: string;
  /** Quiet fill for share bars, segmented controls and hovered rows. */
  chip: string;
  control: string;
  accent: string;
  accentInk: string;
  accentWash: string;
  onAccent: string;
  danger: string;
  dangerWash: string;
  warning: string;
  markerFill: string;
  markerEdge: string;
}

export interface ChartColors {
  surface: string;
  ink: string;
  bodyInk: string;
  mutedInk: string;
  grid: string;
  accent: string;
  /** Distinct colors for unordered series, such as authors. */
  categorical: readonly string[];
  other: string;
  /** Oldest and newest cohort colors. Cohorts in between are interpolated. */
  cohortRamp: readonly [string, string];
  areaOpacity: number;
}

export interface Theme {
  name: ThemeName;
  colorScheme: "light" | "dark";
  page: PageColors;
  chart: ChartColors;
}

const LIGHT: Theme = {
  name: "light",
  colorScheme: "light",
  page: {
    paper: "#f4f4f5",
    paperRaised: "#fafafa",
    surface: "#ffffff",
    ink: "#09090b",
    inkSoft: "#3f3f46",
    muted: "#63636b",
    rule: "#e4e4e7",
    ruleStrong: "#d4d4d8",
    chip: "#f1f1f3",
    control: "#a1a1aa",
    accent: "#2563eb",
    accentInk: "#1d4ed8",
    accentWash: "#eff6ff",
    onAccent: "#ffffff",
    danger: "#b91c1c",
    dangerWash: "#fef2f2",
    warning: "#a16207",
    markerFill: "rgba(255, 255, 255, 0.92)",
    markerEdge: "rgba(9, 9, 11, 0.72)",
  },
  chart: {
    surface: "#ffffff",
    ink: "#09090b",
    bodyInk: "#3f3f46",
    mutedInk: "#71717a",
    grid: "#ececee",
    accent: "#2563eb",
    categorical: [
      "#2563eb",
      "#0d9488",
      "#ea580c",
      "#c026d3",
      "#a16207",
      "#4f46e5",
      "#e11d48",
      "#0891b2",
    ],
    other: "#a1a1aa",
    cohortRamp: ["#dbeafe", "#1e3a8a"],
    areaOpacity: 0.32,
  },
};

const DARK: Theme = {
  name: "dark",
  colorScheme: "dark",
  page: {
    paper: "#09090b",
    paperRaised: "#131316",
    surface: "#131316",
    ink: "#fafafa",
    inkSoft: "#d4d4d8",
    muted: "#a1a1aa",
    rule: "#27272a",
    ruleStrong: "#3f3f46",
    chip: "#1f1f23",
    control: "#71717a",
    accent: "#60a5fa",
    accentInk: "#93c5fd",
    accentWash: "#172554",
    onAccent: "#09090b",
    danger: "#f87171",
    dangerWash: "#450a0a",
    warning: "#fbbf24",
    markerFill: "rgba(9, 9, 11, 0.92)",
    markerEdge: "rgba(250, 250, 250, 0.8)",
  },
  chart: {
    surface: "#131316",
    ink: "#fafafa",
    bodyInk: "#d4d4d8",
    mutedInk: "#a1a1aa",
    grid: "#232327",
    accent: "#60a5fa",
    categorical: [
      "#60a5fa",
      "#2dd4bf",
      "#fb923c",
      "#f472b6",
      "#facc15",
      "#a78bfa",
      "#4ade80",
      "#38bdf8",
    ],
    other: "#71717a",
    cohortRamp: ["#1e3a5f", "#93c5fd"],
    areaOpacity: 0.3,
  },
};

const THEMES: Record<ThemeName, Theme> = {
  light: LIGHT,
  dark: DARK,
};

export function isThemeName(value: unknown): value is ThemeName {
  return (
    typeof value === "string" &&
    (THEME_NAMES as readonly string[]).includes(value)
  );
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return (
    typeof value === "string" &&
    (THEME_PREFERENCES as readonly string[]).includes(value)
  );
}

/** The theme a preference shows; "system" follows `prefersDark`. */
export function resolveTheme(
  preference: ThemePreference,
  prefersDark = false,
): ThemeName {
  if (preference !== "system") return preference;
  return prefersDark ? "dark" : "light";
}

export function getTheme(name: ThemeName = DEFAULT_THEME): Theme {
  return THEMES[name];
}

function declarations(theme: Theme): string {
  const variables = Object.entries(theme.page)
    .map(
      ([key, value]) =>
        `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}: ${value};`,
    )
    .join(" ");
  return `color-scheme: ${theme.colorScheme}; ${variables}`;
}

/**
 * The page colors for every theme as CSS, so the report stylesheet itself stays
 * theme-free. The root follows the system color scheme unless `data-theme` names
 * a theme.
 */
export function themeCss(): string {
  return [
    `:root { ${declarations(LIGHT)} }`,
    `@media (prefers-color-scheme: dark) { :root { ${declarations(DARK)} } }`,
    ...THEME_NAMES.map(
      (name) => `:root[data-theme="${name}"] { ${declarations(THEMES[name])} }`,
    ),
  ].join("\n");
}

/** Mixes two `#rrggbb` colors; `amount` 0 gives `from`, 1 gives `to`. */
export function mixColors(from: string, to: string, amount: number): string {
  const a = Number.parseInt(from.slice(1), 16);
  const b = Number.parseInt(to.slice(1), 16);
  const channel = (shift: number) => {
    const start = (a >> shift) & 0xff;
    const end = (b >> shift) & 0xff;
    return Math.round(start + (end - start) * amount);
  };
  const value = (channel(16) << 16) | (channel(8) << 8) | channel(0);
  return `#${value.toString(16).padStart(6, "0")}`;
}
