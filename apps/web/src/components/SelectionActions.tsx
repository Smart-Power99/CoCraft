import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Quote, Copy } from "lucide-react";
import { copyText, toast } from "../ui.tsx";

export function SelectionActions({
  scroller,
  quote,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  quote: (text: string) => void;
}) {
  const [pick, setPick] = useState<{ left: number; top: number; text: string }>();
  useEffect(() => {
    const pane = scroller.current;
    if (!pane) return;
    const hide = () => setPick(undefined);
    const read = () => {
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return hide();
      const range = sel.getRangeAt(0);
      const start = range.startContainer;
      const part = (start instanceof Element ? start : start.parentElement)?.closest(
        "[data-chat-text]",
      );
      if (
        !part ||
        !pane.contains(part) ||
        !part.contains(range.endContainer) ||
        Array.from(part.querySelectorAll("button,.code-toolbar,[aria-hidden=true]")).some((el) =>
          range.intersectsNode(el),
        )
      )
        return hide();
      const text = sel.toString().trim();
      if (!text) return hide();
      const area = pane.getBoundingClientRect();
      const rect = range.getBoundingClientRect();
      if (rect.bottom < area.top || rect.top > area.bottom) return hide();
      const below = rect.top - area.top < 50;
      const left = Math.max(area.left + 70, Math.min(area.right - 70, rect.left + rect.width / 2));
      setPick({
        text,
        left,
        top: below ? Math.min(rect.bottom + 8, area.bottom - 42) : rect.top - 46,
      });
    };
    document.addEventListener("selectionchange", read);
    pane.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("selectionchange", read);
      pane.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
    };
  }, [scroller]);
  if (!pick) return null;
  return createPortal(
    <div
      className="selection-actions"
      role="group"
      aria-label="所选文字"
      style={{ left: pick.left, top: pick.top }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        onClick={() => {
          quote(pick.text);
          window.getSelection()?.removeAllRanges();
          setPick(undefined);
        }}
      >
        <Quote size={14} />
        引用
      </button>
      <button
        type="button"
        onClick={async () => {
          if (await copyText(pick.text)) toast("success", "已复制选中内容");
          else toast("error", "无法复制，请使用系统复制功能");
        }}
      >
        <Copy size={14} />
        复制
      </button>
    </div>,
    document.body,
  );
}
