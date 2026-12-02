import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";

export type RailTooltipState = {
  id: string;
  label: string;
  meta?: string;
  top: number;
  left: number;
};

export function useRailTooltip(active: boolean) {
  const id = useId();
  const [tooltip, setTooltip] = useState<RailTooltipState | null>(null);

  const hide = useCallback(() => {
    setTooltip(null);
  }, []);

  const show = useCallback(
    (target: HTMLElement, label: string, meta?: string) => {
      if (!active) return;
      const rect = target.getBoundingClientRect();
      setTooltip({
        id,
        label,
        meta,
        top: Math.round(rect.top + rect.height / 2),
        left: Math.round(rect.right + 12),
      });
    },
    [active, id],
  );

  useEffect(() => {
    if (!active) {
      setTooltip(null);
      return;
    }
    const clear = () => setTooltip(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTooltip(null);
    };
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [active]);

  const bind = useCallback(
    (label: string, meta?: string) => {
      if (!active) return {};
      const isShown = tooltip?.label === label && tooltip?.meta === meta;
      return {
        onMouseEnter: (e: React.MouseEvent<HTMLElement>) => show(e.currentTarget, label, meta),
        onMouseLeave: hide,
        onFocus: (e: React.FocusEvent<HTMLElement>) => show(e.currentTarget, label, meta),
        onBlur: hide,
        "aria-describedby": isShown ? id : undefined,
      };
    },
    [active, hide, id, show, tooltip?.label, tooltip?.meta],
  );

  return { tooltip, show, hide, bind };
}

export function RailTooltip({ tooltip }: { tooltip: RailTooltipState | null }) {
  if (!tooltip || typeof document === "undefined") return null;
  return createPortal(
    <div
      id={tooltip.id}
      role="tooltip"
      className="rail-tooltip"
      style={{ top: `${tooltip.top}px`, left: `${tooltip.left}px` }}
    >
      <span className="rail-tooltip__label">{tooltip.label}</span>
      {tooltip.meta ? <span className="rail-tooltip__meta">{tooltip.meta}</span> : null}
    </div>,
    document.body,
  );
}
