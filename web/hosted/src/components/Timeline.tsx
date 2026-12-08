import type { ReactNode } from "react";
import { HostedThreadMessages } from "./HostedThread";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { isApiError, type Message, type PendingMessage, type Role, type VersionReference, type RoomAuto, type Skill } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { formatDividerTime, isSameDay } from "../lib/time";
import type { UndoAutoResult } from "../state/useRoom";
import type { ConfirmationMeta } from "../state/useConfirmations";
import { AiMessageBlock } from "./AiMessageBlock";
import { AutoSummaryEventCard, deriveAutoChatState, extractAutoMessageMeta } from "./AutoChatWidgets";
import { ImageLightbox } from "./ImageLightbox";
import type { MessageActionKind } from "./MessageActionBubble";
import type { AttachmentLike } from "./MessageAttachments";
import { PendingMessageRow, UserMessageRow, type OpenImageHandler } from "./MessageBubble";
import { ReplyBranchPicker, type ModelReplyAction } from "./ModelReplyControls";



type TimelineProps = {
  artifacts?: { cards: ReadonlyMap<string, { content: ReactNode; direct: boolean }>; status: ReactNode };
  roomId: string;
  ownerId: string;
  myUserId: string;
  myRole: Role;
  messages: Message[];
  pendingMessages: PendingMessage[];
  skills: Skill[];
  hasMore: boolean;
  loadingMore: boolean;
  hasStreamingAi?: boolean;
  stoppingIds?: ReadonlySet<string>;
  scrollRef: RefObject<HTMLDivElement | null>;
  isNearBottomRef: RefObject<boolean>;
  onLoadOlder: () => Promise<boolean>;
  onRetryPending: (clientId: string) => void;
  onRetryAi: (messageId: string) => Promise<void>;
  onStopAi?: (messageId: string) => Promise<void>;
  onApproveAi?: (messageId: string) => Promise<void>;
  onOpenInvites?: () => void;
  privateChat?: boolean;
  compactFeed?: boolean;
  modelDialogue?: boolean;
  branchRevision?: number;
  onEditQuestion?: (message: Message, text: string, clientId: string, parentId: string | null) => Promise<void>;
  onSelectQuestion?: (id: string) => Promise<void>;
  onReplyAction?: (message: Message, action: ModelReplyAction) => Promise<void>;
  /** 房间里所有已被确认为结论的消息及其确认元数据。 */
  confirmations?: ReadonlyMap<string, ConfirmationMeta>;
  /** 房间里所有已被确认为结论的消息（兼容旧入参）。 */
  confirmedIds?: ReadonlySet<string>;
  /** 其中刚落下章的那几条，用来播放盖章的动效。 */
  freshConfirmed?: ReadonlySet<string>;
  auto?: RoomAuto;
  failedAutoMessageIds?: ReadonlySet<string>;
  onDiscussWork?: (version: VersionReference) => void;
  onOpenWork?: (workId: string) => void;
  onUndoAuto?: (versionId: string) => Promise<UndoAutoResult>;
  /** 正在揭下章的消息，用来播放揭章动效。 */
  peelingConfirmed?: ReadonlyMap<string, ConfirmationMeta>;
  onAction?: (message: Message, action: MessageActionKind) => void;
};

const FIVE_MINUTES = 5 * 60 * 1000;
const THREE_MINUTES = 3 * 60 * 1000;
const NEAR_BOTTOM_PX = 80;

function shouldShowDivider(curr: Message, prev: Message | null): boolean {
  if (!prev) return true;
  const currDate = new Date(curr.createdAt);
  const prevDate = new Date(prev.createdAt);
  if (Number.isNaN(currDate.getTime()) || Number.isNaN(prevDate.getTime())) return false;
  if (!isSameDay(currDate, prevDate)) return true;
  return currDate.getTime() - prevDate.getTime() >= FIVE_MINUTES;
}

