import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError } from "../api/types";
import { InkRule, Tape } from "../components/PaperProps";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatErrorMessage, validateNickname, validatePassword } from "../lib/validation";
import { useApp } from "../state/AppContext";

type SettingsPageProps = {
  isDesktop: boolean;
};

export function SettingsPage({ isDesktop }: SettingsPageProps) {
  const { me, setMe, handleUnauthenticated, logout } = useApp();

  // Nickname
  const [nickname, setNickname] = useState(me?.name ?? "");
  const [nickBusy, setNickBusy] = useState(false);
  const [nickMsg, setNickMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Password
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passBusy, setPassBusy] = useState(false);
  const [passMsg, setPassMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Model
  const [source, setSource] = useState<"default" | "own">(me?.model.source ?? "default");
  const [baseURL, setBaseURL] = useState(me?.model.own?.baseURL ?? "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [chatModel, setChatModel] = useState(me?.model.own?.chatModel ?? "");
  const [ownVision, setOwnVision] = useState(Boolean(me?.model.own?.vision));
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [checkingModels, setCheckingModels] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [modelMsg, setModelMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Logout
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (!me) return;
    setNickname(me.name);
    setSource(me.model.source);
    setBaseURL(me.model.own?.baseURL ?? "");
    setChatModel(me.model.own?.chatModel ?? "");
    setOwnVision(Boolean(me.model.own?.vision));
  }, [me]);

  if (!me) return null;

  const isHttp = typeof window !== "undefined" && window.location.protocol === "http:";
  const quota = me.model.quota;
  const quotaPercent =
    quota.limit > 0 ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;
  const quotaTone =
    quota.limit > 0 && quota.used >= quota.limit
      ? "danger"
      : quotaPercent >= 80
        ? "warn"
        : "ok";

  async function handleSaveNickname(e: FormEvent) {
    e.preventDefault();
    setNickMsg(null);
    const err = validateNickname(nickname);
    if (err) {
      setNickMsg({ kind: "err", text: err });
      return;
    }
    setNickBusy(true);
    try {
      const res = await api.updateNickname(nickname.normalize("NFKC").trim());
      setMe(res.me);
      setNickMsg({ kind: "ok", text: "已保存。" });
    } catch (apiErr) {
      if (isApiError(apiErr) && apiErr.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      if (isApiError(apiErr) && apiErr.code === "nickname_taken") {
        setNickMsg({
          kind: "err",
          text: apiErr.message || "这个昵称已经有人用了，换一个吧。",
        });
      } else {
        setNickMsg({ kind: "err", text: formatErrorMessage(apiErr) });
      }
    } finally {
      setNickBusy(false);
    }
  }

  async function handleSavePassword(e: FormEvent) {
    e.preventDefault();
    setPassMsg(null);
    if (!currentPassword) {
      setPassMsg({ kind: "err", text: "请输入当前密码。" });
      return;
    }
    const err = validatePassword(newPassword);
    if (err) {
      setPassMsg({ kind: "err", text: err });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPassMsg({ kind: "err", text: "两次输入的新密码不一致，请重新确认。" });
      return;
    }
    setPassBusy(true);
    try {
      await api.updatePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPassMsg({ kind: "ok", text: "已修改。其他设备需要重新登录。" });
    } catch (apiErr) {
      if (isApiError(apiErr) && apiErr.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setPassMsg({ kind: "err", text: formatErrorMessage(apiErr) });
    } finally {
      setPassBusy(false);
    }
  }

  async function handleCheckModels() {
    setModelMsg(null);
    const trimmedUrl = baseURL.trim();
    if (!trimmedUrl) {
      setModelMsg({ kind: "err", text: "请先填写网关地址。" });
      return;
    }
    setCheckingModels(true);
    try {
      const payload: { baseURL: string; apiKey?: string } = { baseURL: trimmedUrl };
      if (apiKey.trim()) {
        payload.apiKey = apiKey.trim();
      }
      const res = await api.checkModel(payload);
      setAvailableModels(res.models);
      if (res.models.length === 0) {
        setModelMsg({ kind: "err", text: "没有读取到可用模型，请手动填写模型名。" });
      } else {
        setModelMsg({ kind: "ok", text: `已读取 ${res.models.length} 个模型，点按选择。` });
      }
    } catch (apiErr) {
      if (isApiError(apiErr) && apiErr.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setModelMsg({ kind: "err", text: formatErrorMessage(apiErr) });
    } finally {
      setCheckingModels(false);
    }
  }

  async function handleSaveModel(e: FormEvent) {
    e.preventDefault();
    setModelMsg(null);

    if (source === "own") {
      if (!baseURL.trim()) {
        setModelMsg({ kind: "err", text: "请填写网关地址（必须是 https）。" });
        return;
      }
      if (!chatModel.trim()) {
        setModelMsg({ kind: "err", text: "请填写或选择一个对话模型。" });
        return;
      }
    }

    setModelBusy(true);
    try {
      const payload =
        source === "default"
          ? ({ source: "default" } as const)
          : {
              source: "own" as const,
              baseURL: baseURL.trim(),
              chatModel: chatModel.trim(),
              vision: ownVision,
              ...(clearKey ? { apiKey: "" } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
            };
      const res = await api.updateModel(payload);
      setMe(res.me);
      setApiKey("");
      setClearKey(false);
      setModelMsg({ kind: "ok", text: "模型设置已保存。" });
    } catch (apiErr) {
      if (isApiError(apiErr) && apiErr.status === 401) {
        handleUnauthenticated(true);
        return;
      }
      setModelMsg({ kind: "err", text: formatErrorMessage(apiErr) });
    } finally {
      setModelBusy(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    await logout({ redirectToLogin: true });
  }

  const content = (
    <>
      {!isDesktop ? (
        <div className="room-topbar-wrap">
          <header className="topbar topbar--room">
            <div className="topbar__left">
              <button
                type="button"
                className="icon-btn"
                aria-label="返回房间列表"
                onClick={() => navigate("/")}
              >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M12.5 4.5L7 10l5.5 5.5"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <h1 className="topbar__title">
                <span className="hi-title">设置</span>
              </h1>
            </div>
          </header>
          <InkRule seed="settings-topbar-rule" tone="pencil" />
        </div>
      ) : null}

      <div className="settings-scroll">
        <div className="settings-inner">
          {isDesktop ? (
            <h1 className="settings-heading">
              <span className="hi-title">设置</span>
            </h1>
          ) : null}

          {/* 1. 昵称 */}
          <section className="settings-card ink-host" aria-labelledby="sec-nickname">
            <Ink seed="settings-card-nick" shape="rect" radius={4} className="ink-frame--pencil" />
            <h2 id="sec-nickname" className="settings-card__title">
              <span className="hi-title">昵称</span>
            </h2>
            <form className="form-stack" onSubmit={handleSaveNickname} noValidate>
              <div className="field">
                <label className="field__label" htmlFor="set-nickname">
                  显示昵称
                </label>
                <div className="inline-field">
                  <span className="ink-input ink-host">
                    <Ink seed="set-nick-in" shape="rect" radius={6} className="ink-frame--pencil" />
                    <input
                      id="set-nickname"
                      className="input"
                      type="text"
                      maxLength={20}
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                    />
                  </span>
                  <button
                    type="submit"
                    className="btn btn--primary ink-host"
                    disabled={nickBusy || !nickname.trim()}
                  >
                    <Ink seed="set-nick-save" shape="rect" radius={6} className="ink-frame--ink" />
                    <span className="btn__label">{nickBusy ? "保存中…" : "保存"}</span>
                  </button>
                </div>
                <p className="field__hint">登录时也用这个昵称。</p>
              </div>
              {nickMsg ? (
                <div
                  className={`alert ${nickMsg.kind === "ok" ? "alert--ok" : "alert--danger"}`}
                  role={nickMsg.kind === "err" ? "alert" : "status"}
                >
                  {nickMsg.text}
                </div>
              ) : null}
            </form>
          </section>

          {/* 2. 密码 */}
          <section className="settings-card ink-host" aria-labelledby="sec-password">
            <Ink seed="settings-card-pass" shape="rect" radius={4} className="ink-frame--pencil" />
            <h2 id="sec-password" className="settings-card__title">
              <span className="hi-title">密码</span>
            </h2>
            <form className="form-stack" onSubmit={handleSavePassword} noValidate>
              <div className="field">
                <label className="field__label" htmlFor="set-cur-pass">
                  当前密码
                </label>
                <span className="ink-input ink-host">
                  <Ink seed="set-cur-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                  <input
                    id="set-cur-pass"
                    className="input"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                </span>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="set-new-pass">
                  新密码
                </label>
                <span className="ink-input ink-host">
                  <Ink seed="set-new-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                  <input
                    id="set-new-pass"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </span>
                <p className="field__hint">至少 8 位</p>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="set-confirm-pass">
                  确认新密码
                </label>
                <span className="ink-input ink-host">
                  <Ink seed="set-confirm-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                  <input
                    id="set-confirm-pass"
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </span>
              </div>

              {passMsg ? (
                <div
                  className={`alert ${passMsg.kind === "ok" ? "alert--ok" : "alert--danger"}`}
                  role={passMsg.kind === "err" ? "alert" : "status"}
                >
                  {passMsg.text}
                </div>
              ) : null}

              <div>
                <button type="submit" className="btn btn--primary ink-host" disabled={passBusy}>
                  <Ink seed="set-pass-save" shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">{passBusy ? "修改中…" : "修改密码"}</span>
                </button>
              </div>
            </form>
          </section>

          {/* 3. 模型 */}
          <section className="settings-card ink-host" aria-labelledby="sec-model">
            <Ink seed="settings-card-model" shape="rect" radius={4} className="ink-frame--pencil" />
            <h2 id="sec-model" className="settings-card__title">
              <span className="hi-title">模型</span>
            </h2>
            <form className="form-stack" onSubmit={handleSaveModel} noValidate>
              <label className={`radio-card ink-host${source === "default" ? " is-selected" : ""}`}>
                <Ink
                  seed="radio-default"
                  shape="rect"
                  radius={6}
                  className={source === "default" ? "ink-frame--ink" : "ink-frame--pencil"}
                />
                <div className="radio-card__head">
                  <input
                    type="radio"
                    name="model-source"
                    value="default"
                    checked={source === "default"}
                    onChange={() => {
                      setSource("default");
                      setModelMsg(null);
                    }}
                  />
                  <span className="radio-card__title">用默认模型</span>
                </div>
                <div className="radio-card__body">
                  {me.model.defaultAvailable ? (
                    <>
                      <p className="field__hint">由管理员提供，每天 {quota.limit} 次</p>
                      <div
                        className="quota-bar"
                        role="progressbar"
                        aria-valuenow={quota.used}
                        aria-valuemin={0}
                        aria-valuemax={quota.limit}
                      >
                        <div
                          className={`quota-bar__fill quota-bar__fill--${quotaTone}`}
                          style={{ width: `${quotaPercent}%` }}
                        />
                      </div>
                      <p className="quota-caption">
                        今天已用 {quota.used} / {quota.limit} · 明天 0 点重置
                      </p>
                    </>
                  ) : (
                    <p className="field__hint">管理员还没有配置默认模型</p>
                  )}
                </div>
              </label>

              {me.model.userGatewayAllowed ? (
                <div className={`radio-card ink-host${source === "own" ? " is-selected" : ""}`}>
                  <Ink
                    seed="radio-own"
                    shape="rect"
                    radius={6}
                    className={source === "own" ? "ink-frame--ink" : "ink-frame--pencil"}
                  />
                  <label className="radio-card__head">
                    <input
                      type="radio"
                      name="model-source"
                      value="own"
                      checked={source === "own"}
                      onChange={() => {
                        setSource("own");
                        setModelMsg(null);
                      }}
                    />
                    <span className="radio-card__title">用我自己的 LiteLLM 网关</span>
                  </label>

                  {source === "own" ? (
                    <div className="radio-card__body stack-md">
                      {isHttp ? (
                        <div className="alert alert--warn" role="note">
                          当前连接没有加密（HTTP）。你填写的网关密钥会以明文经过网络，可能被同一网络里的人截获。建议只填一个设了额度上限的专用密钥。
                        </div>
                      ) : null}

                      <div className="field">
                        <label className="field__label" htmlFor="set-gw-url">
                          网关地址
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="set-gw-url-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="set-gw-url"
                            className="input input--mono"
                            type="url"
                            placeholder="https://gateway.example.com/v1"
                            value={baseURL}
                            onChange={(e) => setBaseURL(e.target.value)}
                          />
                        </span>
                        <p className="field__hint">必须使用 https 公网地址</p>
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor="set-gw-key">
                          密钥
                        </label>
                        <div className="inline-field">
                          <span className="ink-input ink-host">
                            <Ink seed="set-gw-key-in" shape="rect" radius={6} className="ink-frame--pencil" />
                            <input
                              id="set-gw-key"
                              className="input input--mono"
                              type={showKey ? "text" : "password"}
                              autoComplete="off"
                              disabled={clearKey}
                              placeholder={
                                me.model.own?.hasApiKey && !clearKey
                                  ? "已保存，留空表示不变"
                                  : "输入网关密钥"
                              }
                              value={apiKey}
                              onChange={(e) => setApiKey(e.target.value)}
                            />
                          </span>
                          <button
                            type="button"
                            className="btn btn--secondary btn--compact ink-host"
                            disabled={clearKey}
                            onClick={() => setShowKey((prev) => !prev)}
                          >
                            <Ink seed="set-gw-key-toggle" shape="rect" radius={6} className="ink-frame--ink" />
                            <span className="btn__label">{showKey ? "隐藏" : "显示"}</span>
                          </button>
                        </div>
                        {me.model.own?.hasApiKey ? (
                          <div className="key-meta-row">
                            <span className="field__hint">
                              {clearKey ? "保存后将清除已保存的密钥" : "已保存，留空表示不变"}
                            </span>
                            <button
                              type="button"
                              className="btn-link btn-link--compact"
                              onClick={() => {
                                setClearKey((prev) => !prev);
                                setApiKey("");
                              }}
                            >
                              {clearKey ? "取消清除" : "清除密钥"}
                            </button>
                          </div>
                        ) : null}
                      </div>

                      <div>
                        <button
                          type="button"
                          className="btn btn--secondary ink-host"
                          disabled={checkingModels || !baseURL.trim()}
                          onClick={() => void handleCheckModels()}
                        >
                          <Ink seed="set-gw-check" shape="rect" radius={6} className="ink-frame--ink" />
                          <span className="btn__label">
                            {checkingModels ? "正在读取…" : "读取模型列表"}
                          </span>
                        </button>
                      </div>

                      {availableModels.length > 0 ? (
                        <div className="model-choices" role="group" aria-label="可用模型列表">
                          {availableModels.map((modelName) => (
                            <button
                              key={modelName}
                              type="button"
                              className={`model-choice ink-host${chatModel === modelName ? " is-active" : ""}`}
                              aria-pressed={chatModel === modelName}
                              onClick={() => {
                                setChatModel(modelName);
                                if (modelName !== me.model.own?.chatModel) {
                                  setOwnVision(false);
                                }
                              }}
                            >
                              <Ink seed={`model-${modelName}`} shape="rect" radius={6} className="ink-frame--ink" />
                              <span className="btn__label">{modelName}</span>
                            </button>
                          ))}
                        </div>
                      ) : null}

                      <div className="field">
                        <label className="field__label" htmlFor="set-gw-model">
                          对话模型
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="set-gw-model-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="set-gw-model"
                            className="input input--mono"
                            type="text"
                            placeholder="例如 studio-chat"
                            value={chatModel}
                            onChange={(e) => setChatModel(e.target.value)}
                          />
                        </span>
                      </div>

                      <div className="vision-check">
                        <label className="vision-check__row" htmlFor="set-gw-vision">
                          <input
                            id="set-gw-vision"
                            className="vision-check__box"
                            type="checkbox"
                            checked={ownVision}
                            onChange={(e) => setOwnVision(e.target.checked)}
                          />
                          <span className="vision-check__text">这个模型支持看图</span>
                        </label>
                        <p className="field__hint">
                          开启后，问 AI 时会把最近消息里的图片一起发给模型；如果所选模型不支持看图，请保持关闭。
                        </p>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {modelMsg ? (
                <div
                  className={`alert ${modelMsg.kind === "ok" ? "alert--ok" : "alert--danger"}`}
                  role={modelMsg.kind === "err" ? "alert" : "status"}
                >
                  {modelMsg.text}
                </div>
              ) : null}

              <div>
                <button type="submit" className="btn btn--primary ink-host" disabled={modelBusy}>
                  <Ink seed="set-model-save" shape="rect" radius={6} className="ink-frame--ink" />
                  <span className="btn__label">{modelBusy ? "保存中…" : "保存"}</span>
                </button>
              </div>
            </form>
          </section>

          {/* 4. 账号 */}
          <section className="settings-card ink-host" aria-labelledby="sec-account">
            <Ink seed="settings-card-account" shape="rect" radius={4} className="ink-frame--pencil" />
            <h2 id="sec-account" className="settings-card__title">
              <span className="hi-title">账号</span>
            </h2>
            <button
              type="button"
              className="btn btn--danger-outline ink-host"
              disabled={loggingOut}
              onClick={() => void handleLogout()}
            >
              <Ink seed="settings-logout" shape="rect" radius={6} className="ink-frame--red" />
              <span className="btn__label">{loggingOut ? "正在退出…" : "退出登录"}</span>
            </button>
          </section>
        </div>
      </div>
    </>
  );

  if (!isDesktop) {
    return (
      <div className="settings-page settings-page--mobile">
        <div className="page-sheet">
          <Tape position="top" />
          {content}
        </div>
      </div>
    );
  }

  return (
    <div className="settings-page page-sheet">
      <Tape position="top" />
      {content}
    </div>
  );
}
