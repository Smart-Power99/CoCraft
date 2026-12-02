import { useState } from "react";
import type { Message, Role, RoomAuto } from "../api/types";
import type { UndoAutoResult } from "../state/useRoom";

export type MessageAutoMark =
  | { kind: "summarizing" }
  | { kind: "recorded"; workId: string | null }
  | { kind: "failed" };

export type ExtractedAutoMeta = {
  sourceMessages: string[];
  previousAdoptedId: string | null;
  workId: string | null;
  undone: boolean;
  title: string;
  summary: string;
};

export function extractAutoMessageMeta(message: Message): ExtractedAutoMeta {
  const autoMeta = message.auto;
  const data = message.data ?? {};
  const rawSources = autoMeta?.sourceMessages ?? data.sourceMessages;
  const sourceMessages = Array.isArray(rawSources)
    ? rawSources.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  const previousAdoptedId =
    typeof autoMeta?.previousAdoptedId === "string"
      ? autoMeta.previousAdoptedId
      : typeof data.previousAdoptedId === "string"
        ? data.previousAdoptedId
        : null;
  const workId =
    typeof autoMeta?.workId === "string" && autoMeta.workId
      ? autoMeta.workId
      : message.replyTo ?? null;
  const undone = Boolean(autoMeta?.undone);
  const title = typeof data.title === "string" ? data.title.trim() : "";
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  return { sourceMessages, previousAdoptedId, workId, undone, title, summary };
}

export function deriveAutoChatState(
  messages: Message[],
  auto?: RoomAuto,
  failedAutoMessageIds?: ReadonlySet<string>,
): {
  autoMarkByMessageId: Map<string, MessageAutoMark>;
  undoneWorkIds: Set<string>;
  supersededWorkIds: Set<string>;
} {
  const undoneWorkIds = new Set<string>();
  for (const msg of messages) {
    if (msg.kind === "system" && msg.event === "work.auto.undone" && msg.replyTo) {
      undoneWorkIds.add(msg.replyTo);
    }
  }

  // 被后来的总结接着写过、或已经被取消采用的版本不再是当前采用版，撤回只对最新一次有效。
  const supersededWorkIds = new Set<string>();
  for (const msg of messages) {
    if (msg.kind !== "system") continue;
    if (msg.event === "work.unadopted" && msg.replyTo) supersededWorkIds.add(msg.replyTo);
    if (msg.event !== "work.auto") continue;
    const meta = extractAutoMessageMeta(msg);
    if (meta.undone || (meta.workId && undoneWorkIds.has(meta.workId))) continue;
    if (meta.previousAdoptedId) supersededWorkIds.add(meta.previousAdoptedId);
  }

  const autoMarkByMessageId = new Map<string, MessageAutoMark>();

  for (const msg of messages) {
    if (msg.kind !== "system" || msg.event !== "work.auto") continue;
    const meta = extractAutoMessageMeta(msg);
    if (meta.undone || (meta.workId && undoneWorkIds.has(meta.workId))) {
      continue;
    }
    for (const id of meta.sourceMessages) {
      autoMarkByMessageId.set(id, { kind: "recorded", workId: meta.workId });
    }
  }

  if (failedAutoMessageIds && failedAutoMessageIds.size > 0) {
    for (const id of failedAutoMessageIds) {
      if (!autoMarkByMessageId.has(id)) {
        autoMarkByMessageId.set(id, { kind: "failed" });
      }
    }
  }

  if (auto && (auto.status === "pending" || auto.status === "working")) {
    for (const id of auto.messageIds) {
      autoMarkByMessageId.set(id, { kind: "summarizing" });
    }
  }

  return { autoMarkByMessageId, undoneWorkIds, supersededWorkIds };
}

