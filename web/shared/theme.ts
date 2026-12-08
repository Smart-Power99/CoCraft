export type ThemePreference = "system" | "light" | "dark";

const storageKey = "cocraft:theme";
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

function parsePreference(value: string | null): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

function savedPreference(): ThemePreference {
  try {
    return parsePreference(window.localStorage.getItem(storageKey));
  } catch {
    return "system";
  }
}

let preference = savedPreference();

function applyTheme() {
  const scheme = preference === "system" ? (systemTheme.matches ? "dark" : "light") : preference;
  document.documentElement.dataset.scheme = scheme;
}

export function getThemePreference() {
  return preference;
}

export function subscribeToTheme(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function updatePreference(next: ThemePreference) {
  preference = next;
  applyTheme();
  listeners.forEach(listener => listener());
}

export function setThemePreference(next: ThemePreference) {
  try {
    if (next === "system") window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, next);
  } catch {
    // Storage can be disabled. Keep the setting for the current page.
  }
  updatePreference(next);
}

applyTheme();
systemTheme.addEventListener("change", applyTheme);
window.addEventListener("storage", event => {
  if (event.key === storageKey || event.key === null) updatePreference(savedPreference());
});
