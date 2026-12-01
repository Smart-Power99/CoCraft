import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type InvitePreview } from "../api/types";
import { Avatar } from "../components/Avatar";
import { BrandMark } from "../components/BrandMark";
import { InkRule, Stamp, Tape } from "../components/PaperProps";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatExpiryDate, formatInviteRemaining } from "../lib/time";
import { formatErrorMessage, validateNickname, validatePassword } from "../lib/validation";
import { useApp } from "../state/AppContext";

type InvitePageProps = {
  token: string;
};

type InvalidReason = "expired" | "revoked" | "full" | "invalid";

function invalidTitle(reason: InvalidReason): string {
  switch (reason) {
    case "expired":
      return "这条邀请链接已过期";
    case "revoked":
      return "这条邀请链接已被撤销";
    case "full":
      return "房间已满";
    case "invalid":
      return "链接无效";
  }
}

function invalidStamp(reason: InvalidReason): string {
  switch (reason) {
    case "expired":
      return "已过期";
    case "revoked":
      return "已撤销";
    case "full":
      return "房间已满";
    case "invalid":
      return "链接无效";
  }
}

function errorToInvalidReason(code: string): InvalidReason | null {
  if (code === "invite_expired") return "expired";
  if (code === "invite_revoked") return "revoked";
  if (code === "room_full") return "full";
  if (code === "invite_invalid") return "invalid";
  return null;
}

