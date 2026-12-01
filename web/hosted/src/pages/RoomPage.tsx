import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "../components/Composer";
import { InkRule, Stamp, Tape } from "../components/PaperProps";
import { RoomPanel } from "../components/RoomPanel";
import { Timeline, type HighlightRequest } from "../components/Timeline";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import {
  ArtifactSwitcher,
  EmptyStage,
  openArtifactView,
  PresenceAvatars,
  Stage,
  undoArtifactVersion,
  useArtifact,
  useRoomArtifacts,
  VersionRail,
  type UndoResult,
} from "../stage";
import { useApp } from "../state/AppContext";
import { useRoom } from "../state/useRoom";

type RoomPageProps = {
  roomId: string;
  isDesktop: boolean;
};

type MobileTab = "stage" | "chat" | "versions";

function ArtifactPresenceBridge({
  roomId,
  artifactId,
  maxVisible,
  myUserId,
}: {
  roomId: string;
  artifactId: string;
  maxVisible: number;
  myUserId: string;
}) {
  const artifact = useArtifact(roomId, artifactId);
  return (
    <PresenceAvatars
      presence={artifact.data?.presence}
      blocks={artifact.data?.head.blocks}
      maxVisible={maxVisible}
      myUserId={myUserId}
    />
  );
}

export function RoomPage({ roomId, isDesktop }: RoomPageProps) {
  const { me, skills, globalQuotaBannerVisible, dismissGlobalQuotaBanner } = useApp();

  const {
    loading,
    loadError,
    room,
    role,
    auto,
    autoPreview,
    autoNoChangeNotice,
    failedAutoMessageIds,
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
    setAutoOrganize,
    changeMemberRole,
    removeMember,
    leaveRoom,
  } = useRoom(roomId);

  const roomReady = !revoked && !loading && !loadError && !!room && !!role;

  const {
    artifacts,
    currentArtifact,
    selectedId,
    loading: artifactsLoading,
    error: artifactsError,
    selectArtifact,
    reload: reloadArtifacts,
    createArtifact,
    renameArtifact,
  } = useRoomArtifacts(roomId, roomReady);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"members" | "invites">("members");
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1320 : true,
  );
  const [showChat, setShowChat] = useState(true);
  const [mobileTab, setMobileTab] = useState<MobileTab>("stage");
  const [inDraftMode, setInDraftMode] = useState(false);
  const [chatUnreadMobile, setChatUnreadMobile] = useState(false);
  const [highlightRequest, setHighlightRequest] = useState<HighlightRequest | null>(null);

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const lastSeenMsgIdRef = useRef<string | null>(null);

  useEffect(() => {
    setPanelOpen(false);
    setRetryNotice(null);
    setMobileTab("stage");
    setInDraftMode(false);
    setChatUnreadMobile(false);
    setHighlightRequest(null);
    lastSeenMsgIdRef.current = null;
  }, [roomId]);

  const latestMessage = messages.length > 0 ? messages[messages.length - 1]! : null;

  useEffect(() => {
    if (!latestMessage) return;
    if (lastSeenMsgIdRef.current === null) {
      lastSeenMsgIdRef.current = latestMessage.id;
      return;
    }
    if (latestMessage.id !== lastSeenMsgIdRef.current) {
      lastSeenMsgIdRef.current = latestMessage.id;
      if (!isDesktop && mobileTab !== "chat" && latestMessage.kind !== "system") {
        setChatUnreadMobile(true);
      }
    }
  }, [isDesktop, latestMessage, mobileTab]);

  useEffect(() => {
    if (mobileTab === "chat" && chatUnreadMobile) {
      setChatUnreadMobile(false);
    }
  }, [chatUnreadMobile, mobileTab]);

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

  const handleLocateSourceMessages = useCallback(
    (messageIds: string[]) => {
      if (messageIds.length === 0) return;
      if (isDesktop) {
        setShowChat(true);
      } else {
        setMobileTab("chat");
      }
      setHighlightRequest({ ids: messageIds, nonce: Date.now() });
    },
    [isDesktop],
  );

  const handleOpenArtifactVersion = useCallback(
    (artifactId: string, versionN?: number, showChanges?: boolean) => {
      selectArtifact(artifactId);
      openArtifactView(
        roomId,
        artifactId,
        versionN ? `version:${versionN}` : "head",
        showChanges ?? !!versionN,
      );
      if (!isDesktop) {
        setMobileTab("stage");
      }
    },
    [isDesktop, roomId, selectArtifact],
  );

  const handleUndoArtifactVersion = useCallback(
    async (artifactId: string, versionN: number): Promise<UndoResult> => {
      const result = await undoArtifactVersion(roomId, artifactId, versionN);
      if (!result.ok && result.conflict) {
        selectArtifact(artifactId);
        if (!isDesktop) {
          setMobileTab("stage");
        }
      }
      return result;
    },
    [isDesktop, roomId, selectArtifact],
  );

  const recentChat = useMemo(() => {
    const relevant = messages.filter(
      (m) => m.kind === "user" || m.kind === "ai" || m.event?.startsWith("artifact."),
    );
    return relevant.slice(-2);
  }, [messages]);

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

  const revokedStampText = revoked?.reason === "left" ? "已离开" : "已移出";

  const banners =
    connectionStatus === "reconnecting" ||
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
    ) : null;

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

          {isDesktop ? (
            <>
              <h1 className="topbar__title">
                <span className="hi-title">
                  <span className="hi-title__text">{room ? room.name : "房间"}</span>
                </span>
              </h1>
              {roomReady && room && role ? (
                <ArtifactSwitcher
                  roomName={room.name}
                  artifacts={artifacts}
                  current={currentArtifact}
                  role={role}
                  onSelect={(id) => selectArtifact(id)}
                  onCreate={createArtifact}
                  onRename={renameArtifact}
                />
              ) : null}
            </>
          ) : roomReady && room && role ? (
            <ArtifactSwitcher
              roomName={room.name}
              artifacts={artifacts}
              current={currentArtifact}
              role={role}
              compact
              onSelect={(id) => {
                selectArtifact(id);
                setMobileTab("stage");
              }}
              onCreate={async (title) => {
                const created = await createArtifact(title);
                setMobileTab("stage");
                return created;
              }}
              onRename={renameArtifact}
            />
          ) : (
            <h1 className="topbar__title">
              <span className="hi-title">
                <span className="hi-title__text">{room ? room.name : "房间"}</span>
              </span>
            </h1>
          )}
        </div>

        {room && !revoked ? (
          <div className="topbar__actions">
            {roomReady && selectedId ? (
              <ArtifactPresenceBridge
                roomId={room.id}
                artifactId={selectedId}
                maxVisible={isDesktop ? 5 : 3}
                myUserId={me.id}
              />
            ) : null}

            {isDesktop && roomReady ? (
              <>
                {selectedId ? (
                  <button
                    type="button"
                    className={`topbar__toggle-btn${showVersions ? " is-active" : ""}`}
                    aria-pressed={showVersions}
                    onClick={() => setShowVersions((prev) => !prev)}
                  >
                    版本
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`topbar__toggle-btn${showChat ? " is-active" : ""}`}
                  aria-pressed={showChat}
                  onClick={() => setShowChat((prev) => !prev)}
                >
                  聊天
                </button>
              </>
            ) : null}

            {role && role !== "viewer" ? (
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

      {!isDesktop && roomReady ? (
        <nav className="mobile-tabs" role="tablist" aria-label="房间视图">
          <button
            type="button"
            role="tab"
            className={`mobile-tabs__btn${mobileTab === "stage" ? " is-active" : ""}`}
            aria-selected={mobileTab === "stage"}
            onClick={() => setMobileTab("stage")}
          >
            舞台
          </button>
          <button
            type="button"
            role="tab"
            className={`mobile-tabs__btn${mobileTab === "chat" ? " is-active" : ""}`}
            aria-selected={mobileTab === "chat"}
            onClick={() => setMobileTab("chat")}
          >
            <span>聊天</span>
            {(chatUnreadMobile || streamingAiMessage !== null) && mobileTab !== "chat" ? (
              <span className="mobile-tabs__dot" aria-label="有新动态" />
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            className={`mobile-tabs__btn${mobileTab === "versions" ? " is-active" : ""}`}
            aria-selected={mobileTab === "versions"}
            onClick={() => setMobileTab("versions")}
          >
            版本
          </button>
        </nav>
      ) : null}
    </div>
  );

  const stageNode =
    roomReady && room && role ? (
      selectedId ? (
        <Stage
          roomId={room.id}
          role={role}
          me={me}
          artifactId={selectedId}
          auto={auto}
          autoPreview={autoPreview}
          autoNoChangeNotice={autoNoChangeNotice}
          messages={messages}
          onDraftModeChange={setInDraftMode}
          onLocateSourceMessages={handleLocateSourceMessages}
        />
      ) : (
        <EmptyStage
          role={role}
          auto={auto}
          autoPreview={autoPreview}
          autoNoChangeNotice={autoNoChangeNotice}
          messages={messages}
          loading={artifactsLoading}
          error={artifactsError}
          onRetry={() => void reloadArtifacts()}
          onCreate={createArtifact}
        />
      )
    ) : null;

  const chatVisible = isDesktop ? showChat : mobileTab === "chat";
  const chatNode =
    roomReady && room && role ? (
      <section className="workbench-chat" aria-label="房间聊天" hidden={!chatVisible}>
        {chatVisible && (
          <>
            {banners}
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
              auto={auto}
              failedAutoMessageIds={failedAutoMessageIds}
              highlightRequest={highlightRequest}
              scrollRef={timelineScrollRef}
              isNearBottomRef={isNearBottomRef}
              onLoadOlder={loadOlderMessages}
              onRetryPending={(cid) => void retryPendingMessage(cid)}
              onRetryAi={handleRetryAi}
              onOpenInvites={openInvites}
              onOpenArtifactVersion={handleOpenArtifactVersion}
              onUndoArtifactVersion={handleUndoArtifactVersion}
            />
          </>
        )}
        <Composer
          roomId={room.id}
          me={me}
          role={role}
          skills={skills}
          isDesktop={isDesktop}
          visible={chatVisible}
          streamingAiMessage={streamingAiMessage}
          stoppingId={stoppingId}
          onStopAi={stopAi}
          onSend={sendMessage}
          onFocusInput={handleFocusInput}
        />
      </section>
    ) : null;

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
          ) : isDesktop ? (
            <div className="workbench-body">
              {selectedId && showVersions ? (
                <div className="workbench-rail">
                  <VersionRail roomId={room.id} artifactId={selectedId} role={role} me={me} />
                </div>
              ) : null}
              <div className="workbench-stage">
                {!showChat ? banners : null}
                {stageNode}
              </div>
              {chatNode}
            </div>
          ) : (
            <div className="workbench-mobile">
              {mobileTab === "stage" ? (
                <div className="workbench-stage workbench-stage--mobile">
                  {banners}
                  {stageNode}
                  {!inDraftMode && recentChat.length > 0 ? (
                    <button
                      type="button"
                      className="mobile-chat-ticker"
                      aria-label="查看最新聊天消息"
                      onClick={() => setMobileTab("chat")}
                    >
                      <span className="mobile-chat-ticker__lines">
                        {recentChat.map((msg) => {
                          const who =
                            msg.kind === "ai"
                              ? "AI"
                              : msg.kind === "system"
                                ? "动态"
                                : (msg.author?.name ?? "成员");
                          const imageCount = msg.attachments.length;
                          const imagePreview = imageCount > 1 ? `[${imageCount} 张图片]` : "[图片]";
                          const preview =
                            msg.text.trim() ||
                            (imageCount > 0 ? imagePreview : "") ||
                            (msg.kind === "ai" && msg.status === "streaming"
                              ? "正在回复…"
                              : "");
                          return (
                            <span key={msg.id} className="mobile-chat-ticker__line">
                              <strong>{who}</strong>：{preview}
                            </span>
                          );
                        })}
                      </span>
                      <span className="mobile-chat-ticker__hint">聊 ▸</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
              {mobileTab === "versions" &&
                (selectedId ? (
                  <div className="workbench-versions-mobile">
                    <VersionRail
                      roomId={room.id}
                      artifactId={selectedId}
                      role={role}
                      me={me}
                      onOpenStage={() => setMobileTab("stage")}
                    />
                  </div>
                ) : (
                  <div className="workbench-versions-empty">
                    <p className="loading-line">
                      这个房间还没有作品，请先在「舞台」新建空白作品。
                    </p>
                  </div>
                ))}
              {chatNode}
            </div>
          )}
        </div>

        {roomReady && room && role ? (
          <RoomPanel
            open={panelOpen}
            initialTab={panelTab}
            isDesktop={isDesktop}
            room={room}
            auto={auto}
            myUserId={me.id}
            myRole={role}
            members={members}
            onClose={() => setPanelOpen(false)}
            onRenameRoom={renameRoom}
            onSetAutoOrganize={setAutoOrganize}
            onChangeMemberRole={changeMemberRole}
            onRemoveMember={removeMember}
            onLeaveRoom={leaveRoom}
          />
        ) : null}
      </div>
    </div>
  );
}
