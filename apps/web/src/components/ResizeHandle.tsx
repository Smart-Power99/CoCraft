import { useRef, type PointerEvent } from "react";
// Adapted from LeiBox elastic-panel-resize. Keep the actual iframe mounted while dragging.
export function ResizeHandle({
  size,
  setSize,
  min = 32,
  max = 68,
  reset = 50,
  side,
}: {
  min?: number;
  max?: number;
  reset?: number;
  side?: "left" | "right";
  size: number;
  setSize: (size: number) => void;
}) {
  const start = useRef<number | null>(null);
  function move(e: PointerEvent<HTMLDivElement>) {
    if (start.current === null) return;
    const panel = e.currentTarget.parentElement!;
    const bounds = panel.parentElement!.getBoundingClientRect();
    const unit = side ? 1 : bounds.width / 100;
    const raw = side === "left" ? e.clientX - bounds.left : (bounds.right - e.clientX) / unit;
    const bounded = Math.max(min, Math.min(max, raw));
    const excess = (raw - bounded) * unit;
    const rubber = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 0
      : Math.sign(excess) * 15 * (1 - Math.exp(-Math.abs(excess) / 35));
    setSize(bounded + rubber / unit);
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (start.current === null) return;
    const cancel = e.type === "pointercancel";
    setSize(cancel ? start.current : Math.max(min, Math.min(max, size)));
    start.current = null;
    e.currentTarget.parentElement!.removeAttribute("data-dragging");
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={
        side === "right" ? "调整群聊宽度" : side === "left" ? "调整对话宽度" : "调整预览宽度"
      }
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(Math.max(min, Math.min(max, size)))}
      className="studio-handle"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start.current = size;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.parentElement!.setAttribute("data-dragging", "");
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => setSize(reset)}
      onKeyDown={(e) => {
        if (["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          setSize(
            e.key === "Home"
              ? min
              : e.key === "End"
                ? max
                : Math.max(
                    min,
                    Math.min(
                      max,
                      size +
                        (e.key === "ArrowLeft" ? 1 : -1) *
                          (side === "left" ? -20 : side === "right" ? 20 : 2),
                    ),
                  ),
          );
        }
      }}
    />
  );
}
