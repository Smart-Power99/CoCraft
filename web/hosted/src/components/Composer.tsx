import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { Me, Message, Role, Skill } from "../api/types";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import type { SendResult } from "../state/useRoom";

type ComposerProps = {
  me: Me;
  role: Role;
  skills: Skill[];
  isDesktop: boolean;
  privateChat?: boolean;
  placeholder?: string;
  streamingAiMessage: Message | null;
  stoppingId: string | null;
  onStopAi: (messageId: string) => Promise<void>;
  onSend: (text: string, askAi: boolean, skill: string | null) => Promise<SendResult>;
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
  const { source, own, defaultAvailable, userGatewayAllowed, quota } = me.model;
  const privateModelError = source === "own"
    ? !own?.baseURL || !own.chatModel ? "你的网关还没设置完整。" : ""
    : !defaultAvailable ? "管理员还没有配置默认模型。" : "";
  let precheck = "";
  if (askAi) {
    if (streamingAiMessage) precheck = `${privateChat ? "AI" : "CoCraft AI"} 正在回复上一条，请稍等。`;
    else if (privateChat && privateModelError) precheck = privateModelError;
    else if ((!privateChat || source === "default") && quota.used >= quota.limit) precheck = "今天的共享 AI 额度已用完。";
  }
  const canSend = length > 0 && length <= MAX_LENGTH && !precheck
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
    const result = await onSend(trimmed, askAi, privateChat ? skill : null);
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

  return (
    <div className="composer-wrap">
      {streamingAiMessage && (
        <div className="ai-status-bar" role="status">
          <div className="ai-status-bar__inner">
            <div className="ai-status-bar__left">
              <span className="ai-status-dot" aria-hidden="true" />
              <span className="ai-status-bar__text">{privateChat ? "AI" : "CoCraft AI"} 正在回复</span>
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
            {privateChat && <div className="composer__toolbar">
              <button type="button" className="ask-ai-toggle" aria-expanded={showSkills}
                onClick={() => setShowSkills(value => !value)}>技能</button>
            </div>}
            {privateChat && showSkills && <div className="skill-area">
              <div className="skill-strip" role="group" aria-label="选择技能">
                {[{ slug: "none", name: "不使用" }, { slug: "auto", name: "自动" }, ...skills].map(item => (
                  <button key={item.slug} type="button" className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
                    aria-pressed={skill === item.slug} onClick={() => setSkill(item.slug)}>
                    <span className="skill-chip__pill">{item.name}</span>
                  </button>
                ))}
              </div>
              {selectedDescription && <p className="skill-desc">{selectedDescription}</p>}
            </div>}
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

            <div className="composer__row">
              <label className="sr-only" htmlFor={inputId}>{privateChat ? "向 AI 提问" : "输入消息"}</label>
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
              <div className="composer__send-col">
                {length > COUNT_THRESHOLD && (
                  <span className={`composer__counter${length > MAX_LENGTH ? " is-over" : ""}`} aria-live="polite">
                    {length} / {MAX_LENGTH}
                  </span>
                )}
                <button type="button" className={`composer__send${askAi ? " is-ai" : ""}`}
                  disabled={!canSend} onClick={() => void triggerSend()}>发送</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
