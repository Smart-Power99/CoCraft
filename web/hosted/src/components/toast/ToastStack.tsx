import { type CSSProperties, useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CircleCheck, CircleX, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { toast, useToasts, type ToastKind } from "./toast";
import "./toast-stack.css";

/* 动效与布局取自 Bencho「Toast stack」（MIT，https://bencho.dev/blocks/toast-stack）：
   最新一条在最前，其后至多两条叠在后面只露出一道边；指向或聚焦时展开成列表。
   内容改为读取全局 toast 队列，并加入自动关闭、悬停暂停和减少动态效果支持。 */

const ICON: Record<ToastKind, LucideIcon> = { success: CircleCheck, info: Info, error: CircleX, warning: TriangleAlert };

const SHOWN = 3;
const H = 64;
const PEEK = 14;
const GAP = 10;
const SPRING = { type: "spring", stiffness: 380, damping: 34, mass: 1 } as const;

export function ToastStack() {
  const items = useToasts();
  const shown = items.slice(0, SHOWN);
  const count = shown.length;
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();

  // 自动关闭：展开（悬停/聚焦）时暂停，收起后按剩余时间继续。
  const timers = useRef(new Map<number, { left: number; startedAt: number; handle: number }>());
  useEffect(() => {
    const live = timers.current;
    const ids = new Set(shown.map(item => item.id));
    for (const [id, timer] of live) if (!ids.has(id)) { window.clearTimeout(timer.handle); live.delete(id); }
    for (const item of shown) {
      if (item.duration <= 0) continue;
      const existing = live.get(item.id);
      if (open) {
        if (existing && existing.handle) {
          window.clearTimeout(existing.handle);
          existing.left = Math.max(400, existing.left - (Date.now() - existing.startedAt));
          existing.handle = 0;
        }
        continue;
      }
      if (existing?.handle) continue;
      const left = existing?.left ?? item.duration;
      const handle = window.setTimeout(() => dismiss(item.id), left);
      live.set(item.id, { left, startedAt: Date.now(), handle });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown.map(item => item.id).join(","), open]);
  useEffect(() => () => { for (const timer of timers.current.values()) window.clearTimeout(timer.handle); }, []);

  useEffect(() => { if (count === 0) setOpen(false); }, [count]);

  // 放进顶层（popover），新通知出现时重新提升，避免被已打开的模态对话框盖住。
  const newest = shown[0]?.id;
  useEffect(() => {
    const element = root.current;
    if (!element || typeof element.showPopover !== "function") return;
    try {
      if (element.matches(":popover-open")) element.hidePopover();
      element.showPopover();
    } catch { /* 不支持 popover 的浏览器保持 fixed 定位。 */ }
  }, [newest]);

  function dismiss(id: number) {
    setLeaving(current => current ?? id);
    window.setTimeout(() => { toast.dismiss(id); setLeaving(null); }, reduced ? 0 : 220);
  }

  const listH = count * H + Math.max(0, count - 1) * GAP;
  const stackH = H + Math.max(0, count - 1) * PEEK;
  const place = (k: number) => {
    if (open) return { y: (count - 1 - k) * (H + GAP), scale: 1 };
    const top = (listH - stackH) / 2;
    const depth = Math.min(k, SHOWN - 1);
    return { y: top + (count - 1 - depth) * PEEK, scale: 1 - depth * 0.05 };
  };

  if (count === 0) return null;
  return (
    <div
      ref={root}
      className="toast-stack"
      popover="manual"
      role="region"
      aria-label="通知"
      data-open={open || undefined}
      style={{ height: listH } as CSSProperties}
      onPointerOver={() => setOpen(true)}
      onPointerOut={event => {
        const to = event.relatedTarget as Node | null;
        if (!to || !root.current?.contains(to)) setOpen(false);
      }}
      onFocus={() => setOpen(true)}
      onBlur={event => { if (!root.current?.contains(event.relatedTarget as Node | null)) setOpen(false); }}
    >
      {shown.map((item, k) => {
        const Icon = ICON[item.kind];
        const out = leaving === item.id;
        const target = place(k);
        const front = k === 0;
        const visible = open || front;
        return (
          <motion.div
            key={item.id}
            className="toast-stack__toast"
            data-kind={item.kind}
            data-front={front || undefined}
            role={item.kind === "error" ? "alert" : "status"}
            style={{ height: H, zIndex: SHOWN - k }}
            initial={reduced ? false : { y: place(0).y + 24, scale: 1, opacity: 0, x: 0 }}
            animate={out ? { y: target.y, scale: target.scale, opacity: 0, x: 60 } : { y: target.y, scale: target.scale, opacity: 1, x: 0 }}
            transition={reduced ? { duration: 0 } : out ? { duration: 0.22, ease: [0.4, 0, 1, 1] } : SPRING}
            aria-hidden={visible ? undefined : true}
          >
            <span className="toast-stack__icon"><Icon size={18} strokeWidth={2} aria-hidden="true" /></span>
            <span className="toast-stack__text">
              <b>{item.title}</b>
              {item.body && <span>{item.body}</span>}
            </span>
            {item.action && <button type="button" className="toast-stack__action" tabIndex={visible ? 0 : -1}
              onClick={() => { item.action?.onClick(); dismiss(item.id); }}>{item.action.label}</button>}
            <button type="button" className="toast-stack__close" aria-label={`关闭：${item.title}`} tabIndex={visible ? 0 : -1}
              onClick={() => dismiss(item.id)}>
              <X size={16} strokeWidth={2} aria-hidden="true" />
            </button>
          </motion.div>
        );
      })}
    </div>
  );
}
