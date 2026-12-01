import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Message, PendingMessage, Role, RoomAutoState, Skill } from "../api/types";
import { Ink } from "../ink";
import { formatDividerTime, isSameDay } from "../lib/time";
import type { UndoResult } from "../stage";
import { AiMessageBlock } from "./AiMessageBlock";
import { Avatar } from "./Avatar";
import { ImageLightbox } from "./ImageLightbox";
import type { AttachmentLike } from "./MessageAttachments";
import { PendingMessageRow, UserMessageRow, type MessageAutoMark } from "./MessageBubble";
import { Stamp, Tape } from "./PaperProps";

export type HighlightRequest = {
  ids: string[];
  nonce: number;
};

type TimelineProps = {
  roomId: string;
  ownerId: string;
  myUserId: string;
  myRole: Role;
  messages: Message[];
  pendingMessages: PendingMessage[];
  skills: Skill[];
  hasMore: boolean;
  loadingMore: boolean;
  hasStreamingAi: boolean;
  auto?: RoomAutoState;
  failedAutoMessageIds?: Set<string>;
  highlightRequest?: HighlightRequest | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  isNearBottomRef: RefObject<boolean>;
  onLoadOlder: () => Promise<boolean>;
  onRetryPending: (clientId: string) => void;
  onRetryAi: (messageId: string) => Promise<void>;
  onOpenInvites: () => void;
  onOpenArtifactVersion?: (artifactId: string, versionN?: number, showChanges?: boolean) => void;
  onUndoArtifactVersion?: (artifactId: string, versionN: number) => Promise<UndoResult>;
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

function ArtifactAutoCard({
  message,
  myRole,
  onOpenArtifactVersion,
  onUndoArtifactVersion,
}: {
  message: Message;
  myRole: Role;
  onOpenArtifactVersion?: (artifactId: string, versionN?: number, showChanges?: boolean) => void;
  onUndoArtifactVersion?: (artifactId: string, versionN: number) => Promise<UndoResult>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undone, setUndone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = message.data ?? {};
  const artifactId = typeof data.artifactId === "string" ? data.artifactId : null;
  const versionN = typeof data.n === "number" ? data.n : undefined;
  const summary = typeof data.summary === "string" ? data.summary : "";
  const created = Boolean(data.created);
  const text =
    message.text.trim() ||
    (created
      ? "AI 根据聊天新建了方案"
      : versionN !== undefined
        ? `AI 根据聊天更新了方案 v${versionN}${summary ? `：${summary}` : ""}`
        : "AI 根据聊天更新了方案");

  const canUndo =
    myRole !== "viewer" &&
    !!artifactId &&
    versionN !== undefined &&
    versionN > 1 &&
    !created &&
    !!onUndoArtifactVersion;

  async function handleConfirmUndo() {
    if (!artifactId || versionN === undefined || !onUndoArtifactVersion || undoing) return;
    setError(null);
    setUndoing(true);
    try {
      const result = await onUndoArtifactVersion(artifactId, versionN);
      if (result.ok) {
        setConfirming(false);
        setUndone(true);
      } else if (result.conflict) {
        setConfirming(false);
      } else {
        setError(result.error);
      }
    } finally {
      setUndoing(false);
    }
  }

  return (
    <div className="artifact-event-card artifact-event-card--auto">
      <div className="artifact-event-card__head">
        <Stamp variant="ai" seed={`auto-card-${message.id}`}>
          AI
        </Stamp>
        <span className="artifact-event-card__text">{text}</span>
      </div>
      {confirming ? (
        <div className="artifact-event-card__confirm">
          <p className="artifact-event-card__confirm-text">
            撤回 v{versionN} 的改动？后续其他人的改动会保留。
          </p>
          <div className="artifact-event-card__actions">
            <button
              type="button"
              className="artifact-event-card__btn artifact-event-card__btn--danger"
              disabled={undoing}
              onClick={() => void handleConfirmUndo()}
            >
              {undoing ? "撤回中…" : "确认撤回"}
            </button>
            <button
              type="button"
              className="artifact-event-card__btn artifact-event-card__btn--quiet"
              disabled={undoing}
              onClick={() => {
                setConfirming(false);
                setError(null);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <div className="artifact-event-card__actions">
          {artifactId && onOpenArtifactVersion ? (
            <button
              type="button"
              className="artifact-event-card__btn"
              onClick={() => onOpenArtifactVersion(artifactId, versionN, true)}
            >
              看改动
            </button>
          ) : null}
          {canUndo && !undone ? (
            <button
              type="button"
              className="artifact-event-card__btn artifact-event-card__btn--danger"
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              撤回
            </button>
          ) : undone ? (
            <span className="artifact-event-card__status" role="status">
              已撤回
            </span>
          ) : null}
        </div>
      )}
      {error ? (
        <p className="artifact-event-card__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Timeline({
  roomId,
  ownerId,
  myUserId,
  myRole,
  messages,
  pendingMessages,
  skills,
  hasMore,
  loadingMore,
  hasStreamingAi,
  auto,
  failedAutoMessageIds,
  highlightRequest,
  scrollRef,
  isNearBottomRef,
  onLoadOlder,
  onRetryPending,
  onRetryAi,
  onOpenInvites,
  onOpenArtifactVersion,
  onUndoArtifactVersion,
}: TimelineProps) {
  const [showNewPill, setShowNewPill] = useState(false);
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>(() => new Set());
  const [lightbox, setLightbox] = useState<{
    images: AttachmentLike[];
    index: number;
  } | null>(null);
  const lightboxTriggerRef = useRef<HTMLButtonElement | null>(null);
  const prevRoomIdRef = useRef<string | null>(null);
  const prevLastKeyRef = useRef<string | null>(null);
  const prependingHeightRef = useRef<number | null>(null);
  const loadingOlderLockRef = useRef(false);
  const handledHighlightNonceRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const messagesRef = useRef(messages);
  const hasMoreRef = useRef(hasMore);
  messagesRef.current = messages;
  hasMoreRef.current = hasMore;

  useEffect(() => {
    setLightbox(null);
    lightboxTriggerRef.current = null;
    setHighlightedIds(new Set());
    handledHighlightNonceRef.current = null;
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, [roomId]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  const handleOpenImage = useCallback(
    (images: AttachmentLike[], index: number, trigger: HTMLButtonElement | null) => {
      lightboxTriggerRef.current = trigger;
      setLightbox({ images, index });
    },
    [],
  );

  const handleCloseLightbox = useCallback(() => {
    setLightbox(null);
    const trigger = lightboxTriggerRef.current;
    lightboxTriggerRef.current = null;
    if (trigger && trigger.isConnected) {
      trigger.focus();
    }
  }, []);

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
      ? `m:${lastServerMsg.id}:${lastServerMsg.rev}:${lastServerMsg.text.length}:${lastServerMsg.reasoning.length}:${lastServerMsg.attachments.length}`
      : "empty";

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prevRoomIdRef.current !== roomId) {
      prevRoomIdRef.current = roomId;
      prevLastKeyRef.current = lastKey;
      const pendingLocate =
        highlightRequest && handledHighlightNonceRef.current !== highlightRequest.nonce;
      if (!pendingLocate) {
        scrollToBottom("auto");
      }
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
  }, [highlightRequest, isNearBottomRef, lastKey, roomId, scrollRef, scrollToBottom]);

  useEffect(() => {
    if (!highlightRequest || highlightRequest.ids.length === 0) return;
    if (handledHighlightNonceRef.current === highlightRequest.nonce) return;
    handledHighlightNonceRef.current = highlightRequest.nonce;

    let cancelled = false;
    const ids = highlightRequest.ids;
    const idSet = new Set(ids);

    const locate = async () => {
      let attempts = 0;
      while (
        !cancelled &&
        !messagesRef.current.some((m) => idSet.has(m.id)) &&
        hasMoreRef.current &&
        attempts < 3
      ) {
        attempts += 1;
        const loaded = await onLoadOlder();
        if (!loaded) break;
      }
      if (cancelled) return;

      window.requestAnimationFrame(() => {
        if (cancelled) return;
        const container = scrollRef.current;
        if (!container) return;
        const firstId = ids.find((id) => messagesRef.current.some((m) => m.id === id)) ?? ids[0];
        const target = Array.from(
          container.querySelectorAll<HTMLElement>("[data-message-id]"),
        ).find((node) => node.dataset.messageId === firstId);
        if (target) {
          isNearBottomRef.current = false;
          const reduceMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          target.scrollIntoView({
            behavior: reduceMotion ? "auto" : "smooth",
            block: "center",
          });
        }
        setHighlightedIds(new Set(ids));
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current);
        }
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedIds(new Set());
        }, 3200);
      });
    };

    void locate();
    return () => {
      cancelled = true;
    };
  }, [highlightRequest, isNearBottomRef, onLoadOlder, scrollRef]);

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

  const organizingMessageIds = useMemo(() => {
    if (!auto || (auto.status !== "pending" && auto.status !== "working")) {
      return new Set<string>();
    }
    return new Set(auto.messageIds);
  }, [auto]);

  const recordedByMessageId = useMemo(() => {
    const map = new Map<string, { artifactId: string; versionN: number }>();
    for (const msg of messages) {
      if (msg.kind !== "system" || msg.event !== "artifact.auto" || !msg.data) continue;
      const artifactId = typeof msg.data.artifactId === "string" ? msg.data.artifactId : null;
      const versionN = typeof msg.data.n === "number" ? msg.data.n : null;
      const ids = Array.isArray(msg.data.messageIds) ? msg.data.messageIds : [];
      if (!artifactId || versionN === null) continue;
      for (const id of ids) {
        if (typeof id === "string" && id.length > 0) {
          map.set(id, { artifactId, versionN });
        }
      }
    }
    return map;
  }, [messages]);

  return (
    <div className="timeline-shell">
      <div
        ref={scrollRef}
        className="timeline"
        onScroll={handleScroll}
        role="log"
        aria-label="房间消息"
      >
        <div className="timeline__inner">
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

          {messages.map((msg, idx) => {
            const prev = idx > 0 ? messages[idx - 1]! : null;
            const showDivider = shouldShowDivider(msg, prev);
            const grouped = shouldGroupWithPrev(msg, prev, showDivider);

            const isSourceHighlighted = highlightedIds.has(msg.id);

            return (
              <div
                key={msg.id}
                data-message-id={msg.id}
                className={isSourceHighlighted ? "timeline-item timeline-item--source-highlight" : "timeline-item"}
              >
                {showDivider ? (
                  <div className="time-divider">
                    <span>{formatDividerTime(msg.createdAt)}</span>
                  </div>
                ) : null}

                {msg.kind === "system" ? (
                  msg.event === "artifact.auto" ? (
                    <ArtifactAutoCard
                      message={msg}
                      myRole={myRole}
                      onOpenArtifactVersion={onOpenArtifactVersion}
                      onUndoArtifactVersion={onUndoArtifactVersion}
                    />
                  ) : msg.event === "artifact.created" ||
                    msg.event === "artifact.version" ||
                    msg.event === "artifact.reverted" ? (
                    (() => {
                      const createdArtifact = msg.data?.artifact as { id?: string } | undefined;
                      const artifactId =
                        typeof msg.data?.artifactId === "string"
                          ? msg.data.artifactId
                          : typeof createdArtifact?.id === "string"
                            ? createdArtifact.id
                            : null;
                      const versionN = typeof msg.data?.n === "number" ? msg.data.n : undefined;
                      const actor =
                        (msg.data?.by as { id?: string; name?: string } | undefined) ?? msg.author;
                      return (
                        <div className="artifact-event-card">
                          {actor?.id && actor?.name ? (
                            <Avatar userId={actor.id} name={actor.name} size="sm" />
                          ) : null}
                          <span className="artifact-event-card__text">{msg.text}</span>
                          {artifactId && onOpenArtifactVersion ? (
                            <button
                              type="button"
                              className="artifact-event-card__btn"
                              onClick={() => onOpenArtifactVersion(artifactId, versionN)}
                            >
                              看
                            </button>
                          ) : null}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="system-event">
                      <span>{msg.text}</span>
                    </div>
                  )
                ) : msg.kind === "ai" ? (
                  <AiMessageBlock
                    message={msg}
                    skills={skills}
                    canRetry={myRole === "owner" || msg.author?.id === myUserId}
                    hasStreamingAi={hasStreamingAi}
                    onRetry={onRetryAi}
                  />
                ) : (
                  (() => {
                    let autoMark: MessageAutoMark | undefined;
                    if (!msg.askAi) {
                      if (organizingMessageIds.has(msg.id)) {
                        autoMark = { kind: "organizing" };
                      } else if (failedAutoMessageIds?.has(msg.id)) {
                        autoMark = { kind: "failed" };
                      } else {
                        const recorded = recordedByMessageId.get(msg.id);
                        if (recorded) {
                          autoMark = {
                            kind: "recorded",
                            artifactId: recorded.artifactId,
                            versionN: recorded.versionN,
                          };
                        }
                      }
                    }
                    return (
                      <UserMessageRow
                        message={msg}
                        isSelf={msg.author?.id === myUserId}
                        isOwnerAuthor={msg.author?.id === ownerId}
                        grouped={grouped}
                        skills={skills}
                        autoMark={autoMark}
                        onOpenImage={handleOpenImage}
                        onOpenArtifactVersion={onOpenArtifactVersion}
                      />
                    );
                  })()
                )}
              </div>
            );
          })}

          {pendingMessages.map((pending) => (
            <PendingMessageRow
              key={pending.clientId}
              pending={pending}
              skills={skills}
              onRetry={onRetryPending}
              onOpenImage={handleOpenImage}
            />
          ))}

          {showEmptyRoomHint ? (
            <div className="empty-room">
              <div className="sticky-note sticky-note--room-empty">
                <Tape position="top" />
                <p className="empty-room__line">房间建好了，还没有人说话。</p>
                {myRole !== "viewer" ? (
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
            </div>
          ) : null}
        </div>
      </div>

      {showNewPill ? (
        <button
          type="button"
          className="new-msg-pill ink-host"
          onClick={() => scrollToBottom("smooth")}
        >
          <Ink seed="new-msg-pill" shape="rect" radius={6} className="ink-frame--ink" />
          <span className="btn__label">有新消息 ↓</span>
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
