import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError } from "../api/types";
import { BrandMark } from "../components/BrandMark";
import { Tape } from "../components/PaperProps";
import { Ink } from "../ink";
import { navigate } from "../lib/router";
import { formatErrorMessage, validateNickname, validatePassword } from "../lib/validation";
import { useApp } from "../state/AppContext";

export function SetupPage() {
  const { needsSetup, markSetupComplete, completeAuth } = useApp();
  const [code, setCode] = useState("");
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!needsSetup) {
      navigate("/login", { replace: true });
    }
  }, [needsSetup]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setError("请输入服务器启动日志里的设置码。");
      return;
    }
    const nickErr = validateNickname(nickname);
    if (nickErr) {
      setError(nickErr);
      return;
    }
    const passErr = validatePassword(password);
    if (passErr) {
      setError(passErr);
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致，请重新确认。");
      return;
    }

    setSubmitting(true);
    try {
      const { me } = await api.postSetup({
        code: trimmedCode,
        nickname: nickname.normalize("NFKC").trim(),
        password,
      });
      await completeAuth(me, "/");
    } catch (err) {
      if (isApiError(err) && err.code === "setup_done") {
        markSetupComplete();
        navigate("/login", { replace: true });
        return;
      }
      if (isApiError(err) && err.code === "setup_code_invalid") {
        setError(err.message || "设置码不对，请看服务器启动日志。");
      } else {
        setError(formatErrorMessage(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="entry-page">
      <div className="entry-wrap">
        <div className="entry-brand">
          <BrandMark />
        </div>
        <section className="entry-card ink-host" aria-labelledby="setup-title">
          <Tape position="top" />
          <Ink seed="setup-card" shape="rect" radius={4} className="ink-frame--pencil" />
          <h1 id="setup-title" className="entry-title">
            <span className="hi-title">创建管理员</span>
          </h1>
          <p className="entry-desc">
            这台服务器上还没有账号。请输入启动日志里的设置码，然后创建第一个账号。之后新成员通过邀请链接加入，不开放注册。
          </p>

          {error ? (
            <div className="alert alert--danger" role="alert">
              {error}
            </div>
          ) : null}

          <form className="form-stack" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label className="field__label" htmlFor="setup-code">
                设置码
              </label>
              <span className="ink-input ink-host">
                <Ink seed="setup-code-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="setup-code"
                  className="input input--mono"
                  type="text"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="例如 ABCD-EFGH"
                  required
                />
              </span>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="setup-nickname">
                昵称
              </label>
              <span className="ink-input ink-host">
                <Ink seed="setup-nick-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="setup-nickname"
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
              <label className="field__label" htmlFor="setup-password">
                密码
              </label>
              <span className="ink-input ink-host">
                <Ink seed="setup-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="setup-password"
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
              <label className="field__label" htmlFor="setup-confirm">
                确认密码
              </label>
              <span className="ink-input ink-host">
                <Ink seed="setup-confirm-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="setup-confirm"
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
              <Ink seed="setup-submit" shape="rect" radius={6} className="ink-frame--ink" />
              <span className="btn__label">{submitting ? "正在创建…" : "创建并进入"}</span>
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
