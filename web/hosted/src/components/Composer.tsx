import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Me, Message, Role, Skill } from "../api/types";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";
import type { SendResult } from "../state/useRoom";
import { HandCheck, InkRule, Tape } from "./PaperProps";

type ComposerProps = {
  me: Me;
  role: Role;
  skills: Skill[];
  isDesktop: boolean;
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
  streamingAiMessage,
  stoppingId,
  onStopAi,
  onSend,
  onFocusInput,
}: ComposerProps) {
  const [text, setText] = useState("");
  const [askAi, setAskAi] = useState(false);
  const [skill, setSkill] = useState<string>("auto");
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
  const streamingAskerName = streamingAiMessage?.author?.name ?? "成员";
  const isAiThinking =
    streamingAiMessage !== null &&
    streamingAiMessage.text.length === 0 &&
    (streamingAiMessage.reasoning?.length ?? 0) > 0;

  return (
    <div className="composer-wrap">
      {streamingAiMessage ? (
        <div className="ai-status-slot">
          <div className="ai-status-bar" role="status">
            <Tape position="left" />
            <div className="ai-status-bar__inner">
              <div className="ai-status-bar__left">
                <span className="ai-status-dot" aria-hidden="true" />
                <span className="ai-status-bar__text">
                  {isAiThinking
                    ? `AI 正在思考（回复 ${streamingAskerName}）`
                    : `AI 正在回复 ${streamingAskerName}`}
                </span>
              </div>
              {canStopAi ? (
                <button
                  type="button"
                  className="btn btn--danger-outline btn--compact ai-status-bar__stop ink-host"
                  disabled={isStopping}
                  onClick={() => void onStopAi(streamingAiMessage.id)}
                >
                  <Ink seed="stop-ai-btn" shape="rect" radius={6} className="ink-frame--red" />
                  <span className="btn__label">{isStopping ? "正在停止…" : "停止"}</span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {role === "viewer" ? (
        <div className="composer">
          <div className="viewer-bar ink-host" role="note">
            <Ink seed="viewer-note" shape="rect" radius={5} className="ink-frame--pencil" />
            <span className="viewer-bar__text">你是只读成员，可以查看讨论，不能发言。</span>
          </div>
        </div>
      ) : (
        <div className="composer">
          <div className="composer__inner ink-host">
            <Ink seed="composer-napkin" shape="rect" radius={4} className="ink-frame--ink" />

            <div className="composer__row">
              <div className="composer__field">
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
                    askAi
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
                <InkRule seed="composer-write-line" tone="pencil" className="composer__rule" />
              </div>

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
                  className={`composer__send ink-host${askAi ? " is-ai" : ""}`}
                  disabled={!canSend}
                  onClick={() => void triggerSend()}
                >
                  <Ink
                    seed={askAi ? "send-btn-ai" : "send-btn-normal"}
                    shape="rect"
                    radius={6}
                    className={askAi ? "ink-frame--ink" : "ink-frame--you-deep"}
                  />
                  <span className="btn__label">{askAi ? "问 AI" : "发送"}</span>
                </button>
              </div>
            </div>

            <div className="composer__toolbar">
              <button
                type="button"
                className={`ask-ai-toggle ink-host${askAi ? " is-on" : ""}`}
                aria-pressed={askAi}
                onClick={() => {
                  setAskAi((prev) => !prev);
                  setSubmitError(null);
                }}
              >
                <Ink seed="ask-ai-toggle" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="ask-ai-toggle__content">
                  {askAi ? <HandCheck /> : null}
                  <span>问 AI</span>
                </span>
              </button>

              {askAi && streamingAiMessage ? (
                <span className="composer__toolbar-note">AI 还在回复上一条</span>
              ) : null}
            </div>

            {askAi ? (
              <div className="skill-area">
                <div className="skill-strip" role="group" aria-label="选择技能">
                  <button
                    type="button"
                    className={`skill-chip${skill === "auto" ? " is-active" : ""}`}
                    aria-pressed={skill === "auto"}
                    onClick={() => setSkill("auto")}
                  >
                    <span className="skill-chip__pill ink-host">
                      <Ink seed="skill-auto" shape="rect" radius={6} className="ink-frame--ink" />
                      <span className="skill-chip__label">自动</span>
                    </span>
                  </button>
                  {skills.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className={`skill-chip${skill === item.slug ? " is-active" : ""}`}
                      aria-pressed={skill === item.slug}
                      onClick={() => setSkill(item.slug)}
                    >
                      <span className="skill-chip__pill ink-host">
                        <Ink seed={`skill-${item.slug}`} shape="rect" radius={6} className="ink-frame--ink" />
                        <span className="skill-chip__label">{item.name}</span>
                      </span>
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
          </div>
        </div>
      )}
    </div>
  );
}
