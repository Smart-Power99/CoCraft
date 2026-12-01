import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type ChatSummary, type RoomSummary } from "../api/types";
import { navigate } from "../lib/router";
import { formatRoomListTime } from "../lib/time";
import { formatErrorMessage, validateRoomName } from "../lib/validation";
import { useApp } from "../state/AppContext";

type RoomListProps = {
  activeRoomId?: string | null;
  activeChatId?: string | null;
};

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

export function RoomList({ activeRoomId, activeChatId }: RoomListProps) {
  const { rooms, roomsLoading, roomsLoaded, refreshRooms, handleUnauthenticated } = useApp();
  const [creating, setCreating] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [startingChat, setStartingChat] = useState(false);
  const [chatError, setChatError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api.getChats(controller.signal).then(result => setChats(result.chats)).catch(error => {
      if (!controller.signal.aborted) setChatError(formatErrorMessage(error));
    });
    return () => controller.abort();
  }, [activeRoomId, activeChatId]);

  async function startChat() {
    setStartingChat(true);
    setChatError("");
    try {
      const { chat } = await api.createChat();
      setChats(current => [chat, ...current]);
      navigate(`/chats/${encodeURIComponent(chat.id)}`);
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
      const { room } = await api.createRoom(roomName.trim());
      setRoomName("");
      setCreating(false);
      await refreshRooms();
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
        <button type="button" className="btn btn--ghost btn--full private-chat-start" disabled={startingChat}
          onClick={() => void startChat()}>新对话</button>
        {chatError ? <p role="alert" className="room-create__err">{chatError}</p> : null}
      </div>

      {!roomsLoaded && roomsLoading ? (
        <p className="loading-line">加载中…</p>
      ) : rooms.length === 0 ? (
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
      {chats.length ? <div className="private-chat-nav">
        <ul className="room-list" aria-label="个人对话">
          {chats.map(chat => <li key={chat.id}>
            <a href={`/chats/${encodeURIComponent(chat.id)}`}
              className={`room-row${activeChatId === chat.id ? " is-active" : ""}`}
              aria-current={activeChatId === chat.id ? "page" : undefined}
              onClick={event => { event.preventDefault(); navigate(`/chats/${encodeURIComponent(chat.id)}`); }}>
              <span className="room-row__name">{chat.name}</span>
            </a>
          </li>)}
        </ul>
      </div> : null}
    </div>
  );
}
