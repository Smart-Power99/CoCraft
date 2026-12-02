import { useEffect, useMemo, useState } from "react";
import type { AutoPhase, AutoPreview, Message, RoomAuto } from "../api/types";
import type { DiffedMarkdownBlock } from "../lib/markdownBlocks";
import type { AutoNoticeState } from "../state/useRoom";
import { ResultText } from "./WorkPreview";

function computeElapsedSeconds(startedAt: string | null, nowMs: number): number | null {
  if (!startedAt) return null;
  const startedMs = Date.parse(startedAt);
  if (Number.isNaN(startedMs)) return null;
  return Math.max(0, Math.floor((nowMs - startedMs) / 1000));
}

export function formatAutoLivePrompt(
  messageIds: string[],
  messages: Message[] | undefined,
): string {
  if (messageIds.length === 0) {
    return "正在把新聊天总结进方案…";
  }
  const byId = new Map<string, Message>();
  if (messages) {
    for (const msg of messages) {
      byId.set(msg.id, msg);
    }
  }
  if (messageIds.length === 1) {
    const rawText = byId.get(messageIds[0]!)?.text ?? "";
    const flat = rawText.replace(/\s+/g, " ").trim();
    if (!flat) {
      return "正在把这条聊天总结进方案…";
    }
    const chars = Array.from(flat);
    const snippet = chars.length > 20 ? `${chars.slice(0, 20).join("")}…` : flat;
    return `正在把「${snippet}」总结进方案…`;
  }

  let firstAuthor: string | null = null;
  for (const id of messageIds) {
    const name = byId.get(id)?.author?.name?.trim();
    if (name) {
      firstAuthor = name;
      break;
    }
  }
  if (firstAuthor) {
    return `正在把 ${firstAuthor} 等 ${messageIds.length} 条聊天总结进方案…`;
  }
  return `正在把 ${messageIds.length} 条聊天总结进方案…`;
}

function formatAutoPhaseLabel(
  phase: AutoPhase | null,
  status: RoomAuto["status"],
  startedAt: string | null,
  nowMs: number,
): string {
  const effectivePhase: AutoPhase =
    phase ?? (status === "pending" ? "waiting" : "reading");
  switch (effectivePhase) {
    case "waiting":
      return "等大家说完";
    case "reading":
      return "AI 在读";
    case "thinking": {
      const elapsed = computeElapsedSeconds(startedAt, nowMs);
      return elapsed !== null ? `AI 在想 · ${elapsed} 秒` : "AI 在想";
    }
    case "writing":
      return "AI 在写";
  }
}

export function AutoLiveNote({
  auto,
  messages,
  phaseOverride,
}: {
  auto: RoomAuto;
  messages?: Message[];
  phaseOverride?: AutoPhase;
}) {
  const effectivePhase = phaseOverride ?? auto.phase;
  const isThinking = effectivePhase === "thinking";
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isThinking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isThinking, auto.startedAt]);

  const promptText = useMemo(
    () => formatAutoLivePrompt(auto.messageIds, messages),
    [auto.messageIds, messages],
  );
  const phaseLabel = formatAutoPhaseLabel(
    effectivePhase,
    auto.status,
    auto.startedAt,
    nowMs,
  );

  return (
    <aside
      className="auto-live-note"
      role="status"
      aria-live="polite"
      aria-label="AI 总结进度"
    >
      <span className="auto-live-note__text">{promptText}</span>
      <span className="auto-live-note__phase">
        <span className="auto-live-note__dot" aria-hidden="true" />
        <span className="ll-num">{phaseLabel}</span>
      </span>
    </aside>
  );
}

