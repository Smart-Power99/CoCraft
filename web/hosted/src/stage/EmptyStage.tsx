import { useState, type FormEvent } from "react";
import type { Role, RoomAutoState } from "../api/types";
import { Tape } from "../components/PaperProps";
import { MAX_TITLE_LENGTH } from "./blocks";
import { errorMessage } from "./useArtifact";
import "./stage.css";

type EmptyStageProps = {
  role: Role;
  auto?: RoomAutoState;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCreate: (title: string) => Promise<unknown>;
};

export function EmptyStage({ role, auto, loading, error, onRetry, onCreate }: EmptyStageProps) {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const autoHintVisible = !!auto?.enabled && auto.status !== "unavailable";
  const autoWorking = auto?.status === "working";

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setSubmitError("先给作品起个标题吧。");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onCreate(trimmed);
      setTitle("");
      setCreating(false);
    } catch (err) {
      setSubmitError(errorMessage(err, "新建作品失败，请重试。"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="cc-stage cs-empty-stage" aria-label="作品舞台">
      <div className="cs-empty-card">
        <Tape position="top" />
        {loading ? (
          <p role="status" className="cs-caption">
            正在读取作品列表…
          </p>
        ) : error ? (
          <div className="cs-empty-body">
            <p role="alert" className="cs-error">
              {error}
            </p>
            <button type="button" className="cs-button cs-primary" onClick={onRetry}>
              重试
            </button>
          </div>
        ) : (
          <div className="cs-empty-body">
            {autoWorking && (
              <div className="cs-auto-working" role="status" aria-live="polite">
                <span className="cs-auto-working__dot" aria-hidden="true" />
                <span>AI 正在根据聊天整理…</span>
              </div>
            )}
            <h2>
              <span className="cs-swipe">这个房间还没有作品。</span>
            </h2>
            {autoHintVisible && (
              <p className="cs-empty-auto-hint">
                也可以直接聊，AI 会把聊到的安排自动整理成方案
              </p>
            )}
            {role === "viewer" ? (
              <p className="cs-caption">等房主或编辑成员新建作品后，就可以在这里一起查看。</p>
            ) : creating ? (
              <form
                className="cs-empty-form"
                onSubmit={(event) => void handleSubmit(event)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setCreating(false);
                    setSubmitError(null);
                  }
                }}
              >
                <label className="cs-field-label">
                  作品标题
                  <input
                    type="text"
                    className="cs-text-input"
                    placeholder="例如：周末野餐活动方案"
                    maxLength={MAX_TITLE_LENGTH}
                    autoFocus
                    disabled={submitting}
                    value={title}
                    onChange={(event) => {
                      setTitle(event.target.value);
                      setSubmitError(null);
                    }}
                  />
                </label>
                {submitError && (
                  <p role="alert" className="cs-error">
                    {submitError}
                  </p>
                )}
                <div className="cs-actions">
                  <button
                    type="submit"
                    className="cs-button cs-primary"
                    disabled={submitting || !title.trim()}
                  >
                    {submitting ? "正在创建…" : "创建作品"}
                  </button>
                  <button
                    type="button"
                    className="cs-button cs-quiet"
                    disabled={submitting}
                    onClick={() => {
                      setCreating(false);
                      setSubmitError(null);
                    }}
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <div className="cs-empty-actions">
                <p className="cs-caption">新建一份空白作品，大家就能在舞台上一起草拟、对比和推上去。</p>
                <button
                  type="button"
                  className="cs-button cs-primary"
                  onClick={() => setCreating(true)}
                >
                  新建空白作品
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
