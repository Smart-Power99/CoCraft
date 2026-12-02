import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError } from "../api/types";
import { formatErrorMessage, validateNickname, validatePassword } from "../lib/validation";
import { useApp } from "../state/AppContext";

export function AccountSettings() {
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

  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (me) setNickname(me.name);
  }, [me?.name]);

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

  async function handleLogout() {
    setLoggingOut(true);
    await logout({ redirectToLogin: true });
  }

  return (
    <>
      <section className="settings-card" aria-labelledby="sec-nickname">
        <h2 id="sec-nickname" className="settings-card__title">
          昵称
        </h2>
        <form className="form-stack" onSubmit={handleSaveNickname} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="set-nickname">
              显示昵称
            </label>
            <div className="inline-field">
              <input
                id="set-nickname"
                className="input"
                type="text"
                maxLength={20}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn--primary"
                disabled={nickBusy || !nickname.trim()}
              >
                {nickBusy ? "保存中…" : "保存"}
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

      <section className="settings-card" aria-labelledby="sec-password">
        <h2 id="sec-password" className="settings-card__title">
          密码
        </h2>
        <form className="form-stack" onSubmit={handleSavePassword} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="set-cur-pass">
              当前密码
            </label>
            <input
              id="set-cur-pass"
              className="input"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>

          <div className="field">
            <label className="field__label" htmlFor="set-new-pass">
              新密码
            </label>
            <input
              id="set-new-pass"
              className="input"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <p className="field__hint">至少 8 位</p>
          </div>

          <div className="field">
            <label className="field__label" htmlFor="set-confirm-pass">
              确认新密码
            </label>
            <input
              id="set-confirm-pass"
              className="input"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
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
            <button type="submit" className="btn btn--primary" disabled={passBusy}>
              {passBusy ? "修改中…" : "修改密码"}
            </button>
          </div>
        </form>
      </section>

      <section className="settings-card" aria-labelledby="sec-account">
        <h2 id="sec-account" className="settings-card__title">
          账号
        </h2>
        <button
          type="button"
          className="btn btn--danger-outline"
          disabled={loggingOut}
          onClick={() => void handleLogout()}
        >
          {loggingOut ? "正在退出…" : "退出登录"}
        </button>
      </section>
    </>
  );
}
