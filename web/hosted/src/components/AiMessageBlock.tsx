import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message, Skill } from "../api/types";
import { copyToClipboard } from "../lib/clipboard";
import { navigate } from "../lib/router";
import { formatAiTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import { CopyFallback } from "./CopyFallback";

const actionLabels = { notes: "整理聊天笔记", generate: "生成作品草稿", revise: "生成更新版本" };
const modelErrors = new Set(["gateway_error", "model_error", "model_not_configured", "default_model_unavailable",
  "quota_exceeded", "quota_exceeded_global", "user_gateway_disabled"]);

type AiMessageBlockProps = {
  message: Message;
  skills: Skill[];
  canRetry: boolean;
  hasStreamingAi: boolean;
  privateChat?: boolean;
  onRetry: (messageId: string) => Promise<void>;
  onApprove?: (messageId: string) => Promise<void>;
};

export function AiMessageBlock({
  message,
  skills,
  canRetry,
  hasStreamingAi,
  privateChat = false,
  onRetry,
  onApprove,
}: AiMessageBlockProps) {
  const [copied, setCopied] = useState(false);
  const [showCopyFallback, setShowCopyFallback] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvalError, setApprovalError] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const skill = message.skill;
  const skillLabel = skill && skill !== "auto" && skill !== "none"
    ? skills.find(item => item.slug === skill)?.name ?? skill : null;

  const askerName = message.author?.name ?? "成员";
  const assistant = privateChat ? "AI" : "CoCraft AI";
  const proposal = message.data?.proposal;
  const approval = message.data?.approval;
  const status = message.status ?? "done";
  const isStreaming = status === "streaming";
  const isStopped = status === "stopped";
  const isFailed = status === "failed";
  const hasText = message.text.length > 0;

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

  async function approve() {
    setApproving(true);
    setApprovalError("");
    try {
      await onApprove?.(message.id);
    } catch (error) {
      setApprovalError(formatErrorMessage(error));
    } finally {
      setApproving(false);
    }
  }

  const stopperName = message.stoppedBy?.name ?? askerName;

  return (
    <article
      className={`ai-block${isFailed ? " ai-block--failed" : ""}`}
      aria-label={isFailed ? `${assistant} 回复失败` : `${assistant} 回复`}
    >
      <header className="ai-block__head">
        {isFailed ? (
          <>
            <span className="ai-block__title ai-block__title--danger">{assistant} 回复失败</span>
            <span className="ai-block__meta">
              <span className="ai-block__time">{formatAiTime(message.createdAt)}</span>
            </span>
          </>
        ) : (
          <>
            <span className="ai-block__title">
              <strong className="ai-block__label">{assistant}</strong>
              {skillLabel ? <span className="ai-block__skill"> · {skillLabel}</span> : null}
            </span>
            <span className="ai-block__meta">
              {isStreaming ? (
                <span className="ai-block__streaming">正在回复…</span>
              ) : (
                <>
                  {!privateChat && !message.data?.automatic && <span className="ai-block__reply-to">回复 {askerName} · </span>}
                  <span className="ai-block__time">{formatAiTime(message.createdAt)}</span>
                </>
              )}
            </span>
          </>
        )}
      </header>

      <div className="ai-block__body">
        {isStreaming && !hasText ? (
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

        {status === "done" && proposal && (
          <section className="ai-proposal" aria-label="CoCraft AI 的操作建议">
            <strong>{actionLabels[proposal.kind]}</strong>
            {proposal.kind === "revise" && <p className="ai-proposal__detail">基于「{proposal.baseTitle}」</p>}
            <p>{proposal.text}</p>
            {approval ? (
              <span className="ai-proposal__detail">已由 {approval.by.name} 确认执行</span>
            ) : onApprove ? (
              <button type="button" className="btn btn--secondary btn--compact"
                disabled={approving || hasStreamingAi} onClick={() => void approve()}>
                {approving ? "提交中…" : "确认执行"}
              </button>
            ) : <span className="ai-proposal__detail">待确认</span>}
            {!approval && approvalError && <p className="ai-block__error" role="alert">{approvalError}</p>}
          </section>
        )}

        {(!isStreaming && hasText) || ((isStopped || isFailed) && canRetry) ? (
          <div className="ai-block__actions">
            <div className="ai-block__actions-left">
              {(isStopped || isFailed) && canRetry ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  disabled={hasStreamingAi || retrying}
                  onClick={() => void handleRetryClick()}
                >
                  {retrying ? "重试中…" : "重试"}
                </button>
              ) : null}
              {privateChat && isFailed && canRetry && message.error && modelErrors.has(message.error.code) && (
                <button type="button" className="btn-link" onClick={() => navigate("/settings")}>去设置</button>
              )}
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