export function InvitePage({ token }: InvitePageProps) {
  const { me, completeAuth, refreshRooms, logout } = useApp();
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [invalidReason, setInvalidReason] = useState<InvalidReason | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<"register" | "login">("register");
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const fetchPreview = useCallback(async () => {
    setLoading(true);
    setInvalidReason(null);
    setLoadError(null);
    try {
      const { invite } = await api.getInvitePreview(token);
      setPreview(invite);
      if (invite.status !== "valid") {
        setInvalidReason(invite.status);
      }
    } catch (err) {
      setPreview(null);
      if (isApiError(err)) {
        const mapped = errorToInvalidReason(err.code);
        if (mapped) {
          setInvalidReason(mapped);
        } else {
          setLoadError(formatErrorMessage(err));
        }
      } else {
        setLoadError("加载邀请信息失败，请刷新重试。");
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void fetchPreview();
  }, [fetchPreview]);

  async function handleAcceptLoggedIn() {
    setFormError(null);
    setSubmitting(true);
    try {
      const { roomId } = await api.acceptInvite(token);
      await refreshRooms();
      navigate(`/rooms/${encodeURIComponent(roomId)}`, { replace: true });
    } catch (err) {
      if (isApiError(err)) {
        const mapped = errorToInvalidReason(err.code);
        if (mapped) {
          setInvalidReason(mapped);
          return;
        }
      }
      setFormError(formatErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSwitchAccount() {
    setFormError(null);
    setSubmitting(true);
    try {
      await logout({ redirectToLogin: false });
      await fetchPreview();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const nickErr = validateNickname(nickname);
    if (nickErr) {
      setFormError(nickErr);
      return;
    }
    const passErr = validatePassword(password);
    if (passErr) {
      setFormError(passErr);
      return;
    }
    if (password !== confirmPassword) {
      setFormError("两次输入的密码不一致，请重新确认。");
      return;
    }

    setSubmitting(true);
    try {
      const { roomId, me: createdMe } = await api.registerViaInvite(token, {
        nickname: nickname.normalize("NFKC").trim(),
        password,
      });
      await completeAuth(createdMe, `/rooms/${encodeURIComponent(roomId)}`);
    } catch (err) {
      if (isApiError(err)) {
        const mapped = errorToInvalidReason(err.code);
        if (mapped) {
          setInvalidReason(mapped);
          return;
        }
        if (err.code === "nickname_taken") {
          setFormError(err.message || "这个昵称已经有人用了，换一个吧。");
          return;
        }
      }
      setFormError(formatErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLoginAndJoin(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const trimmedName = nickname.normalize("NFKC").trim();
    if (!trimmedName || !password) {
      setFormError("请输入昵称和密码。");
      return;
    }

    setSubmitting(true);
    try {
      const { me: loggedInMe } = await api.login({ nickname: trimmedName, password });
      try {
        const { roomId } = await api.acceptInvite(token);
        await completeAuth(loggedInMe, `/rooms/${encodeURIComponent(roomId)}`);
      } catch (acceptErr) {
        await completeAuth(loggedInMe);
        if (isApiError(acceptErr)) {
          const mapped = errorToInvalidReason(acceptErr.code);
          if (mapped) {
            setInvalidReason(mapped);
            return;
          }
        }
        setFormError(formatErrorMessage(acceptErr));
      }
    } catch (err) {
      if (isApiError(err) && err.code === "bad_credentials") {
        setFormError(err.message || "昵称或密码不对。");
      } else {
        setFormError(formatErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const roleNote = preview?.role === "viewer" ? "只能查看" : "可以发言和邀请";

  return (
    <main className="entry-page">
      <div className="entry-wrap">
        <div className="entry-brand">
          <BrandMark />
        </div>

        <section className="entry-card ink-host">
          <Tape position="top" />
          <Ink seed={`invite-card-${token.slice(0, 8)}`} shape="rect" radius={4} className="ink-frame--pencil" />

          {loading ? (
            <p className="loading-line">加载中…</p>
          ) : loadError ? (
            <div className="stack-md">
              <h1 className="entry-title">
                <span className="hi-title">暂时无法打开邀请</span>
              </h1>
              <p className="entry-desc">{loadError}</p>
              <button
                type="button"
                className="btn btn--secondary btn--full ink-host"
                onClick={() => void fetchPreview()}
              >
                <Ink seed="invite-load-retry" shape="rect" radius={6} className="ink-frame--ink" />
                <span className="btn__label">重试</span>
              </button>
            </div>
          ) : invalidReason ? (
            <div className="stack-md invite-invalid">
              <div className="invite-invalid__stamp">
                <Stamp variant="status" seed={`invite-invalid-${invalidReason}`}>
                  {invalidStamp(invalidReason)}
                </Stamp>
              </div>
              <h1 className="entry-title">{invalidTitle(invalidReason)}</h1>
              <p className="entry-desc">请让邀请你的人重新发一条。</p>
              <div className="entry-foot-actions">
                <a
                  href="/login"
                  className="btn-link"
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(me ? "/" : "/login");
                  }}
                >
                  {me ? "回到房间列表" : "去登录"}
                </a>
              </div>
            </div>
          ) : preview ? (
            <>
              <header className="invite-head">
                <div className="invite-inviter">
                  <Avatar userId={preview.inviter} name={preview.inviter} />
                  <span className="invite-inviter__text">{preview.inviter} 邀请你加入</span>
                </div>
                <h1 className="invite-room-name">
                  <span className="hi-title">{preview.room.name}</span>
                </h1>
                <dl className="invite-meta">
                  <div className="invite-meta__row">
                    <dt>角色</dt>
                    <dd className="invite-meta__role">
                      <Stamp
                        variant={preview.role === "viewer" ? "role-viewer" : "role-editor"}
                        seed="invite-role-stamp"
                      >
                        {preview.role === "viewer" ? "只读" : "编辑"}
                      </Stamp>
                      <span>{roleNote}</span>
                    </dd>
                  </div>
                  <div className="invite-meta__row">
                    <dt>人数</dt>
                    <dd>{preview.room.memberCount} 人</dd>
                  </div>
                  <div className="invite-meta__row">
                    <dt>有效期</dt>
                    <dd>
                      {formatInviteRemaining(preview.expiresAt)}（{formatExpiryDate(preview.expiresAt)}）
                    </dd>
                  </div>
                </dl>
                <InkRule seed="invite-head-rule" dashed tone="pencil" className="invite-head__rule" />
              </header>

              {formError ? (
                <div className="alert alert--danger" role="alert">
                  {formError}
                </div>
              ) : null}

              {me && preview.alreadyMember && preview.roomId ? (
                <div className="stack-md">
                  <p className="entry-desc">你已在这个房间里</p>
                  <button
                    type="button"
                    className="btn btn--primary btn--full ink-host"
                    onClick={() => navigate(`/rooms/${encodeURIComponent(preview.roomId!)}`)}
                  >
                    <Ink seed="invite-enter-room" shape="rect" radius={6} className="ink-frame--ink" />
                    <span className="btn__label">进入房间</span>
                  </button>
                </div>
              ) : me ? (
                <div className="stack-sm">
                  <button
                    type="button"
                    className="btn btn--primary btn--full ink-host"
                    disabled={submitting}
                    onClick={() => void handleAcceptLoggedIn()}
                  >
                    <Ink seed="invite-accept-btn" shape="rect" radius={6} className="ink-frame--ink" />
                    <span className="btn__label">
                      {submitting ? "正在加入…" : `以 ${me.name} 的身份加入`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-link btn-link--center"
                    disabled={submitting}
                    onClick={() => void handleSwitchAccount()}
                  >
                    不是你？退出后换一个账号
                  </button>
                </div>
              ) : (
                <>
                  <div className="segmented" role="tablist" aria-label="加入方式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === "register"}
                      className={`segmented__btn ink-host${tab === "register" ? " is-active" : ""}`}
                      onClick={() => {
                        setTab("register");
                        setFormError(null);
                      }}
                    >
                      <Ink seed="inv-tab-reg" shape="rect" radius={6} className="ink-frame--ink" />
                      <span className="btn__label">我是新成员</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === "login"}
                      className={`segmented__btn ink-host${tab === "login" ? " is-active" : ""}`}
                      onClick={() => {
                        setTab("login");
                        setFormError(null);
                      }}
                    >
                      <Ink seed="inv-tab-login" shape="rect" radius={6} className="ink-frame--ink" />
                      <span className="btn__label">我已有账号</span>
                    </button>
                  </div>

                  {tab === "register" ? (
                    <form className="form-stack" onSubmit={handleRegister} noValidate>
                      <div className="field">
                        <label className="field__label" htmlFor="inv-reg-nick">
                          昵称
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="inv-reg-nick-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="inv-reg-nick"
                            className="input"
                            type="text"
                            autoComplete="username"
                            maxLength={20}
                            value={nickname}
                            onChange={(e) => setNickname(e.target.value)}
                            required
                          />
                        </span>
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor="inv-reg-pass">
                          密码
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="inv-reg-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="inv-reg-pass"
                            className="input"
                            type="password"
                            autoComplete="new-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                          />
                        </span>
                        <p className="field__hint">至少 8 位</p>
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor="inv-reg-confirm">
                          确认密码
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="inv-reg-confirm-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="inv-reg-confirm"
                            className="input"
                            type="password"
                            autoComplete="new-password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            required
                          />
                        </span>
                      </div>

                      <button className="btn btn--primary btn--full ink-host" type="submit" disabled={submitting}>
                        <Ink seed="inv-reg-submit" shape="rect" radius={6} className="ink-frame--ink" />
                        <span className="btn__label">{submitting ? "正在加入…" : "加入房间"}</span>
                      </button>
                    </form>
                  ) : (
                    <form className="form-stack" onSubmit={handleLoginAndJoin} noValidate>
                      <div className="field">
                        <label className="field__label" htmlFor="inv-login-nick">
                          昵称
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="inv-login-nick-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="inv-login-nick"
                            className="input"
                            type="text"
                            autoComplete="username"
                            value={nickname}
                            onChange={(e) => setNickname(e.target.value)}
                            required
                          />
                        </span>
                      </div>

                      <div className="field">
                        <label className="field__label" htmlFor="inv-login-pass">
                          密码
                        </label>
                        <span className="ink-input ink-host">
                          <Ink seed="inv-login-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                          <input
                            id="inv-login-pass"
                            className="input"
                            type="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                          />
                        </span>
                      </div>

                      <button className="btn btn--primary btn--full ink-host" type="submit" disabled={submitting}>
                        <Ink seed="inv-login-submit" shape="rect" radius={6} className="ink-frame--ink" />
                        <span className="btn__label">{submitting ? "正在登录…" : "登录并加入"}</span>
                      </button>
                    </form>
                  )}
                </>
              )}
            </>
          ) : null}
        </section>
      </div>
    </main>
  );
}