function shouldGroupWithPrev(curr: Message, prev: Message | null, hasDivider: boolean): boolean {
  if (hasDivider || !prev) return false;
  if (curr.kind !== "user" || prev.kind !== "user") return false;
  if (!curr.author?.id || curr.author.id !== prev.author?.id) return false;
  const diff = new Date(curr.createdAt).getTime() - new Date(prev.createdAt).getTime();
  return diff >= 0 && diff < THREE_MINUTES;
}

function QuestionActions({ message, head, edit, select }: {
  message: Message;
  head: string | null;
  edit?: TimelineProps["onEditQuestion"];
  select: NonNullable<TimelineProps["onSelectQuestion"]>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ text: string; clientId: string; parentId: string | null } | undefined>(undefined);
  const text = draft?.trim() ?? "";
  async function run(action: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await action();
      setDraft(null);
      request.current = undefined;
    } catch (error) {
      if (isApiError(error) && error.code === "branch_changed") request.current = undefined;
      setError(formatErrorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return <div className="question-actions">
    {draft !== null ? <form onSubmit={event => {
      event.preventDefault();
      if (!edit || pending || !text || text === message.text) return;
      const attempt = request.current?.text === text ? request.current : { text, clientId: generateClientId(), parentId: head };
      request.current = attempt;
      void run(() => edit(message, text, attempt.clientId, attempt.parentId));
    }}>
      <textarea autoFocus aria-label="修改问题" className="input" rows={3} maxLength={4000} disabled={pending} value={draft}
        onChange={event => setDraft(event.target.value)} />
      <div>
        <button type="submit" className="btn btn--primary btn--compact"
          disabled={pending || !text || text === message.text}>保存并重新生成</button>
        <button type="button" className="btn-link btn-link--compact" disabled={pending}
          onClick={() => { setDraft(null); setError(""); request.current = undefined; }}>取消</button>
      </div>
    </form> : <>
      {edit && message.attachments.length === 0 && <button type="button" className="btn-link btn-link--compact"
        disabled={pending} onClick={() => setDraft(message.text)}>修改问题</button>}
      {message.branches && <ReplyBranchPicker name="问题" branches={message.branches} disabled={pending}
        select={id => void run(() => select(id))} />}
    </>}
    {error && <span className="room-create__err" role="alert">{error}</span>}
  </div>;
}

export function Timeline({
  artifacts,
  roomId,
  ownerId,
  myUserId,
  myRole,
  messages,
  pendingMessages,
  skills,
  hasMore,
  loadingMore,
  hasStreamingAi = false,
  stoppingIds,
  scrollRef,
  isNearBottomRef,
  onLoadOlder,
  onRetryPending,
  onRetryAi,
  onStopAi,
  onApproveAi,
  onOpenInvites,
  privateChat = false,
  compactFeed = false,
  modelDialogue = false,
  branchRevision,
  onReplyAction,
  onEditQuestion,
  onSelectQuestion,
  confirmations,
  confirmedIds,
  freshConfirmed,
  auto,
  failedAutoMessageIds,
  onOpenWork,
  onDiscussWork,
  onUndoAuto,
  peelingConfirmed,
  onAction,
}: TimelineProps) {
  const [showNewPill, setShowNewPill] = useState(false);
  const [activeMenuId, setActiveMenuId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ images: AttachmentLike[]; index: number } | null>(null);
  const lightboxTriggerRef = useRef<HTMLButtonElement | null>(null);

  const handleOpenImage = useCallback<OpenImageHandler>((images, index, trigger) => {
    lightboxTriggerRef.current = trigger;
    setLightbox({ images, index });
  }, []);

  const handleCloseLightbox = useCallback(() => {
    setLightbox(null);
    const trigger = lightboxTriggerRef.current;
    lightboxTriggerRef.current = null;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
  }, []);
  const prevRoomIdRef = useRef<string | null>(null);
  const prevLastKeyRef = useRef<string | null>(null);
  const prependingHeightRef = useRef<number | null>(null);
  const loadingOlderLockRef = useRef(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const branchAnchor = useRef<{ id: string; top: number; revision?: number; restoreFocus: boolean } | null>(null);

  function holdBranchPosition(message: Message) {
    const prompt = message.replyTo && document.getElementById(`message-${message.replyTo}`);
    if (!prompt || !message.replyTo) return;
    branchAnchor.current = {
      id: message.replyTo,
      top: prompt.getBoundingClientRect().top,
      revision: branchRevision,
      restoreFocus: Boolean(document.activeElement?.matches(":focus-visible")),
    };
  }

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = "auto") => {
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior });
      isNearBottomRef.current = true;
      setShowNewPill(false);
    },
    [isNearBottomRef, scrollRef],
  );

  // Restore scroll offset when prepending older messages
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && prependingHeightRef.current !== null) {
      const delta = el.scrollHeight - prependingHeightRef.current;
      el.scrollTop += delta;
      prependingHeightRef.current = null;
    }
  }, [messages, scrollRef]);

  // Initial scroll to bottom on room entry, or auto-follow on new/streaming content
  const lastServerMsg = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastPendingMsg =
    pendingMessages.length > 0 ? pendingMessages[pendingMessages.length - 1] : null;
  const lastKey = lastPendingMsg
    ? `p:${lastPendingMsg.clientId}`
    : lastServerMsg
      ? `m:${lastServerMsg.id}:${lastServerMsg.rev}:${lastServerMsg.text.length}`
      : "empty";

  useLayoutEffect(() => {
    const position = branchAnchor.current;
    if (!position || position.revision === branchRevision) return;
    const el = scrollRef.current;
    const prompt = document.getElementById(`message-${position.id}`);
    if (!el || !prompt) return;
    branchAnchor.current = null;
    el.scrollTop += prompt.getBoundingClientRect().top - position.top;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    prevLastKeyRef.current = lastKey;
    if (position.restoreFocus) {
      const reply = messages.find(item => item.kind === "ai" && item.replyTo === position.id);
      if (reply) document.getElementById(`message-${reply.id}`)?.focus({ preventScroll: true });
    }
  }, [branchRevision, isNearBottomRef, lastKey, messages, scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prevRoomIdRef.current !== roomId) {
      prevRoomIdRef.current = roomId;
      prevLastKeyRef.current = lastKey;
      setActiveMenuId(null);
      scrollToBottom("auto");
      return;
    }

    if (prevLastKeyRef.current !== lastKey) {
      const prevWasDifferentMessage =
        prevLastKeyRef.current !== null &&
        prevLastKeyRef.current.split(":")[1] !== lastKey.split(":")[1];
      prevLastKeyRef.current = lastKey;

      if (isNearBottomRef.current) {
        scrollToBottom("auto");
      } else if (prevWasDifferentMessage) {
        setShowNewPill(true);
      }
    }
  }, [isNearBottomRef, lastKey, roomId, scrollRef, scrollToBottom]);

  // Follow both viewport and content growth (lazy projection, markdown and images).
  // The scroll handler owns user intent: reading older content must never snap down.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (isNearBottomRef.current && prependingHeightRef.current === null && !branchAnchor.current) {
        el.scrollTop = el.scrollHeight;
      } else if (el.scrollHeight - el.scrollTop - el.clientHeight > NEAR_BOTTOM_PX) {
        setShowNewPill(true);
      }
    });
    observer.observe(el);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [isNearBottomRef, scrollRef]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_PX;
    isNearBottomRef.current = nearBottom;
    if (nearBottom && showNewPill) {
      setShowNewPill(false);
    }

    if (el.scrollTop <= 48 && hasMore && !loadingMore && !loadingOlderLockRef.current) {
      loadingOlderLockRef.current = true;
      prependingHeightRef.current = el.scrollHeight;
      void onLoadOlder().finally(() => {
        loadingOlderLockRef.current = false;
      });
    }
  }, [hasMore, isNearBottomRef, loadingMore, onLoadOlder, scrollRef, showNewPill]);

  const hasConversation =
    pendingMessages.length > 0 || messages.some((m) => m.kind === "user" || m.kind === "ai");
  const showEmptyRoomHint = !hasMore && !hasConversation;

  const { autoMarkByMessageId, undoneWorkIds, supersededWorkIds } = useMemo(
    () => (privateChat ? { autoMarkByMessageId: new Map(), undoneWorkIds: new Set<string>(), supersededWorkIds: new Set<string>() } : deriveAutoChatState(messages, auto, failedAutoMessageIds)),
    [auto, failedAutoMessageIds, messages, privateChat],
  );

  const renderMessage = (msg: Message, idx: number) => {
    const prev = idx > 0 ? messages[idx - 1]! : null;
    const showDivider = shouldShowDivider(msg, prev);
    const grouped = shouldGroupWithPrev(msg, prev, showDivider);
    const confirmMeta = msg.kind === "user" ? confirmations?.get(msg.id) : undefined;
    const confirmed = msg.kind === "user"
      && (Boolean(confirmMeta) || Boolean(confirmedIds?.has(msg.id)));
    const stampFresh = Boolean(freshConfirmed?.has(msg.id));
    const peeling = msg.kind === "user" && Boolean(peelingConfirmed?.has(msg.id));
    const canAct = Boolean(onAction && myRole !== "viewer" && msg.kind === "user");

    return (
      <div key={msg.id} id={`message-${msg.id}`} tabIndex={-1}>
        {showDivider ? (
          <div className="time-divider">{formatDividerTime(msg.createdAt)}</div>
        ) : null}

        {msg.kind === "system" ? (
          msg.event === "work.auto" ? (
            <AutoSummaryEventCard
              message={msg}
              myRole={myRole}
              undoneExternal={Boolean(
                extractAutoMessageMeta(msg).workId &&
                undoneWorkIds.has(extractAutoMessageMeta(msg).workId!),
              )}
              superseded={Boolean(
                extractAutoMessageMeta(msg).workId &&
                supersededWorkIds.has(extractAutoMessageMeta(msg).workId!),
              )}
              onOpenWork={onOpenWork}
              onUndoAuto={onUndoAuto}
            />
          ) : msg.event === "work.submitted" && msg.replyTo && onOpenWork ? (
            <article className="auto-event-card candidate-card" aria-label="作品候选">
              {msg.data?.title ? <><span>{msg.author?.name ?? "成员"} 分享了候选</span><strong>{msg.data.title}</strong></> : <strong>{msg.text}</strong>}
              <div className="auto-event-card__actions">
                <button type="button" className="auto-event-card__btn" onClick={() => onOpenWork(msg.replyTo!)}>查看此版</button>
                {onDiscussWork && myRole !== "viewer" && <button type="button" className="auto-event-card__btn auto-event-card__btn--quiet"
                  onClick={() => onDiscussWork({ id: msg.replyTo!, title: msg.data?.title ?? msg.text })}>讨论此版</button>}
              </div>
            </article>
          ) : <div className="system-event">{msg.text}</div>
        ) : msg.kind === "ai" ? (
          <AiMessageBlock
            message={msg}
            artifact={artifacts?.cards.get(msg.id)}
            skills={skills}
            canRetry={myRole !== "viewer" && (myRole === "owner" || msg.author?.id === myUserId)}
            canStop={myRole !== "viewer" && (myRole === "owner" || msg.author?.id === myUserId)}
            isStopping={Boolean(stoppingIds?.has(msg.id))}
            onStop={onStopAi}
            hasStreamingAi={hasStreamingAi}
            onRetry={async id => {
              if (modelDialogue) holdBranchPosition(msg);
              await onRetryAi(id);
            }}
            onApprove={myRole === "viewer" ? undefined : onApproveAi}
            privateChat={privateChat}
            modelDialogue={modelDialogue}
            onReplyAction={onReplyAction && (async action => {
              if (action.type !== "feedback") holdBranchPosition(msg);
              try {
                await onReplyAction(msg, action);
              } catch (error) {
                branchAnchor.current = null;
                throw error;
              }
            })}
          />
        ) : (<>
          <UserMessageRow
            message={privateChat ? { ...msg, askAi: false } : msg}
            isSelf={!compactFeed && msg.author?.id === myUserId}
            isOwnerAuthor={!privateChat && msg.author?.id === ownerId}
            grouped={grouped}
            skills={skills}
            confirmed={confirmed}
            confirmMeta={confirmMeta ?? peelingConfirmed?.get(msg.id)}
            stampFresh={stampFresh}
            autoMark={privateChat ? undefined : autoMarkByMessageId.get(msg.id)}
            onOpenWork={onOpenWork}
            peeling={peeling}
            canAct={canAct}
            menuOpen={activeMenuId === msg.id}
            onMenuOpenChange={(next) => setActiveMenuId((cur) => (next ? msg.id : cur === msg.id ? null : cur))}
            onAction={onAction}
            onOpenImage={handleOpenImage}
          />
          {msg.data?.workVersionId && onOpenWork && <button type="button" className="btn-link btn-link--compact"
            onClick={() => onOpenWork(msg.data!.workVersionId!)}>查看引用的作品版本</button>}
          {modelDialogue && msg.author?.id === myUserId && onSelectQuestion && (onEditQuestion || msg.branches) && (
            <QuestionActions message={msg} head={messages.at(-1)?.id ?? null}
              edit={onEditQuestion && (async (...args) => {
                holdBranchPosition(msg);
                try { await onEditQuestion(...args); }
                catch (error) { branchAnchor.current = null; throw error; }
              })}
              select={async id => {
                holdBranchPosition(msg);
                try { await onSelectQuestion(id); }
                catch (error) { branchAnchor.current = null; throw error; }
              }} />
          )}
        </>)}
      </div>
    );
  };

  return (
    <div className="timeline-shell">
      <div
        ref={scrollRef}
        className="timeline"
        onScroll={handleScroll}
        role="log"
        tabIndex={-1}
        aria-label={privateChat ? "对话消息" : "房间消息"}
      >
        <div className="timeline__inner" ref={contentRef}>
          {loadingMore ? (
            <p className="timeline__older-status">加载更早的消息…</p>
          ) : hasMore ? (
            <div className="timeline__older-wrap">
              <button
                type="button"
                className="btn-link btn-link--compact"
                onClick={() => {
                  const el = scrollRef.current;
                  if (el) prependingHeightRef.current = el.scrollHeight;
                  void onLoadOlder();
                }}
              >
                加载更早的消息
              </button>
            </div>
          ) : null}

          {privateChat ? <HostedThreadMessages messages={messages}>{renderMessage}</HostedThreadMessages>
            : messages.map((message, index) => renderMessage(message, index))}

          {pendingMessages.map((pending) => (
            <PendingMessageRow
              key={pending.clientId}
              pending={privateChat ? { ...pending, askAi: false } : pending}
              skills={skills}
              onRetry={onRetryPending}
            />
          ))}

          {artifacts && [...artifacts.cards].filter(([id]) => !messages.some(message => message.id === id))
            .map(([id, artifact]) => <div key={id}>{artifact.content}</div>)}
          {artifacts?.status}

          {showEmptyRoomHint && !artifacts?.cards.size ? (
            <div className="empty-room">
              <p className="empty-room__line">{privateChat ? "从一个问题开始，也可以贴上想一起完善的想法。" : "房间建好了，还没有人说话。"}</p>
              {privateChat && <p className="empty-room__line">这里的对话仅自己可见；需要共创时，进入共享房间并 @CoCraft AI。</p>}
              {!privateChat && myRole !== "viewer" ? (
                <p className="empty-room__line">
                  先把邀请链接发给要一起商量的人。
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={onOpenInvites}
                  >
                    邀请
                  </button>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {showNewPill ? (
        <button
          type="button"
          className="new-msg-pill"
          onClick={() => { scrollToBottom("smooth"); scrollRef.current?.focus({ preventScroll: true }); }}
        >
          回到最新消息 ↓
        </button>
      ) : null}

      {lightbox ? (
        <ImageLightbox
          images={lightbox.images}
          index={lightbox.index}
          onChangeIndex={(nextIndex) =>
            setLightbox((prev) => (prev ? { ...prev, index: nextIndex } : null))
          }
          onClose={handleCloseLightbox}
        />
      ) : null}
    </div>
  );
}
