import { useSyncExternalStore } from "react";
import { getThemePreference, setThemePreference, subscribeToTheme, type ThemePreference } from "./theme";

export function ThemeSelect() {
  const preference = useSyncExternalStore(subscribeToTheme, getThemePreference);
  return <label className="theme-field">
    <span>颜色主题</span>
    <select className="ui-field" value={preference} onChange={event => setThemePreference(event.target.value as ThemePreference)}>
      <option value="system">跟随系统</option>
      <option value="light">浅色</option>
      <option value="dark">深色</option>
    </select>
  </label>;
}
