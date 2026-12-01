import { useEffect, useMemo, useState } from "react";
import type { AutoPhase, Message, RoomAutoState } from "../api/types";
import { Tape } from "../components/PaperProps";
import type { AutoNoChangeNotice } from "../state/useRoom";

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
    return "正在把新聊天整理进方案…";
  }
  const byId = new Map<string, Message>();
  if (messages) {
    for (const msg of messages) {
      byId.set(msg.id, msg);
    }
  }
  if (messageIds.length === 1) {
    const lastId = messageIds[0]!;
    const rawText = byId.get(lastId)?.text ?? "";
    const flat = rawText.replace(/\s+/g, " ").trim();
    if (!flat) {
      return "正在把这条聊天整理进方案…";
    }
    const chars = Array.from(flat);
    const snippet = chars.length > 20 ? `${chars.slice(0, 20).join("")}…` : flat;
    return `正在把「${snippet}」整理进方案…`;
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
    return `正在把 ${firstAuthor} 等 ${messageIds.length} 条聊天整理进方案…`;
  }
  return `正在把 ${messageIds.length} 条聊天整理进方案…`;
}

function formatAutoPhaseLabel(
  phase: AutoPhase | null,
  status: RoomAutoState["status"],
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
  inset = false,
}: {
  auto: RoomAutoState;
  messages?: Message[];
  phaseOverride?: AutoPhase;
  inset?: boolean;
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
      className={`cs-auto-live-note${inset ? " cs-sheet-inset" : ""}`}
      role="status"
      aria-live="polite"
      aria-label="自动整理进度"
    >
      <Tape position="left" />
      <span className="cs-auto-live-note__text">{promptText}</span>
      <span className="cs-auto-live-note__phase">
        <span className="cs-auto-live-note__dot" aria-hidden="true" />
        <span>{phaseLabel}</span>
      </span>
    </aside>
  );
}

export function AutoNoChangeNote({
  notice,
  inset = false,
}: {
  notice: AutoNoChangeNotice;
  inset?: boolean;
}) {
  return (
    <aside
      key={notice.id}
      className={`cs-auto-live-note cs-auto-live-note--no-change${inset ? " cs-sheet-inset" : ""}${notice.fading ? " is-fading" : ""}`}
      role="status"
      aria-live="polite"
    >
      <Tape position="left" />
      <span className="cs-auto-live-note__text">这几句没有要记进方案的</span>
    </aside>
  );
}

export function AutoSkeleton({ inset = true }: { inset?: boolean }) {
  return (
    <div
      className={`cs-auto-skeleton${inset ? " cs-sheet-inset" : ""}`}
      aria-hidden="true"
    >
      <span className="cs-auto-skeleton__line cs-auto-skeleton__line--long" />
      <span className="cs-auto-skeleton__line cs-auto-skeleton__line--short" />
    </div>
  );
}
