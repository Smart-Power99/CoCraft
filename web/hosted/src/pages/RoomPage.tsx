import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "../components/Composer";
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

  if (!me) return null;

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
          <h1 className="topbar__title">{room ? room.name : "房间"}</h1>
        </div>

        {room && !revoked ? (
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
            />

            <Composer
              me={me}
              role={role}
              skills={skills}
              isDesktop={isDesktop}
              streamingAiMessage={streamingAiMessage}
              stoppingId={stoppingId}
              onStopAi={stopAi}
              onSend={sendMessage}
              onFocusInput={handleFocusInput}
            />
          </div>

          <RoomPanel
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
          />
        </div>
      )}
    </div>
  );
}
