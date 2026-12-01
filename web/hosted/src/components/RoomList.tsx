import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type RoomSummary } from "../api/types";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatRoomListTime } from "../lib/time";
import { formatErrorMessage, validateRoomName } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { Avatar } from "./Avatar";
import { Stamp, Tape } from "./PaperProps";

type RoomListProps = {
  activeRoomId?: string | null;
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

export function RoomList({ activeRoomId }: RoomListProps) {
  const { rooms, roomsLoading, roomsLoaded, refreshRooms, handleUnauthenticated } = useApp();
  const [creating, setCreating] = useState(false);
  const [roomName, setRoomName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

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
          <form className="room-create__form ink-host" onSubmit={handleCreateRoom}>
            <Ink seed="room-create-form" shape="rect" radius={6} className="ink-frame--ink" />
            <label className="sr-only" htmlFor="new-room-name">
              房间名
            </label>
            <span className="ink-input ink-host">
              <Ink seed="new-room-input" shape="rect" radius={6} className="ink-frame--pencil" />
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
            </span>
            {createError ? (
              <p className="room-create__err" role="alert">
                {createError}
              </p>
            ) : null}
            <div className="room-create__actions">
              <button
                type="button"
                className="btn btn--secondary btn--compact ink-host"
                disabled={submitting}
                onClick={() => {
                  setCreating(false);
                  setCreateError(null);
                  setRoomName("");
                }}
              >
                <Ink seed="new-room-cancel" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="btn__label">取消</span>
              </button>
              <button
                type="submit"
                className="btn btn--primary btn--compact ink-host"
                disabled={submitting || !roomName.trim()}
              >
                <Ink seed="new-room-submit" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="btn__label">{submitting ? "创建中…" : "创建"}</span>
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="btn btn--dashed btn--full ink-host"
            onClick={() => {
              setCreating(true);
              setCreateError(null);
            }}
          >
            <Ink seed="new-room-btn" shape="rect" radius={6} dashed className="ink-frame--ink" />
            <span className="btn__label">新建房间</span>
          </button>
        )}
      </div>

      {!roomsLoaded && roomsLoading ? (
        <p className="loading-line">加载中…</p>
      ) : rooms.length === 0 ? (
        <div className="empty-list-wrap">
          <div className="sticky-note sticky-note--empty">
            <Tape position="top" />
            <p className="empty-list-copy">
              还没有房间。新建一个，然后把邀请链接发给要一起商量的人。
            </p>
          </div>
        </div>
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
                  <Avatar userId={room.id} name={room.name} mode="room" />
                  <div className="room-row__content">
                    <div className="room-row__top">
                      <div className="room-row__title-wrap">
                        <span className="room-row__name">{room.name}</span>
                        {room.role === "viewer" ? (
                          <Stamp variant="role-viewer" seed={`room-role-${room.id}`}>
                            只读
                          </Stamp>
                        ) : null}
                      </div>
                      <span className="room-row__time">{formatRoomListTime(timeSource)}</span>
                    </div>
                    <div className="room-row__bottom">
                      <span className="room-row__preview">{formatRoomPreview(room.lastMessage)}</span>
                      {room.unread ? (
                        <span className="unread-dot" aria-label="有未读消息" />
                      ) : null}
                    </div>
                  </div>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
