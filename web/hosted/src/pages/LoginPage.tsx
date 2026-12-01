import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError } from "../api/types";
import { BrandMark } from "../components/BrandMark";
import { Tape } from "../components/PaperProps";
import { Ink } from "../ink";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";

type LoginPageProps = {
  next: string | null;
};

export function LoginPage({ next }: LoginPageProps) {
  const { sessionExpiredNotice, clearSessionExpiredNotice, completeAuth } = useApp();
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedName = nickname.normalize("NFKC").trim();
    if (!trimmedName || !password) {
      setError("请输入昵称和密码。");
      return;
    }

    setSubmitting(true);
    try {
      const { me } = await api.login({ nickname: trimmedName, password });
      clearSessionExpiredNotice();
      await completeAuth(me, next ?? "/");
    } catch (err) {
      if (isApiError(err) && err.code === "bad_credentials") {
        setError(err.message || "昵称或密码不对。");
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
        <section className="entry-card ink-host" aria-labelledby="login-title">
          <Tape position="top" />
          <Ink seed="login-card" shape="rect" radius={4} className="ink-frame--pencil" />

          {sessionExpiredNotice ? (
            <div className="alert alert--warn" role="status">
              登录已过期，请重新登录
            </div>
          ) : null}

          <h1 id="login-title" className="entry-title">
            <span className="hi-title">登录</span>
          </h1>

          {error ? (
            <div className="alert alert--danger" role="alert">
              {error}
            </div>
          ) : null}

          <form className="form-stack" onSubmit={handleSubmit} noValidate>
            <div className="field">
              <label className="field__label" htmlFor="login-nickname">
                昵称
              </label>
              <span className="ink-input ink-host">
                <Ink seed="login-nick-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="login-nickname"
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
              <label className="field__label" htmlFor="login-password">
                密码
              </label>
              <span className="ink-input ink-host">
                <Ink seed="login-pass-in" shape="rect" radius={6} className="ink-frame--pencil" />
                <input
                  id="login-password"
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
              <Ink seed="login-submit" shape="rect" radius={6} className="ink-frame--ink" />
              <span className="btn__label">{submitting ? "正在登录…" : "登录"}</span>
            </button>
          </form>

          <p className="entry-foot">
            这里不开放注册。新成员的账号在打开邀请链接时创建：已有成员进入房间，点右上角的「邀请」生成链接，发给你即可。
          </p>
        </section>
      </div>
    </main>
  );
}
