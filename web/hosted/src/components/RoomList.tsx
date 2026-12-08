import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api/client";
import { isApiError, type ChatSummary, type RoomSummary } from "../api/types";
import { getAvatarBucket, getRoomInitial } from "../lib/avatar";
import { navigate } from "../lib/router";
import { starterPrompts, type StarterPrompt } from "../lib/starterPrompts";
import { formatRoomListTime } from "../lib/time";
import { formatErrorMessage, validateRoomName } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RailTooltip, useRailTooltip } from "./RailTooltip";
import { RequestError } from "./RequestError";

type RoomListProps = {
  activeRoomId?: string | null;
  activeChatId?: string | null;
  collapsed?: boolean;
  autoOpenCreate?: boolean;
  onAutoOpenCreateHandled?: () => void;
  onRequestExpandCreate?: () => void;
  onNavigate?: () => void;
  homeTasks?: ReactNode;
};

const roomExamples = [
  { name: "一起做网站", goal: "做一个手机上易读的活动网站，补齐时间、路线和报名方式。" },
  { name: "共创绘本", goal: "写一个四页的绘本故事，一起决定角色、情节和每页画面。" },
  { name: "共同制作活动方案", goal: "定下活动流程、预算和分工，整理成一份可以执行的方案。" },
];

function formatRoomPreview(last: RoomSummary["lastMessage"]): string {
  if (!last) return "还没有消息";
  if (last.kind === "system" || last.authorName === null) {
    return last.preview;
  }
  if (last.kind === "ai") {
    return `AI：${last.preview}`;
  }
  return `${last.authorName}：${last.preview}`;
}