export function AutoNoChangeNote({ notice }: { notice: AutoNoticeState }) {
  return (
    <aside
      key={notice.id}
      className={`auto-live-note auto-live-note--no-change${notice.fading ? " is-fading" : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="auto-live-note__text">这几句没有要记进方案的</span>
    </aside>
  );
}

export function AutoFailedNote({ notice }: { notice: AutoNoticeState }) {
  return (
    <aside
      key={notice.id}
      className={`auto-live-note auto-live-note--failed${notice.fading ? " is-fading" : ""}`}
      role="status"
      aria-live="polite"
    >
      <span className="auto-live-note__text">没总结成功，下条消息会再试</span>
    </aside>
  );
}

export function AutoSkeleton() {
  return (
    <div className="auto-skeleton" aria-hidden="true">
      <span className="auto-skeleton__line auto-skeleton__line--long" />
      <span className="auto-skeleton__line auto-skeleton__line--short" />
    </div>
  );
}

export function AutoEditingBanner() {
  return (
    <div className="auto-editing-banner" role="status" aria-live="polite">
      <span className="auto-live-note__dot" aria-hidden="true" />
      <span>AI 正在往方案里写，写完你可以再合进来</span>
    </div>
  );
}

export function AutoPreviewBlocks({
  preview,
  compact = false,
}: {
  preview: AutoPreview;
  compact?: boolean;
}) {
  return (
    <div
      className={`auto-preview-blocks${compact ? " auto-preview-blocks--compact" : ""}`}
      aria-live="off"
    >
      {preview.blocks.map((block) => {
        const isTyping = preview.typingId === block.id;
        if (block.state === "removed") {
          return (
            <div
              key={block.id}
              className="auto-preview-block auto-preview-block--removed"
              data-preview-block={block.id}
            >
              <div className="auto-preview-block__gutter">
                <span className="auto-block-tag auto-block-tag--removed" aria-label="将删除">
                  删
                </span>
              </div>
              <div className="auto-preview-block__body">
                <ResultText text={block.text} />
              </div>
            </div>
          );
        }

        const marked = block.state === "new" || block.state === "changed";
        return (
          <div
            key={block.id}
            className={`auto-preview-block${marked ? ` auto-preview-block--${block.state}` : ""}${isTyping ? " is-typing" : ""}`}
            data-preview-block={block.id}
          >
            <div className="auto-preview-block__gutter">
              {marked ? (
                <span
                  className="auto-block-tag"
                  aria-label={block.state === "new" ? "新增" : "修改"}
                >
                  {block.state === "new" ? "新" : "改"}
                </span>
              ) : null}
            </div>
            <div className="auto-preview-block__body">
              {block.text.trim() ? (
                <ResultText text={block.text} />
              ) : isTyping ? (
                <p className="auto-preview-block__blank">
                  <span className="auto-typing-cursor" aria-hidden="true" />
                </p>
              ) : null}
              {block.text.trim() && isTyping ? (
                <span className="auto-typing-cursor" aria-hidden="true" />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AutoDiffBlocks({
  blocks,
}: {
  blocks: DiffedMarkdownBlock[];
}) {
  return (
    <div className="auto-preview-blocks auto-preview-blocks--flash">
      {blocks.map((block) => {
        const marked = block.state === "new" || block.state === "changed";
        return (
          <div
            key={block.id}
            className={`auto-preview-block${marked ? ` auto-preview-block--${block.state} is-flashing` : ""}`}
          >
            <div className="auto-preview-block__gutter">
              {marked ? (
                <span
                  className="auto-block-tag"
                  aria-label={block.state === "new" ? "新增" : "修改"}
                >
                  {block.state === "new" ? "新" : "改"}
                </span>
              ) : null}
            </div>
            <div className="auto-preview-block__body">
              <ResultText text={block.text} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AutoGhostSheet({
  auto,
  autoPreview,
  messages,
}: {
  auto: RoomAuto;
  autoPreview: AutoPreview | null;
  messages?: Message[];
}) {
  const showPreview = Boolean(autoPreview && autoPreview.workId === null);
  const title = showPreview ? autoPreview?.title.trim() ?? "" : "";
  const hasBlocks = Boolean(showPreview && autoPreview && autoPreview.blocks.length > 0);

  return (
    <div className="stage-sheet-wrap stage-sheet-wrap--ghost">
      <AutoLiveNote
        auto={auto}
        messages={messages}
        phaseOverride={showPreview ? "writing" : undefined}
      />
      <article className="stage-ghost-sheet" aria-label="AI 正在起草方案">
        <div className="stage-ghost-sheet__head">
          <span className="stage-ghost-sheet__eyebrow">AI 正在起草方案</span>
          {title ? (
            <h3 className="stage-ghost-sheet__title">
              <span>{title}</span>
              {showPreview && !hasBlocks ? (
                <span className="auto-typing-cursor" aria-hidden="true" />
              ) : null}
            </h3>
          ) : (
            <div className="stage-ghost-sheet__title-skel" aria-hidden="true" />
          )}
        </div>
        <div className="stage-ghost-sheet__body">
          {hasBlocks && autoPreview ? (
            <AutoPreviewBlocks preview={autoPreview} compact />
          ) : (
            <AutoSkeleton />
          )}
        </div>
      </article>
    </div>
  );
}
