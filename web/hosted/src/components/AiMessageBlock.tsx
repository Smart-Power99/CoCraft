import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { reasoningEffortLabels, type Message, type Skill } from "../api/types";
import { copyToClipboard } from "../lib/clipboard";
import { navigate } from "../lib/router";
import { formatAiTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import { CopyFallback } from "./CopyFallback";
import { ModelReplyControls, ReplyBranchPicker, type ModelReplyAction } from "./ModelReplyControls";
import { PersonalRunStatus } from "./PersonalRunStatus";

const actionLabels = { notes: "整理聊天笔记", generate: "生成作品草稿", revise: "生成更新版本" };
const modelErrors = new Set(["gateway_error", "model_error", "model_not_configured", "default_model_unavailable",
  "quota_exceeded", "quota_exceeded_global", "user_gateway_disabled"]);

type AiMessageBlockProps = {
  message: Message;
  skills: Skill[];
  canRetry: boolean;
  hasStreamingAi: boolean;
  privateChat?: boolean;
  modelDialogue?: boolean;
  onRetry: (messageId: string) => Promise<void>;
  onApprove?: (messageId: string) => Promise<void>;
  onReplyAction?: (action: ModelReplyAction) => Promise<void>;
};

export function AiMessageBlock({
  message,
  skills,
  canRetry,
  hasStreamingAi,
  privateChat = false,
  modelDialogue = false,
  onRetry,
  onApprove,
  onReplyAction,
}: AiMessageBlockProps) {
  const [copied, setCopied] = useState(false);
  const [showCopyFallback, setShowCopyFallback] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approvalError, setApprovalError] = useState("");
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState("");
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
  const replyLabel = privateChat ? "回复" : "CoCraft AI 回复";
  const proposal = message.data?.proposal;
  const approval = message.data?.approval;
  const status = message.status ?? "done";
  const isStreaming = status === "streaming";
  const isStopped = status === "stopped";
  const isFailed = status === "failed";
  const hasText = message.text.length > 0;
  const showWriting = isStreaming && privateChat && hasText;
  const effort = privateChat ? message.data?.reasoningEffort : undefined;
  const reasoningTokens = privateChat ? message.data?.reasoningTokens : undefined;
  const guardrail = privateChat ? message.data?.guardrail : undefined;
  const canRegenerate = Boolean(onReplyAction && status === "done");
  const branchPicker = onReplyAction ? message.branches : undefined;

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

  async function runReplyAction(action: ModelReplyAction) {
    if (!onReplyAction || actionPending) return;
    setActionPending(true);
    setActionError("");
    try {
      await onReplyAction(action);
    } catch (error) {
      setActionError(formatErrorMessage(error));
    } finally {
      setActionPending(false);
    }
  }

  const stopper = privateChat ? "你" : `${message.stoppedBy?.name ?? askerName} `;

  return (
    <article
      className={`ai-block${privateChat ? " ai-block--personal" : ""}${isFailed ? " ai-block--failed" : ""}`}
      aria-label={isFailed ? `${replyLabel}失败` : replyLabel}
    >
      {(!privateChat || !isStreaming || showWriting || skillLabel || effort) && <header className="ai-block__head">
        {isFailed ? (
          <>
            <span className="ai-block__title ai-block__title--danger">{replyLabel}失败</span>
            <span className="ai-block__meta">
                <time className="ai-block__time" dateTime={message.createdAt}>{formatAiTime(message.createdAt)}</time>
            </span>
          </>
        ) : (
          <>
            <span className="ai-block__title">
              {!privateChat && <strong className="ai-block__label">CoCraft AI</strong>}
              {skillLabel && <span className="ai-block__skill">{privateChat ? skillLabel : ` · ${skillLabel}`}</span>}
              {effort && <span className="ai-block__skill">思考 · {reasoningEffortLabels[effort]}</span>}
              {reasoningTokens !== undefined && <span className="ai-block__skill">{reasoningTokens.toLocaleString("zh-CN")} 推理 token</span>}
            </span>
            <span className="ai-block__meta">
              {showWriting && (
                <span className="ai-block__streaming personal-run__writing">
                  <span aria-hidden="true" />正在生成
                </span>
              )}
              {isStreaming && !privateChat && <span className="ai-block__streaming">正在回复…</span>}
              {!isStreaming && (
                <>
                  {!privateChat && !message.data?.automatic && <span className="ai-block__reply-to">回复 {askerName} · </span>}
                  <time className="ai-block__time" dateTime={message.createdAt}>{formatAiTime(message.createdAt)}</time>
                </>
              )}
            </span>
          </>
        )}
      </header>}

      <div className="ai-block__body">
        {isStreaming && !hasText ? (
          privateChat ? (
            <PersonalRunStatus createdAt={message.createdAt} thinking={Boolean(message.data?.reasoningStarted)} />
          ) : <p className="ai-block__waiting">等待模型返回…</p>
        ) : null}

        {guardrail && (
          <p className="model-restriction">
            <strong>{guardrail === "filtered" ? "回复已被过滤" : "模型拒绝了这次请求"}</strong>
            {!hasText && <span>试着缩小范围，或换一种方式提问。</span>}
          </p>
        )}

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
              ? `${stopper}停止了这次回复，以上是已生成的部分`
              : `${stopper}停止了这次回复`}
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

        {(!isStreaming && hasText) || ((isStopped || isFailed) && canRetry) || canRegenerate || branchPicker ? (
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
                className={modelDialogue ? "btn model-dialogue__copy" : "btn btn--ghost btn--compact"}
                title={modelDialogue ? (copied ? "已复制" : "复制回复") : undefined}
                aria-label={modelDialogue ? (copied ? "已复制" : "复制回复") : undefined}
                onClick={() => void handleCopy()}
              >
                {modelDialogue && <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {copied ? <path d="m5 12 4 4L19 6" /> : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>}
                </svg>}
                <span className={modelDialogue ? "sr-only" : undefined}>{copied ? "已复制" : "复制"}</span>
              </button>
            ) : null}
            {canRegenerate && (
              <ModelReplyControls vote={message.data?.feedback} canVote={hasText}
                disabled={actionPending || hasStreamingAi} run={action => void runReplyAction(action)} />
            )}
            {branchPicker && (
              <ReplyBranchPicker branches={branchPicker} disabled={actionPending || hasStreamingAi}
                select={id => void runReplyAction({ type: "select", id })} />
            )}
          </div>
        ) : null}
        {actionError && <p className="ai-block__error" role="alert">{actionError}</p>}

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
