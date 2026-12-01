import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message, Skill } from "../api/types";
import { Ink } from "../ink";
import { hashBucket } from "../lib/avatar";
import { copyToClipboard } from "../lib/clipboard";
import { navigate } from "../lib/router";
import { formatAiTime } from "../lib/time";
import { CopyFallback } from "./CopyFallback";
import { InkRule, Stamp, Tape } from "./PaperProps";

const MODEL_RELATED_ERROR_CODES = new Set([
  "gateway_error",
  "model_error",
  "model_not_configured",
  "default_model_unavailable",
  "quota_exceeded",
  "quota_exceeded_global",
  "user_gateway_disabled",
]);

function computeElapsedSeconds(createdAt: string, nowMs: number): number {
  const createdMs = Date.parse(createdAt);
  if (Number.isNaN(createdMs)) return 0;
  return Math.max(0, Math.floor((nowMs - createdMs) / 1000));
}

function formatReasoningSummary(reasoningMs: number | null): string {
  if (reasoningMs === null || !Number.isFinite(reasoningMs) || reasoningMs < 0) {
    return "思考过程";
  }
  const seconds = Math.max(1, Math.round(reasoningMs / 1000));
  return `思考了 ${seconds} 秒`;
}

type AiMessageBlockProps = {
  message: Message;
  skills: Skill[];
  canRetry: boolean;
  hasStreamingAi: boolean;
  onRetry: (messageId: string) => Promise<void>;
};