export function MessageAutoMarkBadge({
  mark,
  onOpenWork,
}: {
  mark: MessageAutoMark;
  onOpenWork?: (workId: string) => void;
}) {
  if (mark.kind === "summarizing") {
    return (
      <span className="msg-auto-mark msg-auto-mark--summarizing" role="status">
        <span className="msg-auto-mark__dot" aria-hidden="true" />
        <span>总结中…</span>
      </span>
    );
  }
  if (mark.kind === "failed") {
    return (
      <span className="msg-auto-mark msg-auto-mark--failed" role="status">
        没总结成功，下条消息会再试
      </span>
    );
  }
  if (mark.workId && onOpenWork) {
    return (
      <button
        type="button"
        className="msg-auto-mark msg-auto-mark--recorded"
        aria-label="已记入方案，查看该版本改动"
        onClick={() => onOpenWork(mark.workId!)}
      >
        <span className="msg-auto-mark__pill">已记入方案</span>
      </button>
    );
  }
  return (
    <span className="msg-auto-mark msg-auto-mark--recorded-static">
      已记入方案
    </span>
  );
}

export function AutoSummaryEventCard({
  message,
  myRole,
  undoneExternal = false,
  superseded = false,
  onOpenWork,
  onUndoAuto,
}: {
  message: Message;
  myRole: Role;
  undoneExternal?: boolean;
  /** 之后又有新的总结接着这一版往下写，或这一版已被取消采用：只能撤回最新的那一次。 */
  superseded?: boolean;
  onOpenWork?: (workId: string) => void;
  onUndoAuto?: (versionId: string) => Promise<UndoAutoResult>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoneLocal, setUndoneLocal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const meta = extractAutoMessageMeta(message);
  const isUndone = undoneLocal || meta.undone || undoneExternal;
  const count = meta.sourceMessages.length;
  const fallbackText = meta.title
    ? `CoCraft AI 把 ${count > 0 ? `${count} 条` : ""}聊天总结进「${meta.title}」${meta.summary ? `：${meta.summary}` : ""}`
    : meta.summary
      ? `CoCraft AI 已总结聊天：${meta.summary}`
      : "CoCraft AI 已把聊天总结进方案";
  const text = message.text.trim() || fallbackText;
  const canUndo = myRole !== "viewer" && !superseded && Boolean(meta.workId) && Boolean(onUndoAuto);

  async function handleConfirmUndo() {
    if (!meta.workId || !onUndoAuto || undoing) return;
    setError(null);
    setUndoing(true);
    try {
      const result = await onUndoAuto(meta.workId);
      if (result.ok) {
        setConfirming(false);
        setUndoneLocal(true);
      } else {
        setConfirming(false);
        setError(result.error);
      }
    } finally {
      setUndoing(false);
    }
  }

  return (
    <div className="auto-event-card" role="group" aria-label="AI 总结记录">
      <div className="auto-event-card__head">
        <span className="auto-event-card__badge" aria-hidden="true">AI</span>
        <span className="auto-event-card__text">{text}</span>
      </div>
      {confirming ? (
        <div className="auto-event-card__confirm">
          <p className="auto-event-card__confirm-text">
            撤回这次 AI 总结？方案会恢复到上一版，这一版会保留在历史里。
          </p>
          <div className="auto-event-card__actions">
            <button
              type="button"
              className="auto-event-card__btn auto-event-card__btn--danger"
              disabled={undoing}
              onClick={() => void handleConfirmUndo()}
            >
              {undoing ? "撤回中…" : "确认撤回"}
            </button>
            <button
              type="button"
              className="auto-event-card__btn auto-event-card__btn--quiet"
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
        <div className="auto-event-card__actions">
          {meta.workId && onOpenWork ? (
            <button
              type="button"
              className="auto-event-card__btn"
              onClick={() => onOpenWork(meta.workId!)}
            >
              看改动
            </button>
          ) : null}
          {canUndo && !isUndone ? (
            <button
              type="button"
              className="auto-event-card__btn auto-event-card__btn--danger"
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              撤回
            </button>
          ) : isUndone ? (
            <span className="auto-event-card__status" role="status">
              已撤回
            </span>
          ) : null}
        </div>
      )}
      {error ? (
        <p className="auto-event-card__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
