import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
} from "react";
import type { Message } from "../api/types";
import { formatConfirmTime } from "../lib/time";
import { Stamp } from "../looseleaf/Stamp";
import type { ConfirmationMeta } from "../looseleaf/useConfirmations";

export type MessageActionKind = "start" | "confirm" | "unconfirm" | "work";

type MessageActionBubbleProps = {
  message: Message;
  isSelf: boolean;
  canAct: boolean;
  confirmed: boolean;
  confirmMeta?: ConfirmationMeta;
  stampFresh?: boolean;
  peeling?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction?: (message: Message, action: MessageActionKind) => void;
  children: ReactNode;
};

function formatAttribution(meta?: ConfirmationMeta): string {
  const by = meta?.confirmedBy?.trim();
  const time = formatConfirmTime(meta?.confirmedAt);
  if (by && time) return `${by} 确认 · ${time}`;
  if (by) return `${by} 已确认`;
  if (time) return `已确认 · ${time}`;
  return "已确认为结论";
}

function isInteractiveTarget(target: EventTarget | null, stopAt: HTMLElement | null): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== stopAt) {
    const tag = node.tagName;
    if (tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function MessageActionBubble({
  message,
  isSelf,
  canAct,
  confirmed,
  confirmMeta,
  stampFresh = false,
  peeling = false,
  open,
  onOpenChange,
  onAction,
  children,
}: MessageActionBubbleProps) {
  const menuId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const stampBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const recentTouchRef = useRef(0);

  const [hovered, setHovered] = useState(false);
  const [placement, setPlacement] = useState<"top" | "bottom">("top");

  const hasMenu = canAct || confirmed;
  const visible = hasMenu && (open || hovered);

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartRef.current = null;
  }, []);

  useEffect(() => () => {
    clearHoverTimer();
    clearLongPress();
  }, [clearHoverTimer, clearLongPress]);

  // If neither actionable nor confirmed, ensure menu stays closed.
  useEffect(() => {
    if (!hasMenu) {
      setHovered(false);
      if (open) onOpenChange(false);
    }
  }, [hasMenu, onOpenChange, open]);

  // Compute above/below placement relative to timeline scroll viewport.
  useLayoutEffect(() => {
    if (!visible) return;
    const host = hostRef.current;
    if (!host) return;
    const container = host.closest(".timeline");
    const hostRect = host.getBoundingClientRect();
    const topBound = container ? container.getBoundingClientRect().top : 0;
    const spaceAbove = hostRect.top - topBound;
    const needed = confirmed ? 88 : 56;
    setPlacement(spaceAbove < needed ? "bottom" : "top");
  }, [visible, confirmed]);

  // Dismiss on outside pointerdown or Escape when pinned open.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (hostRef.current && event.target instanceof Node && !hostRef.current.contains(event.target)) {
        onOpenChange(false);
        setHovered(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onOpenChange(false);
      setHovered(false);
      const target = returnFocusRef.current ?? triggerRef.current;
      target?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onOpenChange, open]);

  const focusFirstMenuItem = useCallback(() => {
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
      first?.focus();
    });
  }, []);

  const handleMouseEnter = () => {
    if (!canAct) return;
    if (Date.now() - recentTouchRef.current < 700) return;
    clearHoverTimer();
    setHovered(true);
  };

  const handleMouseLeave = () => {
    clearHoverTimer();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setHovered(false);
    }, 95);
  };

  const handleTriggerClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!hasMenu) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (isInteractiveTarget(event.target, triggerRef.current)) return;
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) return;
    returnFocusRef.current = triggerRef.current;
    const next = !open;
    onOpenChange(next);
    if (!next) setHovered(false);
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!hasMenu) return;
    if (event.target !== triggerRef.current) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      returnFocusRef.current = triggerRef.current;
      if (open) {
        onOpenChange(false);
        setHovered(false);
      } else {
        onOpenChange(true);
        focusFirstMenuItem();
      }
    } else if (event.key === "Escape" && (open || hovered)) {
      event.preventDefault();
      onOpenChange(false);
      setHovered(false);
    }
  };

  const handleTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    recentTouchRef.current = Date.now();
    if (!hasMenu || event.touches.length !== 1) return;
    if (isInteractiveTarget(event.target, triggerRef.current)) return;
    const touch = event.touches[0]!;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    clearLongPress();
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressNextClickRef.current = true;
      returnFocusRef.current = triggerRef.current;
      onOpenChange(true);
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 360);
    }, 420);
  };

  const handleTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    const touch = event.touches[0];
    if (!start || !touch) return;
    if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 10) {
      clearLongPress();
    }
  };

  const handleTouchEnd = () => {
    recentTouchRef.current = Date.now();
    clearLongPress();
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = items[(currentIndex + 1 + items.length) % items.length];
      next?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prev = items[(currentIndex - 1 + items.length) % items.length];
      prev?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      setHovered(false);
      (returnFocusRef.current ?? triggerRef.current)?.focus();
    }
  };

  const handleHostBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && hostRef.current?.contains(next)) return;
    if (open) onOpenChange(false);
    setHovered(false);
  };

  const runAction = (action: MessageActionKind) => {
    onOpenChange(false);
    setHovered(false);
    onAction?.(message, action);
  };

  const handleStampClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    returnFocusRef.current = stampBtnRef.current;
    const next = !open;
    onOpenChange(next);
    if (next) {
      if (canAct) focusFirstMenuItem();
    } else {
      setHovered(false);
    }
  };

  const attribution = formatAttribution(confirmMeta);
  const showStamp = confirmed || peeling;

  return (
    <div
      ref={hostRef}
      className={`msg-action-host${isSelf ? " is-self" : " is-other"}${visible ? " is-menu-visible" : ""}`}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onBlur={handleHostBlur}
    >
      <div
        ref={triggerRef}
        className={`msg-bubble-trigger${hasMenu ? " is-interactive" : ""}`}
        tabIndex={hasMenu ? 0 : undefined}
        role={hasMenu ? "group" : undefined}
        aria-label={hasMenu ? (confirmed ? `已确认消息，${attribution}，按回车打开操作菜单` : "消息，按回车打开操作菜单") : undefined}
        aria-haspopup={hasMenu ? "menu" : undefined}
        aria-expanded={hasMenu ? visible : undefined}
        aria-controls={visible ? menuId : undefined}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {children}
      </div>

      {showStamp ? (
        <div className={`msg-stamp-row${isSelf ? " is-self" : ""}`}>
          {peeling && !confirmed ? (
            <span className="bubble-stamp-btn is-peeling" aria-hidden="true">
              <Stamp tone="red" seed={message.id} className="bubble__stamp-chip">已确认</Stamp>
            </span>
          ) : (
            <button
              ref={stampBtnRef}
              type="button"
              className="bubble-stamp-btn"
              aria-label={`已确认（${attribution}），点击查看详情或取消`}
              aria-expanded={open}
              aria-controls={visible ? menuId : undefined}
              onClick={handleStampClick}
            >
              <Stamp tone="red" fresh={stampFresh} seed={message.id} className="bubble__stamp-chip">
                已确认
              </Stamp>
            </button>
          )}
        </div>
      ) : null}

      {visible ? (
        <div
          ref={menuRef}
          id={menuId}
          role={canAct ? "menu" : "region"}
          aria-label={confirmed ? "确认详情与消息操作" : "消息操作"}
          className={`msg-action-bubble msg-action-bubble--${placement}${isSelf ? " is-self" : " is-other"}${confirmed ? " is-confirmed" : ""}`}
          onKeyDown={handleMenuKeyDown}
        >
          {confirmed ? (
            <div className="msg-action-bubble__meta">
              <span className="msg-action-bubble__dot" aria-hidden="true" />
              <span>{attribution}</span>
            </div>
          ) : null}

          {canAct ? (
            <div className="msg-action-bubble__row">
              {confirmed ? (
                <button
                  type="button"
                  role="menuitem"
                  className="msg-action-bubble__btn msg-action-bubble__btn--danger"
                  onClick={() => runAction("unconfirm")}
                >
                  <svg className="msg-action-bubble__svg" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  </svg>
                  <span>取消确认</span>
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  className="msg-action-bubble__btn msg-action-bubble__btn--confirm"
                  onClick={() => runAction("confirm")}
                >
                  <svg className="msg-action-bubble__svg" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3 8.5 6.4 11.8 13.2 4.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>确认为结论</span>
                </button>
              )}
              <span className="msg-action-bubble__sep" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                className="msg-action-bubble__btn"
                onClick={() => runAction("start")}
              >
                <svg className="msg-action-bubble__svg" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M11.6 2.5 13.5 4.4 5.7 12.2 3 13l.8-2.7 7.8-7.8Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                </svg>
                <span>发起操作</span>
              </button>
            </div>
          ) : null}

          <svg className="msg-action-bubble__tail" width="16" height="9" viewBox="0 0 16 9" fill="none" aria-hidden="true">
            <path d="M1.5 0.5 C4.5 2.5, 6.2 5.5, 8 8.2 C9.8 5.2, 11.8 2.6, 14.5 0.5" fill="var(--ll-slip)" stroke="var(--ll-ink)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      ) : null}
    </div>
  );
}
