import { useCallback, useState } from "react";
import type { Me } from "../api/types";
import { navigate } from "../lib/router";
import { Avatar } from "./Avatar";
import { BrandMark } from "./BrandMark";
import { RailTooltip, useRailTooltip } from "./RailTooltip";
import { RoomList } from "./RoomList";

type DesktopRailProps = {
  me: Me;
  collapsed: boolean;
  onToggle: () => void;
  onExpand: () => void;
  activeRoomId: string | null;
  activeChatId: string | null;
  isSettings: boolean;
};

export function DesktopRail({
  me,
  collapsed,
  onToggle,
  onExpand,
  activeRoomId,
  activeChatId,
  isSettings,
}: DesktopRailProps) {
  const [pendingCreate, setPendingCreate] = useState(false);
  const { tooltip, hide: hideTooltip, bind: bindTooltip } = useRailTooltip(collapsed);

  const handleRequestExpandCreate = useCallback(() => {
    setPendingCreate(true);
    onExpand();
  }, [onExpand]);

  const handleCreateHandled = useCallback(() => {
    setPendingCreate(false);
  }, []);

  return (
    <aside id="desktop-room-rail" className={`rail${collapsed ? " is-collapsed" : ""}`} aria-label="房间导航">
      <div className="rail__head">
        <a
          href="/"
          className="rail__brand-link"
          aria-label={collapsed ? "CoCraft 首页" : undefined}
          onClick={(e) => {
            e.preventDefault();
            hideTooltip();
            navigate("/");
          }}
          {...bindTooltip("CoCraft", "首页")}
        >
          <BrandMark compact={collapsed} />
        </a>
        <button
          type="button"
          className="rail__toggle"
          aria-expanded={!collapsed}
          aria-controls="rail-room-list"
          aria-label={collapsed ? "展开房间列表" : "收起房间列表"}
          title={collapsed ? undefined : "收起房间列表 ([)"}
          onClick={() => {
            hideTooltip();
            onToggle();
          }}
          {...bindTooltip("展开房间列表", "[")}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <rect
              x="2.2"
              y="2.7"
              width="13.6"
              height="12.6"
              rx="2.2"
              stroke="currentColor"
              strokeWidth="1.65"
            />
            <path d="M6.4 3.2v11.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            {collapsed ? (
              <path
                d="M9.6 6.6L12.1 9l-2.5 2.4"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <path
                d="M12.1 6.6L9.6 9l2.5 2.4"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
      </div>

      <div id="rail-room-list" className="rail__body">
        <RoomList
          activeRoomId={activeRoomId}
          activeChatId={activeChatId}
          collapsed={collapsed}
          autoOpenCreate={pendingCreate}
          onAutoOpenCreateHandled={handleCreateHandled}
          onRequestExpandCreate={handleRequestExpandCreate}
        />
      </div>

      <div className="rail__foot">
        {collapsed ? (
          <>
            <button
              type="button"
              className="rail-mini-me"
              aria-label={`${me.name}，打开设置`}
              onClick={() => {
                hideTooltip();
                navigate("/settings");
              }}
              {...bindTooltip(me.name)}
            >
              <Avatar userId={me.id} name={me.name} />
            </button>
            <button
              type="button"
              className={`rail-mini-btn rail-mini-btn--settings${isSettings ? " is-active-nav" : ""}`}
              aria-label="设置"
              aria-current={isSettings ? "page" : undefined}
              onClick={() => {
                hideTooltip();
                navigate("/settings");
              }}
              {...bindTooltip("设置")}
            >
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="2.8" stroke="currentColor" strokeWidth="1.65" />
                <path
                  d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4"
                  stroke="currentColor"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </>
        ) : (
          <>
            <div className="rail__me">
              <Avatar userId={me.id} name={me.name} />
              <span className="rail__me-name">{me.name}</span>
            </div>
            <button
              type="button"
              className={`btn btn--ghost btn--compact${isSettings ? " is-active-nav" : ""}`}
              aria-current={isSettings ? "page" : undefined}
              onClick={() => navigate("/settings")}
            >
              设置
            </button>
          </>
        )}
      </div>

      <RailTooltip tooltip={tooltip} />
    </aside>
  );
}
