import { createMemo, createSignal, onSettled } from "solid-js";
import {
  THEME_STORAGE_KEY,
  isThemePreference,
  resolveTheme,
  type ThemeName,
  type ThemePreference,
} from "../charts";

/**
 * The viewer's theme preference, kept in localStorage and on the root element,
 * and the theme it shows, which follows the system color scheme for "system".
 */
export function useTheme(initial: ThemePreference): {
  preference: () => ThemePreference;
  theme: () => ThemeName;
  setPreference: (next: ThemePreference) => void;
} {
  const [preference, setPreferenceValue] = createSignal<ThemePreference>(
    readSavedPreference() ?? initial,
  );
  const media =
    typeof matchMedia === "function"
      ? matchMedia("(prefers-color-scheme: dark)")
      : null;
  const [prefersDark, setPrefersDark] = createSignal(media?.matches ?? false);
  onSettled(() => {
    if (media === null) return;
    const onChange = (event: MediaQueryListEvent) =>
      setPrefersDark(event.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  });
  const theme = createMemo(() => resolveTheme(preference(), prefersDark()));

  function setPreference(next: ThemePreference) {
    setPreferenceValue(next);
    const root = document.documentElement;
    if (next === "system") delete root.dataset["theme"];
    else root.dataset["theme"] = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable, as in private windows; the choice lasts for this visit.
    }
  }

  return { preference, theme, setPreference };
}

function readSavedPreference(): ThemePreference | null {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(saved) ? saved : null;
  } catch {
    return null;
  }
}