export function AiMessageBlock({
  message,
  skills,
  canRetry,
  hasStreamingAi,
  onRetry,
}: AiMessageBlockProps) {
  const [copied, setCopied] = useState(false);
  const [showCopyFallback, setShowCopyFallback] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const copyTimerRef = useRef<number | null>(null);
  const reasoningScrollRef = useRef<HTMLDivElement | null>(null);
  const reasoningPanelId = useId();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const skillObj =
    message.skill && message.skill !== "auto"
      ? skills.find((s) => s.slug === message.skill)
      : null;
  const skillLabel = skillObj?.name ?? (message.skill && message.skill !== "auto" ? message.skill : null);

  const askerName = message.author?.name ?? "成员";
  const status = message.status ?? "done";
  const isStreaming = status === "streaming";
  const isStopped = status === "stopped";
  const isFailed = status === "failed";
  const hasText = message.text.length > 0;
  const reasoning = message.reasoning ?? "";
  const hasReasoning = reasoning.length > 0;
  const isThinking = isStreaming && !hasText && hasReasoning;

  useEffect(() => {
    if (!isThinking) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isThinking]);

  useLayoutEffect(() => {
    if (!isThinking) return;
    const el = reasoningScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [isThinking, reasoning]);

  const thinkingSeconds = isThinking ? computeElapsedSeconds(message.createdAt, nowMs) : 0;
  const reasoningSummary = formatReasoningSummary(message.reasoningMs ?? null);

  const showSettingsLink =
    isFailed && canRetry && message.error !== null && MODEL_RELATED_ERROR_CODES.has(message.error.code);

  async function handleCopy() {
    const ok = await copyToClipboard(message.text);
    if (ok) {
      setShowCopyFallback(false);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 2000);
    } else {
      setShowCopyFallback(true);
    }
  }

  async function handleRetryClick() {
    setRetrying(true);
    try {
      await onRetry(message.id);
    } finally {
      setRetrying(false);
    }
  }

  const stopperName = message.stoppedBy?.name ?? askerName;
  const isLongReply = message.text.length > 260;
  const tiltClass = isLongReply
    ? ""
    : hashBucket(message.id, 2) === 0
      ? " ai-block--tilt-l"
      : " ai-block--tilt-r";

  return (
    <article
      className={`ai-block ink-host${isFailed ? " ai-block--failed" : ""}${tiltClass}`}
      aria-label={isFailed ? "AI 回复失败" : "AI 回复"}
    >
      <Tape position="top" className="ai-block__tape" />
      <Ink
        seed={`ai-slip-${message.id}`}
        shape="rect"
        radius={3}
        className={isFailed ? "ink-frame--red" : "ink-frame--pencil"}
      />

      <header className="ai-block__head">
        {isFailed ? (
          <>
            <span className="ai-block__title">
              <Stamp variant="ai" seed={`ai-stamp-${message.id}`}>
                AI
              </Stamp>
              <span className="ai-block__title--danger">AI 回复失败</span>
            </span>
            <span className="ai-block__meta">
              <Stamp variant="status" seed={`ai-fail-${message.id}`} className="ai-block__fail-stamp">
                没写完
              </Stamp>
              <span className="ai-block__time">{formatAiTime(message.createdAt)}</span>
            </span>
          </>
        ) : (
          <>
            <span className="ai-block__title">
              <Stamp variant="ai" seed={`ai-stamp-${message.id}`}>
                AI
              </Stamp>
              {skillLabel ? <span className="ai-block__skill">{skillLabel}</span> : null}
            </span>
            <span className="ai-block__meta">
              {isStreaming ? (
                <span className="ai-block__streaming">
                  {isThinking ? "正在思考…" : "正在回复…"}
                </span>
              ) : (
                <>
                  <span className="ai-block__reply-to">回复 {askerName}</span>
                  <span className="ai-block__time"> · {formatAiTime(message.createdAt)}</span>
                </>
              )}
            </span>
          </>
        )}
      </header>

      <div className="ai-block__divider">
        <InkRule seed={`ai-rule-${message.id}`} dashed tone="pencil" />
      </div>

      <div className="ai-block__body">
        {hasReasoning ? (
          <div
            className={`ai-reasoning${isThinking ? " ai-reasoning--thinking" : ""}`}
            aria-label="思考过程"
          >
            {isThinking ? (
              <>
                <div className="ai-reasoning__head">正在思考 · {thinkingSeconds} 秒</div>
                <div
                  ref={reasoningScrollRef}
                  className="ai-reasoning__draft ai-reasoning__draft--live"
                >
                  {reasoning}
                </div>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ai-reasoning__toggle"
                  aria-expanded={reasoningExpanded}
                  aria-controls={reasoningPanelId}
                  onClick={() => setReasoningExpanded((prev) => !prev)}
                >
                  <span className="ai-reasoning__toggle-text">{reasoningSummary}</span>
                  <span className="ai-reasoning__caret" aria-hidden="true">
                    ▸
                  </span>
                </button>
                {reasoningExpanded ? (
                  <div
                    id={reasoningPanelId}
                    className="ai-reasoning__draft ai-reasoning__draft--full"
                  >
                    {reasoning}
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {isStreaming && !hasText && !hasReasoning ? (
          <p className="ai-block__waiting">等待模型返回…</p>
        ) : null}

        {hasText ? (
          <div className="md-body">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={{
                table: ({ children, ...props }) => (
                  <div className="md-table-wrap">
                    <table {...props}>{children}</table>
                  </div>
                ),
                a: ({ children, ...props }) => (
                  <a {...props} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                ),
                img: ({ alt }) => <span className="md-img-alt">{alt || "[图片]"}</span>,
              }}
            >
              {message.text}
            </ReactMarkdown>
          </div>
        ) : null}

        {isStopped ? (
          <p className="ai-block__footnote">
            {hasText
              ? `${stopperName} 停止了这次回复，以上是已生成的部分`
              : `${stopperName} 停止了这次回复`}
          </p>
        ) : null}

        {isFailed ? (
          <p className="ai-block__error">
            {message.error?.message || "回复失败，请稍后重试。"}
          </p>
        ) : null}

        {(!isStreaming && hasText) || ((isStopped || isFailed) && canRetry) ? (
          <div className="ai-block__actions">
            <div className="ai-block__actions-left">
              {(isStopped || isFailed) && canRetry ? (
                <button
                  type="button"
                  className={`btn ${isFailed ? "btn--primary" : "btn--secondary"} btn--compact ink-host`}
                  disabled={hasStreamingAi || retrying}
                  onClick={() => void handleRetryClick()}
                >
                  <Ink seed={`ai-retry-${message.id}`} shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">{retrying ? "重试中…" : "重试"}</span>
                </button>
              ) : null}
              {showSettingsLink ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--compact ink-host"
                  onClick={() => navigate("/settings")}
                >
                  <Ink seed={`ai-settings-${message.id}`} shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">去设置</span>
                </button>
              ) : null}
            </div>
            {!isStreaming && hasText ? (
              <button
                type="button"
                className="btn btn--ghost btn--compact"
                onClick={() => void handleCopy()}
              >
                {copied ? "已复制" : "复制"}
              </button>
            ) : null}
          </div>
        ) : null}

        {showCopyFallback ? (
          <CopyFallback
            value={message.text}
            multiline
            hint="这个浏览器不支持一键复制，请长按或全选上面的内容复制。"
            onClose={() => setShowCopyFallback(false)}
          />
        ) : null}
      </div>
    </article>
  );
}