export function RoomList({
  activeRoomId,
  activeChatId,
  collapsed = false,
  autoOpenCreate = false,
  onAutoOpenCreateHandled,
  onRequestExpandCreate,
  onNavigate,
  homeTasks,
}: RoomListProps) {
  const { rooms, roomsLoading, roomsLoaded, roomsError, refreshRooms, handleUnauthenticated, managedTools } = useApp();
  const [creating, setCreating] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [roomGoal, setRoomGoal] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [startingChat, setStartingChat] = useState(false);
  const [chatError, setChatError] = useState("");
  const [chatLoadError, setChatLoadError] = useState("");
  const [chatAttempt, setChatAttempt] = useState(0);
  const { tooltip, hide: hideTooltip, bind: bindTooltip } = useRailTooltip(collapsed);

  useEffect(() => {
    const controller = new AbortController();
    setChatLoadError("");
    api.getChats(controller.signal).then((result) => { if (!controller.signal.aborted) setChats(result.chats); }).catch((error) => {
      if (!controller.signal.aborted) setChatLoadError(formatErrorMessage(error));
    });
    return () => controller.abort();
  }, [activeChatId, chatAttempt]);

  useEffect(() => {
    if (autoOpenCreate && !collapsed) {
      setCreating(true);
      setCreateError(null);
      onAutoOpenCreateHandled?.();
    }
  }, [autoOpenCreate, collapsed, onAutoOpenCreateHandled]);

  useEffect(() => {
    if (collapsed && creating) {
      setCreating(false);
      setCreateError(null);
    }
  }, [collapsed, creating]);

  async function startChat(starter?: StarterPrompt) {
    setStartingChat(true);
    setChatError("");
    try {
      const { chat } = await api.createChat();
      setChats((current) => [chat, ...current]);
      onNavigate?.();
      navigate(`/chats/${encodeURIComponent(chat.id)}${starter ? `?starter=${starter}` : ""}`);
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setChatError(formatErrorMessage(error));
    } finally {
      setStartingChat(false);
    }
  }

  async function handleCreateRoom(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    const err = validateRoomName(roomName);
    if (err) {
      setCreateError(err);
      return;
    }

    setSubmitting(true);
    try {
      const { room } = await api.createRoom(roomName.trim(), managedTools ? roomGoal.trim() || undefined : undefined);
      setRoomName("");
      setRoomGoal("");
      setCreating(false);
      await refreshRooms();
      onNavigate?.();
      navigate(`/rooms/${encodeURIComponent(room.id)}`);
    } catch (apiErr) {
      if (isApiError(apiErr) && apiErr.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setCreateError(formatErrorMessage(apiErr));
    } finally {
      setSubmitting(false);
    }
  }

  if (collapsed) {
    return (
      <div className="room-list-block room-list-block--collapsed">
        {roomsError && <button type="button" className="rail-mini-btn" aria-label="重新读取房间列表"
          title={roomsError} onClick={() => void refreshRooms()}>重试</button>}
        <div className="rail-mini-actions">
          <button
            type="button"
            className="rail-mini-btn rail-mini-btn--create"
            aria-label="新建房间"
            onClick={() => {
              hideTooltip();
              if (onRequestExpandCreate) {
                onRequestExpandCreate();
              } else {
                setCreating(true);
              }
            }}
            {...bindTooltip("新建房间")}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path
                d="M9 3.2v11.6M3.2 9h11.6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {rooms.length > 0 ? (
          <ul className="rail-mini-list" role="list" aria-label="房间列表">
            {rooms.map((room) => {
              const isActive = activeRoomId === room.id;
              const bucket = getAvatarBucket(room.id || room.name);
              const meta = room.unread ? "有未读" : room.role === "viewer" ? "只读" : undefined;
              return (
                <li key={room.id} className="rail-mini-list__item">
                  <a
                    href={`/rooms/${encodeURIComponent(room.id)}`}
                    className={`rail-mini-room${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "page" : undefined}
                    aria-label={room.unread ? `${room.name}（有未读消息）` : room.name}
                    onClick={(e) => {
                      e.preventDefault();
                      hideTooltip();
                      onNavigate?.();
                      navigate(`/rooms/${encodeURIComponent(room.id)}`);
                    }}
                    {...bindTooltip(room.name, meta)}
                  >
                    <span
                      className={`avatar avatar--md avatar--c${bucket} rail-mini-room__avatar`}
                      aria-hidden="true"
                    >
                      {getRoomInitial(room.name)}
                    </span>
                    {room.unread ? (
                      <span className="unread-dot rail-mini-room__unread" aria-hidden="true" />
                    ) : null}
                  </a>
                </li>
              );
            })}
          </ul>
        ) : null}

        {chats.length > 0 ? (
          <>
            <div className="rail-mini-divider" aria-hidden="true" />
            <ul className="rail-mini-list rail-mini-list--chats" aria-label="个人对话">
              {chats.map((chat) => {
                const isActive = activeChatId === chat.id;
                return (
                  <li key={chat.id} className="rail-mini-list__item">
                    <a
                      href={`/chats/${encodeURIComponent(chat.id)}`}
                      className={`rail-mini-room rail-mini-room--chat${isActive ? " is-active" : ""}`}
                      aria-current={isActive ? "page" : undefined}
                      aria-label={`个人对话：${chat.name}`}
                      onClick={(e) => {
                        e.preventDefault();
                        hideTooltip();
                        onNavigate?.();
                        navigate(`/chats/${encodeURIComponent(chat.id)}`);
                      }}
                      {...bindTooltip(chat.name, "个人对话")}
                    >
                      <span className="rail-mini-chat__badge" aria-hidden="true">
                        {getRoomInitial(chat.name)}
                      </span>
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
    <div className="room-list-block">
      <div className="room-create">
        {creating ? (
          <form className="room-create__form" onSubmit={handleCreateRoom}>
            <label className="sr-only" htmlFor="new-room-name">
              房间名
            </label>
            <input
              id="new-room-name"
              className="input"
              type="text"
              maxLength={40}
              placeholder="输入房间名，比如：周末野餐"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              autoFocus
            />
            {managedTools && <label className="field">
              <span className="field__label">共同目标（可选）</span>
              <textarea className="input" rows={2} maxLength={500} value={roomGoal}
                onChange={event => setRoomGoal(event.target.value)} />
            </label>}
            {createError ? (
              <p className="room-create__err" role="alert">
                {createError}
              </p>
            ) : null}
            <div className="room-create__actions">
              <button
                type="button"
                className="btn btn--secondary btn--compact"
                disabled={submitting}
                onClick={() => {
                  setCreating(false);
                  setCreateError(null);
                  setRoomName("");
                  setRoomGoal("");
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn btn--primary btn--compact"
                disabled={submitting || !roomName.trim()}
              >
                {submitting ? "创建中…" : "创建"}
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="btn btn--secondary btn--full"
            onClick={() => {
              setCreating(true);
              setCreateError(null);
            }}
          >
            新建房间
          </button>
        )}
        <button
          type="button"
          className="btn btn--ghost btn--full private-chat-start"
          disabled={startingChat}
          onClick={() => void startChat()}
        >
          新对话
        </button>
        {chatError ? (
          <p role="alert" className="room-create__err">
            {chatError}
          </p>
        ) : null}
      </div>

      {homeTasks && <details className="room-home__examples">
        <summary>从示例开始</summary>
        <div className="room-home__examples-list">
          {roomExamples.map(example => <button type="button" key={example.name} className="btn btn--secondary btn--compact"
            disabled={submitting} onClick={() => {
              setRoomName(example.name);
              setRoomGoal(example.goal);
              setCreateError(null);
              setCreating(true);
            }}>{example.name}</button>)}
          {(Object.keys(starterPrompts) as StarterPrompt[]).map(starter => <button type="button" key={starter} className="btn btn--ghost btn--compact"
            disabled={startingChat} onClick={() => void startChat(starter)}>{starterPrompts[starter].label}</button>)}
        </div>
      </details>}
      {homeTasks}
      {roomsError && <RequestError message={roomsError} onRetry={() => void refreshRooms()} retryLabel="重新读取房间列表" />}
      {chatLoadError && <RequestError message={chatLoadError} onRetry={() => setChatAttempt(value => value + 1)} retryLabel="重新读取个人对话" />}
      {homeTasks && rooms.length > 0 && <h2>最近的房间</h2>}
      {!roomsLoaded && roomsLoading ? (
        <p className="loading-line" role="status">加载中…</p>
      ) : rooms.length === 0 && !roomsError ? (
        <p className="empty-list-copy">
          还没有房间。新建一个，然后把邀请链接发给要一起商量的人。
        </p>
      ) : (
        <ul className="room-list" role="list">
          {rooms.map((room) => {
            const isActive = activeRoomId === room.id;
            const timeSource = room.lastMessage?.createdAt ?? room.updatedAt;
            return (
              <li key={room.id} className="room-list__item">
                <a
                  href={`/rooms/${encodeURIComponent(room.id)}`}
                  className={`room-row${isActive ? " is-active" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate?.();
                    navigate(`/rooms/${encodeURIComponent(room.id)}`);
                  }}
                >
                  <div className="room-row__top">
                    <div className="room-row__title-wrap">
                      <span className="room-row__name">{room.name}</span>
                      {room.role === "viewer" ? <span className="badge">只读</span> : null}
                    </div>
                    <span className="room-row__time">{formatRoomListTime(timeSource)}</span>
                  </div>
                  <div className="room-row__bottom">
                    <span className="room-row__preview">{formatRoomPreview(room.lastMessage)}</span>
                    {room.unread ? (
                      <span className="unread-dot" aria-label="有未读消息" />
                    ) : null}
                  </div>
                </a>
              </li>
            );
          })}
        </ul>
      )}
      {chats.length ? (
        <div className="private-chat-nav">
          <ul className="room-list" aria-label="个人对话">
            {chats.map((chat) => (
              <li key={chat.id}>
                <a
                  href={`/chats/${encodeURIComponent(chat.id)}`}
                  className={`room-row${activeChatId === chat.id ? " is-active" : ""}`}
                  aria-current={activeChatId === chat.id ? "page" : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    onNavigate?.();
                    navigate(`/chats/${encodeURIComponent(chat.id)}`);
                  }}
                >
                  <span className="room-row__name">{chat.name}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
