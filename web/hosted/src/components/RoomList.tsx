import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { ChatSummary } from "../api/types";
import { getAvatarBucket, getRoomInitial } from "../lib/avatar";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RailTooltip, useRailTooltip } from "./RailTooltip";
import { RequestError } from "./RequestError";

type RoomListProps = {
  activeRoomId?: string | null;
  activeChatId?: string | null;
  collapsed?: boolean;
  onNavigate?: () => void;
};

export function RoomList({ activeRoomId, activeChatId, collapsed = false, onNavigate }: RoomListProps) {
  const { rooms, roomsLoading, roomsLoaded, roomsError, refreshRooms } = useApp();
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatLoadError, setChatLoadError] = useState("");
  const [chatAttempt, setChatAttempt] = useState(0);
  const { tooltip, hide: hideTooltip, bind: bindTooltip } = useRailTooltip(collapsed);

  useEffect(() => {
    const controller = new AbortController();
    setChatLoadError("");
    api.getChats(controller.signal).then(result => { if (!controller.signal.aborted) setChats(result.chats); }).catch(error => {
      if (!controller.signal.aborted) setChatLoadError(formatErrorMessage(error));
    });
    return () => controller.abort();
  }, [activeChatId, chatAttempt]);

  const go = (to: string) => (event: { preventDefault: () => void; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    hideTooltip();
    onNavigate?.();
    navigate(to);
  };

  if (collapsed) {
    return (
      <div className="room-list-block room-list-block--collapsed">
        {roomsError && <button type="button" className="rail-mini-btn" aria-label="重新读取房间列表"
          title={roomsError} onClick={() => void refreshRooms()}>重试</button>}
        <div className="rail-mini-actions">
          <a href="/" className="rail-mini-btn rail-mini-btn--create" aria-label="开始创造" onClick={go("/")} {...bindTooltip("开始创造")}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="M9 3.2v11.6M3.2 9h11.6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </a>
        </div>

        {rooms.length > 0 ? (
          <ul className="rail-mini-list" role="list" aria-label="房间列表">
            {rooms.map(room => {
              const isActive = activeRoomId === room.id;
              const bucket = getAvatarBucket(room.id || room.name);
              const meta = room.unread ? "有未读" : room.role === "viewer" ? "只读" : undefined;
              return (
                <li key={room.id} className="rail-mini-list__item">
                  <a href={`/rooms/${encodeURIComponent(room.id)}`}
                    className={`rail-mini-room${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                    aria-label={room.unread ? `${room.name}（有未读消息）` : room.name}
                    onClick={go(`/rooms/${encodeURIComponent(room.id)}`)}
                    {...bindTooltip(room.name, meta)}>
                    <span className={`avatar avatar--md avatar--c${bucket} rail-mini-room__avatar`} aria-hidden="true">{getRoomInitial(room.name)}</span>
                    {room.unread ? <span className="unread-dot rail-mini-room__unread" aria-hidden="true" /> : null}
                  </a>
                </li>
              );
            })}
          </ul>
        ) : null}

        {chats.length > 0 ? (
          <>
            <div className="rail-mini-divider" aria-hidden="true" />
            <ul className="rail-mini-list rail-mini-list--chats" aria-label="我的创作">
              {chats.map(chat => {
                const isActive = activeChatId === chat.id;
                return (
                  <li key={chat.id} className="rail-mini-list__item">
                    <a href={`/chats/${encodeURIComponent(chat.id)}`}
                      className={`rail-mini-room rail-mini-room--chat${isActive ? " is-active" : ""}`}
                      aria-current={isActive ? "page" : undefined}
                      aria-label={`我的创作：${chat.name}`}
                      onClick={go(`/chats/${encodeURIComponent(chat.id)}`)}
                      {...bindTooltip(chat.name, "我的创作")}>
                      <span className="rail-mini-chat__badge" aria-hidden="true">{getRoomInitial(chat.name)}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
        <RailTooltip tooltip={tooltip} />
      </div>
    );
  }

  return (
    <div className="room-list-block rail-nav">
      <a href="/" className="rail-start" onClick={go("/")}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 2.8v10.4M2.8 8h10.4" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>开始创造
      </a>

      {roomsError && <RequestError message={roomsError} onRetry={() => void refreshRooms()} retryLabel="重新读取房间列表" />}
      {chatLoadError && <RequestError message={chatLoadError} onRetry={() => setChatAttempt(value => value + 1)} retryLabel="重新读取我的创作" />}

      <section className="rail-group" aria-labelledby="rail-rooms">
        <h2 id="rail-rooms">造物间</h2>
        {!roomsLoaded && roomsLoading ? <p className="loading-line" role="status">加载中…</p>
          : rooms.length === 0 && !roomsError ? <p className="rail-group__empty">还没有造物间</p>
          : <ul className="rail-links" role="list">{rooms.map(room => {
            const isActive = activeRoomId === room.id;
            return <li key={room.id}>
              <a href={`/rooms/${encodeURIComponent(room.id)}`} className={`rail-link${isActive ? " is-active" : ""}`}
                aria-current={isActive ? "page" : undefined} onClick={go(`/rooms/${encodeURIComponent(room.id)}`)}>
                <span className="rail-link__name">{room.name}</span>
                {room.role === "viewer" && <span className="badge">只读</span>}
                {room.unread ? <span className="unread-dot" aria-label="有未读消息" /> : null}
              </a>
            </li>;
          })}</ul>}
      </section>

      {chats.length > 0 && <section className="rail-group" aria-labelledby="rail-chats">
        <h2 id="rail-chats">我的创作</h2>
        <ul className="rail-links" role="list">{chats.map(chat => {
          const isActive = activeChatId === chat.id;
          return <li key={chat.id}>
            <a href={`/chats/${encodeURIComponent(chat.id)}`} className={`rail-link${isActive ? " is-active" : ""}`}
              aria-current={isActive ? "page" : undefined} onClick={go(`/chats/${encodeURIComponent(chat.id)}`)}>
              <span className="rail-link__name">{chat.name}</span>
            </a>
          </li>;
        })}</ul>
      </section>}
    </div>
  );
}
