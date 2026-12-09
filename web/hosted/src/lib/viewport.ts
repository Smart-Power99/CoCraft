import { useEffect, useState } from "react";

const DESKTOP_QUERY = "(min-width: 1024px)";

export function useIsDesktop(query = DESKTOP_QUERY): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia(query).matches : false,
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const update = () => setIsDesktop(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [query]);

  return isDesktop;
}

/**
 * Keeps --app-height, --app-offset-top, and data-keyboard="open" synchronized
 * with visualViewport so iOS Safari and WeChat soft keyboards never push the
 * room header off-screen or leave a 34px gap below the composer.
 */
export function installViewportSync(): () => void {
  const root = document.documentElement;

  const update = () => {
    const vv = window.visualViewport;
    if (!vv) {
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--app-offset-top");
      delete root.dataset.keyboard;
      return;
    }

    root.style.setProperty("--app-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--app-offset-top", `${Math.round(vv.offsetTop)}px`);

    if (window.innerHeight - vv.height > 120) {
      root.dataset.keyboard = "open";
    } else {
      delete root.dataset.keyboard;
    }
  };

  update();

  const vv = window.visualViewport;
  vv?.addEventListener("resize", update);
  vv?.addEventListener("scroll", update);
  window.addEventListener("resize", update);

  return () => {
    vv?.removeEventListener("resize", update);
    vv?.removeEventListener("scroll", update);
    window.removeEventListener("resize", update);
  };
}
