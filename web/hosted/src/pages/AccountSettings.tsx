import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { getThemePreference, setThemePreference, subscribeToTheme } from "../../../shared/theme";
import { api } from "../api/client";
import { isApiError } from "../api/types";
import { Avatar } from "../components/Avatar";
import { formatErrorMessage, validateNickname, validatePassword } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { SettingsDialog, SettingsFeedback, type SettingsMessage } from "./SettingsControls";
import { SettingsSelect } from "./SettingsSelect";

export function AccountSettings() {
  const { me, setMe, handleUnauthenticated, logout } = useApp();
  const theme = useSyncExternalStore(subscribeToTheme, getThemePreference);
  const [nickname, setNickname] = useState(me?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SettingsMessage>();
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => setNickname(me?.name ?? ""), [me?.name]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setFeedback(undefined);
    const validationError = validateNickname(nickname);
    if (validationError) {
      setFeedback({ error: true, text: validationError });
      return;
    }
    setBusy(true);
    try {
      const { me: updated } = await api.updateNickname(nickname.normalize("NFKC").trim());
      setMe(updated);
      setFeedback({ error: false, text: "昵称已保存。" });
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setFeedback({ error: true, text: formatErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <section className="settings-card" aria-labelledby="settings-profile">
      <h2 id="settings-profile" className="settings-card__title">个人资料</h2>
      <form onSubmit={save} noValidate>
        <div className="settings-row settings-row--field">
          <label className="settings-identity" htmlFor="set-nickname">
            {me && <Avatar userId={me.id} name={me.name} />}
            <span><strong>昵称</strong><span className="field__hint">用于登录和房间显示</span></span>
          </label>
          <div className="inline-field">
            <input id="set-nickname" className="input" maxLength={20} autoComplete="username" value={nickname}
              disabled={busy} onChange={event => { setNickname(event.target.value); setFeedback(undefined); }} />
            <button className="btn btn--secondary" disabled={busy || !nickname.trim() || nickname.normalize("NFKC").trim() === me?.name}>
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
        <SettingsFeedback message={feedback} />
      </form>
    </section>
    <section className="settings-card" aria-labelledby="settings-appearance">
      <h2 id="settings-appearance" className="settings-card__title">外观</h2>
      <div className="theme-field">
        <label htmlFor="settings-theme">颜色主题</label>
        <SettingsSelect id="settings-theme" value={theme} onChange={setThemePreference} options={[
          { value: "system", label: "跟随系统" },
          { value: "light", label: "浅色" },
          { value: "dark", label: "深色" },
        ]} />
      </div>
    </section>
    <section className="settings-card" aria-labelledby="settings-session">
      <h2 id="settings-session" className="settings-card__title">当前会话</h2>
      <div className="settings-row">
        <strong>退出当前设备</strong>
        <button type="button" className="btn btn--secondary" disabled={loggingOut}
          onClick={async () => { setLoggingOut(true); await logout({ redirectToLogin: true }); }}>
          {loggingOut ? "正在退出…" : "退出登录"}
        </button>
      </div>
    </section>
  </>;
}

export function SecuritySettings() {
  const { handleUnauthenticated } = useApp();
  const [editing, setEditing] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<SettingsMessage>();
  const [saved, setSaved] = useState(false);

  function close() {
    setEditing(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setFeedback(undefined);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setFeedback(undefined);
    const error = !currentPassword ? "请输入当前密码。" : validatePassword(newPassword)
      || (newPassword !== confirmPassword ? "两次输入的新密码不一致。" : null);
    if (error) {
      setFeedback({ error: true, text: error });
      return;
    }
    setBusy(true);
    try {
      await api.updatePassword({ currentPassword, newPassword });
      close();
      setSaved(true);
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setFeedback({ error: true, text: formatErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  return <section className="settings-card" aria-labelledby="settings-login">
    <h2 id="settings-login" className="settings-card__title">登录与会话</h2>
    <div className="settings-row">
      <span><strong>密码</strong><span className="field__hint">修改后，其他设备需要重新登录。</span></span>
      <button type="button" className="btn btn--secondary" onClick={() => { setSaved(false); setEditing(true); }}>修改密码</button>
    </div>
    {saved && <SettingsFeedback message={{ error: false, text: "密码已修改。" }} />}
    {editing && <SettingsDialog title="修改密码" dirty={!!(currentPassword || newPassword || confirmPassword)} busy={busy} onClose={close}
      actions={<button type="submit" form="settings-password" className="btn btn--primary" disabled={busy}>{busy ? "修改中…" : "保存密码"}</button>}>
      <form id="settings-password" className="settings-form" onSubmit={save} noValidate>
        <label className="field">
          <span className="field__label">当前密码</span>
          <input className="input" type="password" autoComplete="current-password" data-settings-autofocus value={currentPassword}
            disabled={busy} onChange={event => setCurrentPassword(event.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">新密码</span>
          <input className="input" type="password" autoComplete="new-password" minLength={8} value={newPassword}
            disabled={busy} onChange={event => setNewPassword(event.target.value)} />
          <span className="field__hint">至少 8 位</span>
        </label>
        <label className="field">
          <span className="field__label">确认新密码</span>
          <input className="input" type="password" autoComplete="new-password" value={confirmPassword}
            disabled={busy} onChange={event => setConfirmPassword(event.target.value)} />
        </label>
        <SettingsFeedback message={feedback} />
      </form>
    </SettingsDialog>}
  </section>;
}
