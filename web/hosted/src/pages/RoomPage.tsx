import { HostedThreadRuntime } from "../components/HostedThread";
import { useImageCreation } from "../components/ImageCreation";
import type { VersionReference } from "../api/types";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Message, RoomWork } from "../api/types";
import { Composer } from "../components/Composer";
import type { MessageActionKind } from "../components/MessageActionBubble";
import type { ModelReplyAction } from "../components/ModelReplyControls";
import type { RoomSurface } from "../components/RoomContent";
import { RoomStudio } from "../components/RoomStudio";
import { RoomPanel } from "../components/RoomPanel";
import { Timeline } from "../components/Timeline";
import { TaskMemoryControl } from "../components/TaskMemoryControl";
import { clearHomeDraft, peekHomeDraft } from "../lib/homeDraft";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import { useConfirmations } from "../state/useConfirmations";
import { useApp } from "../state/AppContext";
import { useRoom } from "../state/useRoom";

type RoomPageProps = {
  roomId: string;
  isDesktop: boolean;
  studio?: boolean;
  modelDialogue?: boolean;
  onOpenRoomDrawer?: () => void;
  roomDrawerOpen?: boolean;
  roomDrawerTriggerRef?: RefObject<HTMLButtonElement | null>;
  taskId?: string;
  initialPrompt?: string;
};

