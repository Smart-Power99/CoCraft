import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { reasoningEffortLabels, type Me, type Message, type ReasoningEffort, type Role, type Skill } from "../api/types";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import type { SendResult } from "../state/useRoom";

type ComposerProps = {
  me: Me;
  role: Role;
  skills: Skill[];
  isDesktop: boolean;
  privateChat?: boolean;
  modelDialogue?: boolean;
  placeholder?: string;
  streamingAiMessage: Message | null;
  stoppingId: string | null;
  onStopAi: (messageId: string) => Promise<void>;
  onSend: (text: string, askAi: boolean, skill: string | null, effort?: ReasoningEffort) => Promise<SendResult>;
  onFocusInput: () => void;
};

const MAX_LENGTH = 4000;
const COUNT_THRESHOLD = 3600;
const mention = /(^|[\s\p{P}\p{Script=Han}])@CoCraft[ \t]+AI(?=[\s\p{P}\p{Script=Han}]|$)[ \t，,：:]*/iu;
const partialMention = /(^|[\s\p{P}\p{Script=Han}])@([a-z]*[ \t]*[a-z]*)$/iu;

export function Composer({
  me,
  role,
  skills: catalog,
  isDesktop,
  privateChat = false,
  modelDialogue = false,
  placeholder,
  streamingAiMessage,
  stoppingId,
  onStopAi,
  onSend,
  onFocusInput,
}: ComposerProps) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [submitError, setSubmitError] = useState<{ text: string; settings: boolean }>();
  const [dismissMention, setDismissMention] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [selectedSkill, setSkill] = useState<string | null>(null);
  const [effortSelection, setEffortSelection] = useState<{ model: string; level: ReasoningEffort }>();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const trimmed = text.trim();
  const length = Array.from(trimmed).length;
  const mentioned = !privateChat && mention.test(trimmed);
  const askAi = privateChat || mentioned;
  const candidate = partialMention.exec(text)?.[2]?.toLowerCase().replace(/[ \t]+/g, " ");
  const suggestMention = !privateChat && !mentioned && !dismissMention
    && candidate !== undefined && "cocraft ai".startsWith(candidate);
  const skills = catalog.filter(item => !me.skillPreferences.disabled.includes(item.slug));
  const requestedSkill = selectedSkill ?? me.skillPreferences.defaultSkill;
  const skill = requestedSkill === "auto" || requestedSkill === "none" || skills.some(item => item.slug === requestedSkill)
    ? requestedSkill : "none";
  const selectedDescription = skills.find(item => item.slug === skill)?.description;
  const { source, own, defaultAvailable, userGatewayAllowed, quota, reasoningEfforts = [] } = me.model;
  const modelKey = source === "own" ? `${own?.baseURL}\n${own?.chatModel}` : source;
  const effort = privateChat && effortSelection?.model === modelKey && reasoningEfforts.includes(effortSelection.level)
    ? effortSelection.level : undefined;
  const privateModelError = source === "own"
    ? !own?.baseURL || !own.chatModel ? "你的网关还没设置完整。" : ""
    : !defaultAvailable ? "管理员还没有配置默认模型。" : "";
  let precheck = "";
  if (askAi) {
    if (streamingAiMessage && !privateChat) precheck = "CoCraft AI 正在回复上一条，请稍等。";
    else if (privateChat && privateModelError) precheck = privateModelError;
    else if ((!privateChat || source === "default") && quota.used >= quota.limit) precheck = "今天的共享 AI 额度已用完。";
  }
  const canSend = length > 0 && length <= MAX_LENGTH && !precheck && !(privateChat && streamingAiMessage)
    && (!mentioned || Boolean(trimmed.replace(mention, "$1").trim()));

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 44), 120)}px`;
  }, [text]);

  async function triggerSend() {
    if (!canSend) return;
    setSubmitError(undefined);
    setText("");
    const result = await onSend(trimmed, askAi, privateChat ? skill : null, effort);
    if (!result.ok && !result.networkError) {
      setText(draft => draft || result.restoreDraft.text);
      setSubmitError({
        text: formatErrorMessage(result.error),
        settings: privateChat && userGatewayAllowed &&
          ["model_not_configured", "default_model_unavailable", "quota_exceeded", "quota_exceeded_global"].includes(result.error.code),
      });
    }
  }

  function insertMention() {
    setText(value => value.replace(partialMention, "$1@CoCraft AI "));
    textareaRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && suggestMention) {
      event.stopPropagation();
      setDismissMention(true);
    }
    if (event.key !== "Enter" || event.shiftKey || !isDesktop) return;
    event.preventDefault();
    if (suggestMention) insertMention();
    else void triggerSend();
  }

  const canStopAi = streamingAiMessage && (role === "owner" || streamingAiMessage.author?.id === me.id);
  const isStopping = streamingAiMessage !== null && stoppingId === streamingAiMessage.id;

  const tools = privateChat && <div className="composer__toolbar composer__toolbar--model">
    <button type="button" className="ask-ai-toggle" aria-expanded={showSkills}
      onClick={() => setShowSkills(value => !value)}>技能</button>
    {reasoningEfforts.length > 0 && (
      <select className="input composer__effort" aria-label="思考强度" value={effort ?? ""}
        onChange={event => {
          const level = event.target.value as ReasoningEffort | "";
          setEffortSelection(level ? { model: modelKey, level } : undefined);
        }}>
        <option value="">思考 · 默认</option>
        {reasoningEfforts.map(level => <option key={level} value={level}>思考 · {reasoningEffortLabels[level]}</option>)}
      </select>
    )}
  </div>;
  const skillPicker = privateChat && showSkills && <div className="skill-area">
    <div className="skill-strip" role="group" aria-label="选择技能">
      {[{ slug: "none", name: "不使用" }, { slug: "auto", name: "自动" }, ...skills].map(item => (
        <button key={item.slug} type="button" className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
          aria-pressed={skill === item.slug} onClick={() => setSkill(item.slug)}>
          <span className="skill-chip__pill">{item.name}</span>
        </button>
      ))}
    </div>
    {selectedDescription && <p className="skill-desc">{selectedDescription}</p>}
  </div>;
  const input = <>
    <label className="sr-only" htmlFor={inputId}>输入消息</label>
    <textarea
      id={inputId}
      ref={textareaRef}
      className="composer__textarea"
      rows={1}
      value={text}
      placeholder={placeholder ?? (privateChat ? "发消息" : isDesktop ? "发消息，或 @CoCraft AI…" : "发消息或 @ 点名")}
      onChange={event => {
        setText(event.target.value);
        setDismissMention(false);
        if (submitError) setSubmitError(undefined);
      }}
      onFocus={onFocusInput}
      onKeyDown={handleKeyDown}
    />
  </>;
  const send = <div className="composer__send-col">
    {length > COUNT_THRESHOLD && (
      <span className={`composer__counter${length > MAX_LENGTH ? " is-over" : ""}`} aria-live="polite">
        {length} / {MAX_LENGTH}
      </span>
    )}
    {privateChat && streamingAiMessage && canStopAi ? (
      <button type="button" className="btn btn--danger-outline btn--compact personal-run__stop"
        aria-label={isStopping ? "正在停止" : "停止生成"}
        title={modelDialogue ? (isStopping ? "正在停止" : "停止生成") : undefined}
        disabled={isStopping} onClick={() => void onStopAi(streamingAiMessage.id)}>
        {modelDialogue && <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
        </svg>}
        <span className={modelDialogue ? "sr-only" : undefined}>{isStopping ? "停止中…" : "停止"}</span>
      </button>
    ) : (
      <button type="button" className={`composer__send${askAi ? " is-ai" : ""}`}
        title={modelDialogue ? "发送消息" : undefined}
        disabled={!canSend} onClick={() => void triggerSend()}>
        {modelDialogue && <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 19V5m-6 6 6-6 6 6" />
        </svg>}
        <span className={modelDialogue ? "sr-only" : undefined}>发送</span>
      </button>
    )}
  </div>;

  return (
    <div className="composer-wrap">
      {streamingAiMessage && !privateChat && (
        <div className="ai-status-bar" role="status">
          <div className="ai-status-bar__inner">
            <div className="ai-status-bar__left">
              <span className="ai-status-dot" aria-hidden="true" />
              <span className="ai-status-bar__text">CoCraft AI 正在回复</span>
            </div>
            {canStopAi && (
              <button type="button" className="btn btn--danger-outline btn--compact ai-status-bar__stop"
                disabled={isStopping} onClick={() => void onStopAi(streamingAiMessage.id)}>
                {isStopping ? "正在停止…" : "停止"}
              </button>
            )}
          </div>
        </div>
      )}

      {role === "viewer" ? (
        <div className="viewer-bar" role="note">你是只读成员，可以查看讨论，不能发言。</div>
      ) : (
        <div className="composer">
          <div className="composer__inner">
            {!modelDialogue && <>{tools}{skillPicker}</>}
            {suggestMention && <div className="composer__mention">
              <button type="button" className="btn btn--secondary btn--compact"
                onMouseDown={event => event.preventDefault()} onClick={insertMention}>@CoCraft AI</button>
            </div>}
            {precheck && <div className="composer__notice composer__notice--warn" role="status">
              <span>{precheck}</span>
              {privateChat && userGatewayAllowed && !streamingAiMessage && (
                <button type="button" className="btn-link btn-link--compact" onClick={() => navigate("/settings")}>去设置</button>
              )}
            </div>}
            {submitError && <div className="composer__notice composer__notice--danger" role="alert">
              <span>{submitError.text}</span>
              {submitError.settings && (
                <button type="button" className="btn-link btn-link--compact" onClick={() => navigate("/settings")}>去设置</button>
              )}
            </div>}

            {modelDialogue ? (
              <div className="model-composer">
                {input}
                <div className="model-composer__footer">{tools}{send}</div>
                {skillPicker}
              </div>
            ) : <div className="composer__row">{input}{send}</div>}
          </div>
        </div>
      )}
    </div>
  );
}
