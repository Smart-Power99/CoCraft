import { useEffect, useRef, type RefObject } from "react";
import type { Me } from "../api/types";
import { navigate } from "../lib/router";
import { Avatar } from "./Avatar";
import { BrandMark } from "./BrandMark";
import { RoomList } from "./RoomList";

type MobileRoomDrawerProps = {
  open: boolean;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLButtonElement | null>;
  activeRoomId: string | null;
  activeChatId: string | null;
  me: Me;
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function MobileRoomDrawer({
  open,
  onClose,
  returnFocusRef,
  activeRoomId,
  activeChatId,
  me,
}: MobileRoomDrawerProps) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      const frame = window.requestAnimationFrame(() => {
        closeBtnRef.current?.focus();
      });

      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        if (event.key !== "Tab") return;
        const container = drawerRef.current;
        if (!container) return;
        const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
          (el) => el.offsetParent !== null,
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (event.shiftKey) {
          if (document.activeElement === first || !container.contains(document.activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !container.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        }
      };

      window.addEventListener("keydown", onKeyDown, true);
      return () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener("keydown", onKeyDown, true);
      };
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const trigger = returnFocusRef?.current;
      if (trigger && trigger.isConnected) {
        window.requestAnimationFrame(() => {
          trigger.focus();
        });
      }
    }
  }, [open, onClose, returnFocusRef]);

  if (!open) return null;

  return (
    <div
      className="room-drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        id="mobile-room-drawer"
        className="room-drawer ll-paper ll-paper--pad"
        role="dialog"
        aria-modal="true"
        aria-label="房间列表"
      >
        <div className="room-drawer__head">
          <a
            href="/"
            className="rail__brand-link"
            onClick={(e) => {
              e.preventDefault();
              onClose();
              navigate("/");
            }}
          >
            <BrandMark />
          </a>
          <button
            ref={closeBtnRef}
            type="button"
            className="icon-btn"
            aria-label="关闭房间列表"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="room-drawer__body">
          <RoomList
            activeRoomId={activeRoomId}
            activeChatId={activeChatId}
            onNavigate={onClose}
          />
        </div>

        <div className="rail__foot room-drawer__foot">
          <div className="rail__me">
            <Avatar userId={me.id} name={me.name} />
            <span className="rail__me-name">{me.name}</span>
          </div>
          <button
            type="button"
            className="btn btn--ghost btn--compact"
            onClick={() => {
              onClose();
              navigate("/settings");
            }}
          >
            设置
          </button>
        </div>
      </aside>
    </div>
  );
}
