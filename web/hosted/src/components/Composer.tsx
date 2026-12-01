import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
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
  streamingAiMessage: Message | null;
  stoppingId: string | null;
  onStopAi: (messageId: string) => Promise<void>;
  onSend: (text: string, askAi: boolean, skill: string | null) => Promise<SendResult>;
  onFocusInput: () => void;
};

type PrecheckState = {
  blocked: boolean;
  message: string;
  showSettings: boolean;
} | null;

const MAX_LENGTH = 4000;
const COUNT_THRESHOLD = 3600;

export function Composer({
  me,
  role,
  skills,
  isDesktop,
  privateChat = false,
  streamingAiMessage,
  stoppingId,
  onStopAi,
  onSend,
  onFocusInput,
}: ComposerProps) {
  const [text, setText] = useState("");
  const [explicitAsk, setAskAi] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const askAi = privateChat || explicitAsk;
  const [skill, setSkill] = useState(privateChat ? "none" : "auto");
  const [submitError, setSubmitError] = useState<{
    message: string;
    showSettings?: boolean;
  } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 120);
    el.style.height = `${nextHeight}px`;
  };

  useEffect(() => {
    adjustHeight();
  }, [text]);

  const precheck: PrecheckState = useMemo(() => {
    if (!askAi) return null;
    if (streamingAiMessage) {
      return {
        blocked: true,
        message: "AI 还在回复上一条，等它结束再问。",
        showSettings: false,
      };
    }
    const { model } = me;
    if (model.source === "default") {
      if (!model.defaultAvailable) {
        return {
          blocked: true,
          message: "管理员还没有配置默认模型。",
          showSettings: model.userGatewayAllowed,
        };
      }
      if (model.quota.limit > 0 && model.quota.used >= model.quota.limit) {
        const suffix = model.userGatewayAllowed
          ? "可以改用自己的网关。"
          : "明天 0 点恢复。";
        return {
          blocked: true,
          message: `今天的默认额度用完了（${model.quota.used}/${model.quota.limit}）。${suffix}`,
          showSettings: model.userGatewayAllowed,
        };
      }
    } else {
      if (!model.own?.baseURL || !model.own?.chatModel) {
        return {
          blocked: true,
          message: "你的网关还没设置完整。",
          showSettings: true,
        };
      }
    }
    return null;
  }, [askAi, me, streamingAiMessage]);

  const selectedSkillObj = useMemo(
    () => (skill !== "auto" ? skills.find((s) => s.slug === skill) ?? null : null),
    [skill, skills],
  );

  const trimmed = text.trim();
  const isTooLong = trimmed.length > MAX_LENGTH;
  const canSend = trimmed.length > 0 && !isTooLong && !(askAi && precheck?.blocked);

  async function triggerSend() {
    if (!canSend) return;
    const sendingText = trimmed;
    const sendingAskAi = askAi;
    const sendingSkill = askAi ? skill : null;

    setSubmitError(null);
    setText("");
    setAskAi(false);

    const res = await onSend(sendingText, sendingAskAi, sendingSkill);
    if (!res.ok && !res.networkError) {
      setText(res.restoreDraft.text);
      setAskAi(res.restoreDraft.askAi);
      if (res.restoreDraft.skill) {
        setSkill(res.restoreDraft.skill);
      }
      const code = res.error.code;
      const msg =
        code === "ai_capacity"
          ? "现在用 AI 的人太多，稍后再试。"
          : formatErrorMessage(res.error);
      const showSettings =
        code === "model_not_configured" ||
        code === "default_model_unavailable" ||
        code === "quota_exceeded" ||
        code === "quota_exceeded_global";
      setSubmitError({ message: msg, showSettings: showSettings && me.model.userGatewayAllowed });
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isDesktop) return;
    if (e.key === "Enter" && !e.shiftKey) {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void triggerSend();
    }
  }

  const canStopAi =
    streamingAiMessage !== null &&
    (role === "owner" || streamingAiMessage.author?.id === me.id);
  const isStopping = streamingAiMessage !== null && stoppingId === streamingAiMessage.id;

  return (
    <div className="composer-wrap">
      {streamingAiMessage ? (
        <div className="ai-status-bar" role="status">
          <div className="ai-status-bar__inner">
            <div className="ai-status-bar__left">
              <span className="ai-status-dot" aria-hidden="true" />
              <span className="ai-status-bar__text">
                {privateChat ? "AI 正在回复" : `AI 正在回复 ${streamingAiMessage.author?.name ?? "成员"}`}
              </span>
            </div>
            {canStopAi ? (
              <button
                type="button"
                className="btn btn--danger-outline btn--compact ai-status-bar__stop"
                disabled={isStopping}
                onClick={() => void onStopAi(streamingAiMessage.id)}
              >
                {isStopping ? "正在停止…" : "停止"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {role === "viewer" ? (
        <div className="viewer-bar" role="note">
          你是只读成员，可以查看讨论，不能发言。
        </div>
      ) : (
        <div className="composer">
          <div className="composer__inner">
            <div className="composer__toolbar">
              {privateChat ? <button type="button" className="ask-ai-toggle" aria-expanded={showSkills}
                onClick={() => setShowSkills(open => !open)}>技能</button> : <button
                type="button"
                className={`ask-ai-toggle${askAi ? " is-on" : ""}`}
                aria-pressed={askAi}
                onClick={() => {
                  setAskAi((prev) => !prev);
                  setSubmitError(null);
                }}
              >
                {askAi ? <span aria-hidden="true">✓ </span> : null}
                问 AI
              </button>}

              {askAi && streamingAiMessage ? (
                <span className="composer__toolbar-note">AI 还在回复上一条</span>
              ) : null}
            </div>

            {(privateChat ? showSkills : askAi) ? (
              <div className="skill-area">
                <div className="skill-strip" role="group" aria-label="选择技能">
                  {privateChat && <button type="button" className={`skill-chip${skill === "none" ? " is-active" : ""}`}
                    aria-pressed={skill === "none"} onClick={() => setSkill("none")}>
                    <span className="skill-chip__pill">不使用</span>
                  </button>}
                  <button
                    type="button"
                    className={`skill-chip${skill === "auto" ? " is-active" : ""}`}
                    aria-pressed={skill === "auto"}
                    onClick={() => setSkill("auto")}
                  >
                    <span className="skill-chip__pill">自动</span>
                  </button>
                  {skills.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
                      aria-pressed={skill === item.slug}
                      onClick={() => setSkill(item.slug)}
                    >
                      <span className="skill-chip__pill">{item.name}</span>
                    </button>
                  ))}
                </div>
                {selectedSkillObj ? (
                  <p className="skill-desc">{selectedSkillObj.description}</p>
                ) : null}
              </div>
            ) : null}

            {precheck ? (
              <div className="composer__notice composer__notice--warn" role="status">
                <span>{precheck.message}</span>
                {precheck.showSettings ? (
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={() => navigate("/settings")}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}

            {submitError ? (
              <div className="composer__notice composer__notice--danger" role="alert">
                <span>{submitError.message}</span>
                {submitError.showSettings ? (
                  <button
                    type="button"
                    className="btn-link btn-link--compact"
                    onClick={() => navigate("/settings")}
                  >
                    去设置
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="composer__row">
              <label className="sr-only" htmlFor="room-composer-input">
                {askAi ? "向 AI 提问" : "输入消息"}
              </label>
              <textarea
                id="room-composer-input"
                ref={textareaRef}
                className="composer__textarea"
                rows={1}
                value={text}
                placeholder={
                  privateChat ? "发消息" : askAi
                    ? "要 AI 做什么？比如：把上面的讨论整理成分工表"
                    : "发消息"
                }
                onChange={(e) => {
                  setText(e.target.value);
                  if (submitError) setSubmitError(null);
                }}
                onFocus={onFocusInput}
                onKeyDown={handleKeyDown}
              />
              <div className="composer__send-col">
                {text.length > COUNT_THRESHOLD ? (
                  <span
                    className={`composer__counter${isTooLong ? " is-over" : ""}`}
                    aria-live="polite"
                  >
                    {text.length} / {MAX_LENGTH}
                  </span>
                ) : null}
                <button
                  type="button"
                  className={`composer__send${askAi ? " is-ai" : ""}`}
                  disabled={!canSend}
                  onClick={() => void triggerSend()}
                >
                  {askAi && !privateChat ? "问 AI" : "发送"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