export function RoomPage({
  roomId,
  isDesktop,
  studio = false,
  modelDialogue = false,
  onOpenRoomDrawer,
  roomDrawerOpen = false,
  roomDrawerTriggerRef,
  taskId,
  initialPrompt,
}: RoomPageProps) {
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
    auto,
    autoPreview,
    autoNoChangeNotice,
    autoFailedNotice,
    failedAutoMessageIds,
    lastAutoDone,
    members,
    messages,
    contentRevision,
    liveEdits,
    pendingMessages,
    hasMore,
    loadingMore,
    revoked,
    connectionStatus,
    stoppingIds,
    stopError,
    streamingAiMessages,
    runApi,
    activeRuns,
    editQuestion,
    reload,
    loadOlderMessages,
    sendMessage,
    retryPendingMessage,
    stopAi,
    retryAi,
    branchRevision,
    selectReply,
    rateReply,
    approveAiProposal,
    renameRoom,
    setAutoEnabled,
    undoAutoVersion,
    updateRoomConcurrency,
    changeMemberRole,
    removeMember,
    leaveRoom,
  } = useRoom(roomId);

  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"members" | "invites">("members");
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [quotedVersion, setQuotedVersion] = useState<VersionReference>();
  const [surface, setSurface] = useState<RoomSurface>(taskId ? { view: "task", id: taskId } : null);
  const [workReference, setWorkReference] = useState<Pick<RoomWork, "id" | "title">>();
  const [confirmationStatus, setConfirmationStatus] = useState("");
  const [confirmationError, setConfirmationError] = useState("");

  // 哪些消息已经被确认为结论：气泡下方盖「已确认」的小印戳。个人对话没有聊天笔记，不读。
  const handleConfirmationsError = useCallback((error: unknown) => setRetryNotice(formatErrorMessage(error)), []);
  const {
    confirmed: confirmedIds,
    confirmations,
    fresh: freshConfirmed,
    peeling: peelingConfirmed,
    markConfirmed,
    markUnconfirmed,
    restoreConfirmed,
  } = useConfirmations(
    room && !room.privateChat ? room.id : null,
    contentRevision,
    handleConfirmationsError,
  );

  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);

  useEffect(() => {
    setPanelOpen(false);
    setRetryNotice(null);
  }, [roomId]);

  // 拖文件到页面非输入区松手时，阻止浏览器打开文件离开房间，也不误触发上传。
  useEffect(() => {
    const preventFileNav = (event: DragEvent) => {
      if (event.defaultPrevented) return;
      if (!event.dataTransfer || !Array.from(event.dataTransfer.types).includes("Files")) return;
      event.preventDefault();
      if (event.type === "dragover") {
        event.dataTransfer.dropEffect = "none";
      }
    };
    window.addEventListener("dragover", preventFileNav);
    window.addEventListener("drop", preventFileNav);
    return () => {
      window.removeEventListener("dragover", preventFileNav);
      window.removeEventListener("drop", preventFileNav);
    };
  }, []);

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

  async function replyAction(message: Message, action: ModelReplyAction) {
    if (action.type === "select") return selectReply(action.id);
    if (action.type === "feedback") return rateReply(message.id, action.vote);
    const error = await retryAi(message.id, "regenerate");
    if (error) throw error;
  }

  const openInvites = useCallback(() => {
    setPanelTab("invites");
    setPanelOpen(true);
  }, []);

  function openSource(id: string) {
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

  async function messageAction(message: Message, action: MessageActionKind) {
    if (action === "start") {
      const through = messages.filter(row => row.seq >= message.seq && !row.purpose
        && (row.kind === "user" || (row.kind === "ai" && ["done", "stopped"].includes(row.status ?? ""))))
        .sort((a, b) => b.seq - a.seq)[0];
      setSurface({ view: "start", sourceId: message.id, discussionThroughId: through?.id, text: "" });
      return;
    }
    if (action === "unconfirm") {
      setConfirmationError("");
      setConfirmationStatus("");
      const previous = markUnconfirmed(message.id);
      try {
        await api.unconfirm(roomId, message.id);
        setConfirmationStatus("已取消确认。");
      } catch (error) {
        if (previous) restoreConfirmed(previous);
        setConfirmationError(formatErrorMessage(error));
      }
      return;
    }
    setConfirmationError("");
    setConfirmationStatus("");
    try {
      await api.confirm(roomId, message.id);
      setConfirmationStatus("已加入聊天笔记的已确认事项。");
      // 章当场落下并播放动效，不等聊天笔记重读。
      markConfirmed(message.id, { confirmedBy: me?.name, confirmedAt: new Date().toISOString() });
    } catch (error) {
      setConfirmationError(formatErrorMessage(error));
    }
  }

  const privateChat = Boolean(room?.privateChat);

  // 首页输入的想法在对话就绪后发出一次；失败时原文回到输入框，错误可见。
  const homeDraftSent = useRef(false);
  const [restoredDraft, setRestoredDraft] = useState<string>();
  useEffect(() => {
    if (homeDraftSent.current || loading || revoked || !privateChat || !role || role === "viewer") return;
    const draft = peekHomeDraft(roomId);
    if (!draft) return;
    homeDraftSent.current = true;
    void sendMessage(draft.text, true, null, draft.reasoningEffort).then(result => {
      clearHomeDraft(roomId);
      if (result.ok || result.networkError) return;
      setRestoredDraft(draft.text);
      setRetryNotice(formatErrorMessage(result.error));
    });
  }, [loading, privateChat, revoked, role, roomId, sendMessage]);

  const image = useImageCreation({ enabled: privateChat && runApi && role !== "viewer" && !revoked,
    sessionId: roomId, activeRuns, baseId: null });
  if (!me) return null;
  const studioRoom = studio && !privateChat;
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

  const chatContent = room && role ? <div className={modelDialogue ? "room-chat-layer model-dialogue" : "room-chat-layer"}>
      {privateChat && runApi && <TaskMemoryControl key={room.id} sessionId={room.id} />}
      {image.configStatus}
      {stopError && <p className="status-banner status-banner--warn" role="alert">{stopError}</p>}
      {connectionStatus === "reconnecting" ? (
        <div className="status-banner status-banner--warn" role="status">
          连接断开了，正在重连…
        </div>
      ) : connectionStatus === "reconnected" ? (
        <div className="status-banner status-banner--ok" role="status">
          已重新连接
        </div>
      ) : null}

      {globalQuotaBannerVisible && (!privateChat || me.model.source !== "own") ? (
        <div className="status-banner status-banner--warn status-banner--dismissible" role="status">
          <span>今天全站的共享 AI 额度用完了，明天恢复。</span>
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

      <span className="sr-only" role="status">{confirmationStatus}</span>
      {confirmationError ? (
        <div className="status-banner status-banner--warn status-banner--dismissible" role="alert">
          <span>{confirmationError}</span>
          <button
            type="button"
            className="status-banner__close"
            aria-label="关闭确认提示"
            onClick={() => setConfirmationError("")}
          >
            ×
          </button>
        </div>
      ) : null}
      <Timeline
        artifacts={image.artifacts}
        roomId={room.id}
        ownerId={room.ownerId}
        myUserId={me.id}
        myRole={role}
        messages={messages}
        pendingMessages={pendingMessages}
        skills={skills}
        hasMore={hasMore}
        loadingMore={loadingMore}
        hasStreamingAi={privateChat && streamingAiMessages.length > 0}
        stoppingIds={stoppingIds}
        scrollRef={timelineScrollRef}
        isNearBottomRef={isNearBottomRef}
        onLoadOlder={loadOlderMessages}
        onRetryPending={(cid) => void retryPendingMessage(cid)}
        onRetryAi={handleRetryAi}
        onStopAi={stopAi}
        onApproveAi={privateChat ? undefined : approveAiProposal}
        onOpenInvites={openInvites}
        privateChat={privateChat}
        compactFeed={studioRoom}
        modelDialogue={modelDialogue}
        branchRevision={branchRevision}
        onReplyAction={modelDialogue ? replyAction : undefined}
        onEditQuestion={runApi ? editQuestion : undefined}
        onSelectQuestion={id => selectReply(id, "question")}
        confirmations={confirmations}
        confirmedIds={confirmedIds}
        freshConfirmed={freshConfirmed}
        auto={privateChat ? undefined : auto}
        failedAutoMessageIds={privateChat ? undefined : failedAutoMessageIds}
        onDiscussWork={privateChat ? undefined : setQuotedVersion}
        onOpenWork={privateChat ? undefined : (workId) => setSurface({ view: "work", id: workId })}
        onUndoAuto={privateChat ? undefined : undoAutoVersion}
        peelingConfirmed={peelingConfirmed}
        onAction={privateChat ? undefined : (message, action) => void messageAction(message, action)}
      />

      <Composer
        key={restoredDraft ?? "composer"}
        me={me}
        role={role}
        skills={skills}
        isDesktop={isDesktop}
        roomId={room.id}
        privateChat={privateChat}
        modelDialogue={modelDialogue}
        initialText={restoredDraft ?? initialPrompt}
        image={privateChat ? image : undefined}
        streamingAiMessages={streamingAiMessages}
        aiConcurrency={room.aiConcurrency}
        runApi={runApi}
        activeRuns={activeRuns}
        workReference={workReference && { title: workReference.title, onRemove: () => setWorkReference(undefined) }}
        stoppingIds={stoppingIds}
        onStopAi={stopAi}
        quotedVersion={quotedVersion}
        onClearQuote={() => setQuotedVersion(undefined)}
        onSend={async (text, askAi, skill, effort, attachments) => {
          const result = await sendMessage(text, askAi, skill, effort, attachments, workReference?.id, quotedVersion?.id);
          if (result.ok || result.networkError) {
            if (quotedVersion) setQuotedVersion(current => current === quotedVersion ? undefined : current);
            if (workReference) setWorkReference(value => value === workReference ? undefined : value);
            if (initialPrompt && window.location.pathname === `/chats/${encodeURIComponent(roomId)}`) {
              navigate(window.location.pathname, { replace: true });
            }
          }
          return result;
        }}
        onFocusInput={handleFocusInput}
      />
  </div> : null;
  const chat = privateChat ? <HostedThreadRuntime key={roomId} messages={messages}>{chatContent}</HostedThreadRuntime> : chatContent;

  return (
    <div className={`room-page${isDesktop ? "" : " room-page--mobile"}${studioRoom ? " room-page--studio" : ""}`}>
      <header className="topbar topbar--room">
        <div className="topbar__left">
          {!isDesktop ? (
            <>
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
              {onOpenRoomDrawer ? (
                <button
                  ref={roomDrawerTriggerRef}
                  type="button"
                  className="icon-btn topbar__drawer-btn"
                  aria-label="打开房间列表"
                  aria-expanded={roomDrawerOpen}
                  aria-controls="mobile-room-drawer"
                  onClick={onOpenRoomDrawer}
                >
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M3.5 5.5h13M3.5 10h13M3.5 14.5h9.5"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              ) : null}
            </>
          ) : null}
          <h1 className={`topbar__title${studioRoom ? " studio-room-title" : ""}`}>{personalTitle || room?.name || "房间"}</h1>
        </div>

        {room && !revoked && privateChat && !isDesktop ? <button type="button" className="btn btn--ghost btn--compact"
          onClick={() => navigate("/settings")}>设置</button> : room && !revoked && !privateChat ? (
          <div className="topbar__actions">
            {studioRoom && <button type="button" className="btn btn--ghost btn--compact"
              onClick={() => navigate("/settings")}>设置</button>}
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
            {studioRoom ? <RoomStudio roomId={room.id} roomName={room.name} liveEdits={liveEdits} me={me} skills={skills} isDesktop={isDesktop}
              connected={connectionStatus !== "reconnecting"} canWrite={role !== "viewer"} revision={contentRevision}
              isOwner={role === "owner"} activeRuns={activeRuns}
              auto={auto} autoPreview={autoPreview} autoNoChangeNotice={autoNoChangeNotice} autoFailedNotice={autoFailedNotice}
              lastAutoDone={lastAutoDone} messages={messages}
              surface={surface} open={setSurface} onSource={openSource} onUnconfirmed={id => { markUnconfirmed(id); }} onChatVisible={handleFocusInput}
              onReferenceWork={setWorkReference} onUndoAuto={undoAutoVersion} chat={chat} />
              : chat}
          </div>

          {!privateChat && <RoomPanel
            open={panelOpen}
            initialTab={panelTab}
            isDesktop={isDesktop && !studioRoom}
            room={room}
            auto={auto}
            myUserId={me.id}
            myRole={role}
            members={members}
            onClose={() => setPanelOpen(false)}
            onRenameRoom={renameRoom}
            onSetAuto={setAutoEnabled}
            onUpdateConcurrency={updateRoomConcurrency}
            onChangeMemberRole={changeMemberRole}
            onRemoveMember={removeMember}
            onLeaveRoom={leaveRoom}
          />}
        </div>
      )}
    </div>
  );
}
