import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "cocraft.railCollapsed";
const WIDE_DESKTOP_QUERY = "(min-width: 1281px)";

type StoredRailState = {
  collapsed: boolean;
  userOverride: boolean;
};

function readStoredPreference(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // localStorage may be unavailable in restricted contexts
  }
  return null;
}

function writeStoredPreference(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, collapsed ? "true" : "false");
  } catch {
    // ignore storage write errors
  }
}

function isWideDesktop(): boolean {
  if (typeof window === "undefined") return true;
  return window.matchMedia(WIDE_DESKTOP_QUERY).matches;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true'], [contenteditable=''], [role='textbox']"));
}

function hasOpenDialog(): boolean {
  return Boolean(document.querySelector("dialog[open], [role='dialog'][aria-modal='true']"));
}

export function useRailCollapsed(shortcutEnabled: boolean) {
  const [state, setState] = useState<StoredRailState>(() => {
    const stored = readStoredPreference();
    if (stored !== null) {
      return { collapsed: stored, userOverride: true };
    }
    // 1024–1280 默认收起，更宽默认展开
    return { collapsed: !isWideDesktop(), userOverride: false };
  });

  // 未手动选过时，跟随屏幕宽度在 1280 断点两侧自动切换
  useEffect(() => {
    if (state.userOverride || typeof window === "undefined") return;
    const mql = window.matchMedia(WIDE_DESKTOP_QUERY);
    const update = () => {
      setState((prev) => (prev.userOverride ? prev : { collapsed: !mql.matches, userOverride: false }));
    };
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [state.userOverride]);

  const setCollapsed = useCallback((next: boolean) => {
    writeStoredPreference(next);
    setState({ collapsed: next, userOverride: true });
  }, []);

  const toggle = useCallback(() => {
    setState((prev) => {
      const next = !prev.collapsed;
      writeStoredPreference(next);
      return { collapsed: next, userOverride: true };
    });
  }, []);

  const expand = useCallback(() => {
    setCollapsed(false);
  }, [setCollapsed]);

  const collapse = useCallback(() => {
    setCollapsed(true);
  }, [setCollapsed]);

  // 快捷键 `[` 切换左栏展开/收起（输入框聚焦或弹窗打开时不触发）
  useEffect(() => {
    if (!shortcutEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "[") return;
      if (isEditableElement(event.target) || isEditableElement(document.activeElement)) return;
      if (hasOpenDialog()) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutEnabled, toggle]);

  return {
    collapsed: state.collapsed,
    toggle,
    setCollapsed,
    expand,
    collapse,
  };
}
