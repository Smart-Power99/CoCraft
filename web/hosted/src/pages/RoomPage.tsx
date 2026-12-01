import { useCallback, useEffect, useRef, useState } from "react";
import { Composer } from "../components/Composer";
import { InkRule, Stamp, Tape } from "../components/PaperProps";
import { RoomPanel } from "../components/RoomPanel";
import { Timeline } from "../components/Timeline";
import { Ink } from "../ink";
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

  const revokedStampText =
    revoked?.reason === "left"
      ? "已离开"
      : revoked?.reason === "removed"
        ? "已移出"
        : "已移出";

  const topbar = (
    <div className="room-topbar-wrap">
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
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          ) : null}
          <h1 className="topbar__title">
            <span className="hi-title">
              <span className="hi-title__text">{room ? room.name : "房间"}</span>
            </span>
          </h1>
        </div>

        {room && !revoked ? (
          <div className="topbar__actions">
            {role && role !== "viewer" ? (
              // 邀请是把人拉进房间的唯一途径，必须在顶栏直接可见，不能藏在成员面板的标签里
              <button
                type="button"
                className="topbar__invite-btn ink-host"
                onClick={openInvites}
              >
                <Ink seed="topbar-invite-btn" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="btn__label">邀请</span>
              </button>
            ) : null}
            <button
              type="button"
              className="topbar__members-btn ink-host"
              aria-expanded={panelOpen}
              onClick={() => {
                setPanelTab("members");
                setPanelOpen((prev) => !prev);
              }}
            >
              <Ink seed="topbar-members-btn" shape="rect" radius={6} className="ink-frame--ink" />
              <span className="btn__label">成员 {members.length}</span>
            </button>
          </div>
        ) : null}
      </header>
      <InkRule seed="room-topbar-rule" tone="pencil" />
    </div>
  );

  return (
    <div className={`room-page${isDesktop ? "" : " room-page--mobile"}`}>
      <div className="room-desktop-split">
        <div className="room-center page-sheet">
          <Tape position="top" />
          {topbar}

          {revoked ? (
            <div className="interception">
              <div className="interception__card ink-host" role="alert">
                <Tape position="top" />
                <Ink seed="interception-card" shape="rect" radius={4} className="ink-frame--pencil" />
                <div className="interception__stamp-wrap">
                  <Stamp variant="status" seed={`revoked-${revoked.reason}`}>
                    {revokedStampText}
                  </Stamp>
                </div>
                <h2 className="interception__title">{revokedTitle}</h2>
                <button
                  type="button"
                  className="btn btn--primary btn--full ink-host"
                  onClick={() => navigate("/", { replace: true })}
                >
                  <Ink seed="interception-back" shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">回到房间列表</span>
                </button>
              </div>
            </div>
          ) : loading ? (
            <div className="interception">
              <p className="loading-line">加载中…</p>
            </div>
          ) : loadError || !room || !role ? (
            <div className="interception">
              <div className="interception__card ink-host">
                <Tape position="top" />
                <Ink seed="load-error-card" shape="rect" radius={4} className="ink-frame--pencil" />
                <h2 className="interception__title">加载失败</h2>
                <p className="entry-desc">{loadError ?? "无法读取房间信息，请重试。"}</p>
                <button
                  type="button"
                  className="btn btn--primary btn--full ink-host"
                  onClick={() => void reload()}
                >
                  <Ink seed="load-error-retry" shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">重试</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {connectionStatus === "reconnecting" ||
              connectionStatus === "reconnected" ||
              globalQuotaBannerVisible ||
              retryNotice ? (
                <div className="banner-stack">
                  {connectionStatus === "reconnecting" ? (
                    <div className="status-banner status-banner--disconnect" role="status">
                      <Tape position="left" />
                      <span>连接断开了，正在重连…</span>
                    </div>
                  ) : connectionStatus === "reconnected" ? (
                    <div className="status-banner status-banner--ok" role="status">
                      <Tape position="left" />
                      <span>已重新连接</span>
                    </div>
                  ) : null}

                  {globalQuotaBannerVisible ? (
                    <div
                      className="status-banner status-banner--quota status-banner--dismissible"
                      role="status"
                    >
                      <Tape position="left" />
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
                    <div
                      className="status-banner status-banner--disconnect status-banner--dismissible"
                      role="alert"
                    >
                      <Tape position="left" />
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
            </>
          )}
        </div>

        {!revoked && !loading && !loadError && room && role ? (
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
        ) : null}
      </div>
    </div>
  );
}
