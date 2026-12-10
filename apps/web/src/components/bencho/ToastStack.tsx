// Adapted from Bencho Toast Stack by Lorenzo Cabra, MIT. See LICENSE.
import { CircleCheck, CircleX, Info, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./ToastStack.css";

export type ToastKind = "success" | "error" | "info";
export interface ToastItem {
  id: number;
  kind: ToastKind;
  text: string;
}
const ICON = { success: CircleCheck, error: CircleX, info: Info };
const PEEK = 9;
const GAP = 8;

export function ToastStack({
  items,
  dismiss,
  inDialog,
}: {
  items: ToastItem[];
  dismiss: (id: number) => void;
  inDialog?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const priorFocus = useRef<HTMLElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [heights, setHeights] = useState<number[]>([]);
  const open = hovered || focused;
  const count = items.length;

  useLayoutEffect(() => {
    const nodes = [...(root.current?.querySelectorAll<HTMLElement>(".tst-toast") ?? [])];
    if (nodes.length === 0) return;
    const measure = () => setHeights(nodes.map((node) => node.offsetHeight));
    measure();
    const observer = new ResizeObserver(measure);
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [items]);

  useEffect(() => {
    if (open) return;
    const timers = items.map(({ id, kind }) =>
      window.setTimeout(() => dismiss(id), kind === "error" ? 8000 : 4200),
    );
    return () => timers.forEach(window.clearTimeout);
  }, [dismiss, items, open]);

  const remove = (id: number, button: HTMLButtonElement) => {
    if (document.activeElement === button) {
      const next = [...(root.current?.querySelectorAll("button") ?? [])].find(
        (item) => item !== button,
      );
      (next ?? priorFocus.current)?.focus();
    }
    dismiss(id);
  };

  const sizes = items.map((_, i) => heights[i] || 48);
  const listHeight = sizes.reduce((sum, height) => sum + height, (count - 1) * GAP);
  const stackHeight = (sizes[0] ?? 0) + (count - 1) * PEEK;
  let y = listHeight;

  return (
    <div
      ref={root}
      className="tst"
      data-dialog={inDialog || undefined}
      data-open={open && count > 1 ? "" : undefined}
      role="region"
      aria-label="通知"
      style={{ height: count === 0 ? 0 : open ? listHeight : stackHeight }}
      onPointerEnter={(event) => event.pointerType !== "touch" && setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          priorFocus.current =
            event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
        }
        setFocused(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <span role="status" className="sr-only">
        {items[0]?.kind !== "error" && items[0]?.text}
      </span>
      <span role="alert" className="sr-only">
        {items[0]?.kind === "error" && items[0].text}
      </span>
      {items.map((item, depth) => {
        const Icon = ICON[item.kind];
        const front = depth === 0;
        y -= sizes[depth]!;
        const top = open ? y : (count - 1 - depth) * PEEK;
        y -= GAP;
        return (
          <div
            key={item.id}
            className="tst-toast"
            data-front={front || undefined}
            data-kind={item.kind}
            aria-hidden={!open && !front ? true : undefined}
            style={{
              zIndex: count - depth,
              transform: "translateY(" + top + "px) scale(" + (open ? 1 : 1 - depth * 0.05) + ")",
            }}
          >
            <Icon size={18} className="tst-icon" aria-hidden="true" />
            <span className="tst-text">{item.text}</span>
            <button
              type="button"
              className="tst-x"
              aria-label="关闭通知"
              tabIndex={open || front ? 0 : -1}
              onClick={(event) => remove(item.id, event.currentTarget)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
