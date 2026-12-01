import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Message } from "../api/types";
import { Composer } from "../components/Composer";
import { RoomContent, type RoomSurface } from "../components/RoomContent";
import { RoomPanel } from "../components/RoomPanel";
import { Timeline } from "../components/Timeline";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { useRoom } from "../state/useRoom";

type RoomPageProps = {
  roomId: string;
  isDesktop: boolean;
};

export function RoomPage({ roomId, isDesktop }: RoomPageProps) {
  const {
    me,
    skills,
    globalQuotaBannerVisible,
    dismissGlobalQuotaBanner,
  } = useApp();

  const {
    loading,
    loadError,
    room,
    role,
    members,
    messages,
    contentRevision,
    pendingMessages,
    hasMore,
    loadingMore,
    revoked,
    connectionStatus,
    stoppingId,
    streamingAiMessage,
    reload,
    loadOlderMessages,
    sendMessage,
    retryPendingMessage,
    stopAi,
    retryAi,
    renameRoom,
    changeMemberRole,
    removeMember,
    leaveRoom,
  } = useRoom(roomId);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"members" | "invites">("members");
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [pane, setPane] = useState<"chat" | "operations">("chat");
  const [surface, setSurface] = useState<RoomSurface>(null);
  const [confirmedMessage, setConfirmedMessage] = useState<string>();
  const [confirmationError, setConfirmationError] = useState("");

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);

  useEffect(() => {
    setPanelOpen(false);
    setRetryNotice(null);
  }, [roomId]);

  const handleFocusInput = useCallback(() => {
    if (!isNearBottomRef.current) return;
    window.setTimeout(() => {
      const el = timelineScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }, 60);
  }, []);

  const handleRetryAi = useCallback(
    async (messageId: string) => {
      setRetryNotice(null);
      const err = await retryAi(messageId);
      if (err) {
        setRetryNotice(formatErrorMessage(err));
      }
    },
    [retryAi],
  );

  const openInvites = useCallback(() => {
    setPanelTab("invites");
    setPanelOpen(true);
  }, []);

  function openSource(id: string) {
    setPane("chat");
    const target = document.getElementById(`message-${id}`);
    if (!target) {
      setSurface({ view: "source", id });
      return;
    }
    setSurface(null);
    requestAnimationFrame(() => {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    });
  }

  async function messageAction(message: Message, action: "start" | "confirm") {
    if (action === "start") {
      setSurface({ view: "start", sourceId: message.id, text: message.text });
      return;
    }
    setConfirmationError("");
    setConfirmedMessage(undefined);
    try { await api.confirm(roomId, message.id);setConfirmedMessage(message.id); }
    catch (error) { setConfirmationError(formatErrorMessage(error)); }
  }

  if (!me) return null;
  const privateChat = Boolean(room?.privateChat);
  const personalTitle = privateChat && room?.name === "新对话"
    ? messages.find(item => item.kind === "user")?.text.trim().slice(0, 32) : undefined;

  const revokedTitle = revoked
    ? revoked.reason === "removed"
      ? revoked.roomName
        ? `你已被移出「${revoked.roomName}」`
        : "你已被移出这个房间"
      : revoked.reason === "left"
        ? revoked.roomName
          ? `你已离开「${revoked.roomName}」`
          : "你已离开这个房间"
        : "你已不在这个房间，或房间不存在"
    : "";

  return (
    <div className={`room-page${isDesktop ? "" : " room-page--mobile"}`}>
      <header className="topbar topbar--room">
        <div className="topbar__left">
          {!isDesktop ? (
            <button
              type="button"
              className="icon-btn"
              aria-label="返回房间列表"
              onClick={() => navigate("/")}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M12.5 4.5L7 10l5.5 5.5"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          ) : null}
          <h1 className="topbar__title">{personalTitle || room?.name || "房间"}</h1>
        </div>

        {room && !revoked && privateChat && !isDesktop ? <button type="button" className="btn btn--ghost btn--compact"
          onClick={() => navigate("/settings")}>设置</button> : room && !revoked && !privateChat ? (
          <div className="topbar__actions">
            {role && role !== "viewer" ? (
              // 邀请是把人拉进房间的唯一途径，必须在顶栏直接可见，不能藏在成员面板的标签里
              <button type="button" className="topbar__invite-btn" onClick={openInvites}>
                邀请
              </button>
            ) : null}
            <button
              type="button"
              className="topbar__members-btn"
              aria-expanded={panelOpen}
              onClick={() => {
                setPanelTab("members");
                setPanelOpen((prev) => !prev);
              }}
            >
              成员 {members.length}
            </button>
          </div>
        ) : null}
      </header>

      {revoked ? (
        <div className="interception">
          <div className="interception__card" role="alert">
            <h2 className="interception__title">{revokedTitle}</h2>
            <button
              type="button"
              className="btn btn--primary btn--full"
              onClick={() => navigate("/", { replace: true })}
            >
              回到房间列表
            </button>
          </div>
        </div>
      ) : loading ? (
        <div className="interception">
          <p className="loading-line">加载中…</p>
        </div>
      ) : loadError || !room || !role ? (
        <div className="interception">
          <div className="interception__card">
            <h2 className="interception__title">加载失败</h2>
            <p className="entry-desc">{loadError ?? "无法读取房间信息，请重试。"}</p>
            <button
              type="button"
              className="btn btn--primary btn--full"
              onClick={() => void reload()}
            >
              重试
            </button>
          </div>
        </div>
      ) : (
        <div className="room-desktop-split">
          <div className="room-center">
            {!privateChat && <nav className="room-content-nav" aria-label="房间内容">
              <div>
                <button type="button" className="btn btn--ghost btn--compact" aria-pressed={pane === "chat"}
                  onClick={() => setPane("chat")}>聊天</button>
                <button type="button" className="btn btn--ghost btn--compact" aria-pressed={pane === "operations"}
                  onClick={() => setPane("operations")}>操作</button>
              </div>
              {pane === "chat" && <button type="button" className="btn-link" onClick={() => setSurface({ view: "notes" })}>聊天笔记</button>}
            </nav>}
            {connectionStatus === "reconnecting" ? (
              <div className="status-banner status-banner--warn" role="status">
                连接断开了，正在重连…
              </div>
            ) : connectionStatus === "reconnected" ? (
              <div className="status-banner status-banner--ok" role="status">
                已重新连接
              </div>
            ) : null}

            {globalQuotaBannerVisible ? (
              <div className="status-banner status-banner--warn status-banner--dismissible" role="status">
                <span>今天全站的默认额度用完了，明天恢复。</span>
                <button
                  type="button"
                  className="status-banner__close"
                  aria-label="关闭全站额度提示"
                  onClick={dismissGlobalQuotaBanner}
                >
                  ×
                </button>
              </div>
            ) : null}

            {retryNotice ? (
              <div className="status-banner status-banner--warn status-banner--dismissible" role="alert">
                <span>{retryNotice}</span>
                <button
                  type="button"
                  className="status-banner__close"
                  aria-label="关闭提示"
                  onClick={() => setRetryNotice(null)}
                >
                  ×
                </button>
              </div>
            ) : null}

            <div className="room-chat-layer" hidden={pane === "operations"}>
            <span className="sr-only" role="status">{confirmedMessage ? "已加入聊天笔记的已确认事项。" : ""}</span>
            {confirmationError && <p className="status-banner status-banner--warn" role="alert">{confirmationError}</p>}
            <Timeline
              roomId={room.id}
              ownerId={room.ownerId}
              myUserId={me.id}
              myRole={role}
              messages={messages}
              pendingMessages={pendingMessages}
              skills={skills}
              hasMore={hasMore}
              loadingMore={loadingMore}
              hasStreamingAi={streamingAiMessage !== null}
              scrollRef={timelineScrollRef}
              isNearBottomRef={isNearBottomRef}
              onLoadOlder={loadOlderMessages}
              onRetryPending={(cid) => void retryPendingMessage(cid)}
              onRetryAi={handleRetryAi}
              onOpenInvites={openInvites}
              privateChat={privateChat}
              confirmedMessageId={confirmedMessage}
              onAction={privateChat ? undefined : (message, action) => void messageAction(message, action)}
            />

            <Composer
              me={me}
              role={role}
              skills={skills}
              isDesktop={isDesktop}
              privateChat={privateChat}
              streamingAiMessage={streamingAiMessage}
              stoppingId={stoppingId}
              onStopAi={stopAi}
              onSend={sendMessage}
              onFocusInput={handleFocusInput}
            />
            </div>
            {!privateChat && <RoomContent roomId={roomId} operationsOpen={pane === "operations"} surface={surface}
              open={setSurface} onOperations={() => setPane("operations")} onSource={openSource}
              canWrite={role !== "viewer"} revision={contentRevision} />}
          </div>

          {!privateChat && <RoomPanel
            open={panelOpen}
            initialTab={panelTab}
            isDesktop={isDesktop}
            room={room}
            myUserId={me.id}
            myRole={role}
            members={members}
            onClose={() => setPanelOpen(false)}
            onRenameRoom={renameRoom}
            onChangeMemberRole={changeMemberRole}
            onRemoveMember={removeMember}
            onLeaveRoom={leaveRoom}
          />}
        </div>
      )}
    </div>
  );
}
