import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
import { replyLabels, replyRecovery, replyState } from "../state/chat-projection";

const actionLabels = { notes: "整理聊天笔记", generate: "生成作品草稿", revise: "生成更新版本" };

function computeElapsedSeconds(createdAt: string, nowMs: number): number {
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs)) return 0;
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
  /** 仅个人对话使用：个人对话一次只能生成一条。房间内按本条消息自身状态判断。 */
  hasStreamingAi?: boolean;
  canStop?: boolean;
  isStopping?: boolean;
  onStop?: (messageId: string) => Promise<void>;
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
  hasStreamingAi = false,
  canStop = false,
  isStopping = false,
  onStop,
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
  const state = replyState(message);
  const recovery = replyRecovery(message.error?.code);
  // 个人对话单支流式，全局有生成中即禁用；房间多路并发，只看本条消息自身是否在生成。
  const blockActions = isStreaming || (privateChat && hasStreamingAi);
  const hasText = message.text.length > 0;
  // 个人对话与模型对话不展示思考文本，只有房间公开回复带思考过程。
  const reasoning = privateChat || modelDialogue ? "" : message.reasoning ?? "";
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
    setActionError("");
    try {
      await onRetry(message.id);
    } catch (error) {
      setActionError(formatErrorMessage(error, "重试请求未确认，请检查连接后再试。"));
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
      data-reply-state={state}
      aria-label={isFailed ? `${replyLabel}失败` : replyLabel}
    >
      {(!privateChat || !isStreaming || showWriting || skillLabel || effort) && <header className="ai-block__head">
        {isFailed ? (
          <>
            <span className="ai-block__title">
              <strong className="ai-block__title--danger">{replyLabel}失败</strong>
              {!privateChat && <span className="ai-block__skill" title={`由 ${askerName} 发起`}>由 {askerName} 发起</span>}
            </span>
            <span className="ai-block__meta">
                <time className="ai-block__time" dateTime={message.createdAt}>{formatAiTime(message.createdAt)}</time>
            </span>
          </>
        ) : (
          <>
            <span className="ai-block__title">
              {!privateChat && <strong className="ai-block__label">CoCraft AI</strong>}
              {!privateChat && <span className="ai-block__skill" title={`由 ${askerName} 发起`}> · 由 {askerName} 发起</span>}
              {skillLabel && <span className="ai-block__skill">{privateChat ? skillLabel : ` · ${skillLabel}`}</span>}
              {effort && <span className="ai-block__skill">思考 · {reasoningEffortLabels[effort]}</span>}
              {reasoningTokens !== undefined && <span className="ai-block__skill">{reasoningTokens.toLocaleString("zh-CN")} 推理 token</span>}
            </span>
            <span className="ai-block__meta">
              {showWriting && (
                <span className="ai-block__streaming personal-run__writing">
                  <span aria-hidden="true" />{replyLabels[state]}
                </span>
              )}
              {isStreaming && !privateChat && (
                <>
                  <span className="ai-block__streaming">{replyLabels[state]}</span>
                  {canStop && onStop && (
                    <button
                      type="button"
                      className="btn btn--danger-outline btn--compact ai-block__stop-btn"
                      disabled={isStopping}
                      onClick={() => void onStop(message.id)}
                    >
                      {isStopping ? "停止中…" : "停止"}
                    </button>
                  )}
                </>
              )}
              {!isStreaming && (
                <>
                  <span className="ai-block__state">{replyLabels[state]}</span>
                  <time className="ai-block__time" dateTime={message.createdAt}>{formatAiTime(message.createdAt)}</time>
                </>
              )}
            </span>
          </>
        )}
      </header>}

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
        {isStreaming && !hasText ? (
          privateChat ? (
            message.data?.runStatus === "SUSPENDED"
              ? <p className="personal-run" role="status">等待你的操作</p>
              : <PersonalRunStatus createdAt={message.createdAt} thinking={Boolean(message.data?.reasoningStarted)} state={state} />
          ) : <p className="ai-block__waiting" role="status">{replyLabels[state]}{state === "generating" ? "，等待模型返回…" : "…"}</p>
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
          <p className="ai-block__error" role="alert">
            {message.error?.message || "回复失败，请稍后重试。"}
            <span className="ai-block__recovery">{!privateChat && recovery.settings ? "请联系管理员检查共享 AI 配置或额度后，再重试。" : recovery.text}</span>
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
                disabled={approving || blockActions} onClick={() => void approve()}>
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
                  disabled={blockActions || retrying}
                  onClick={() => void handleRetryClick()}
                >
                  {retrying ? "重试中…" : "重试"}
                </button>
              ) : null}
              {privateChat && isFailed && canRetry && recovery.settings && (
                <button type="button" className="btn-link" onClick={() => navigate("/settings?section=models")}>去设置</button>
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
                disabled={actionPending || blockActions} run={action => void runReplyAction(action)} />
            )}
            {branchPicker && (
              <ReplyBranchPicker branches={branchPicker} disabled={actionPending || blockActions}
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
