import { useState, type FormEvent } from "react";
import {
  DEFAULT_ROOM_AUTO,
  type AutoPreviewEvent,
  type Message,
  type Role,
  type RoomAutoState,
} from "../api/types";
import { Tape } from "../components/PaperProps";
import type { AutoNoChangeNotice } from "../state/useRoom";
import { AutoLiveNote, AutoNoChangeNote, AutoSkeleton } from "./AutoLiveNote";
import { AutoPreviewBlocks } from "./AutoPreviewBlocks";
import { MAX_TITLE_LENGTH } from "./blocks";
import { errorMessage } from "./useArtifact";
import "./stage.css";

type EmptyStageProps = {
  role: Role;
  auto?: RoomAutoState;
  autoPreview?: AutoPreviewEvent | null;
  autoNoChangeNotice?: AutoNoChangeNotice | null;
  messages?: Message[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onCreate: (title: string) => Promise<unknown>;
};

export function EmptyStage({
  role,
  auto,
  autoPreview,
  autoNoChangeNotice,
  messages,
  loading,
  error,
  onRetry,
  onCreate,
}: EmptyStageProps) {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const autoHintVisible = !!auto?.enabled && auto.status !== "unavailable";
  const autoActive = auto?.status === "pending" || auto?.status === "working";
  const showGhostPreview = !loading && !error && !!autoPreview && autoPreview.artifactId === null;
  const showGhostPaper =
    showGhostPreview ||
    (!loading &&
      !error &&
      autoActive &&
      !!auto?.likely &&
      (auto?.messageIds.length ?? 0) > 0);
  const showWatchingText = !loading && !error && autoActive && !showGhostPaper;
  const liveNoteAuto: RoomAutoState = auto ?? {
    ...DEFAULT_ROOM_AUTO,
    status: "working",
    phase: "writing",
  };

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

  if (showGhostPaper) {
    const firstBlock = showGhostPreview ? autoPreview?.blocks[0] : undefined;
    const previewTitle = showGhostPreview ? (autoPreview?.title ?? "") : "";
    const previewTitleInDoc =
      !!previewTitle &&
      firstBlock?.type === "heading" &&
      firstBlock.text.trim() === `# ${previewTitle}`;

    return (
      <section className="cc-stage cs-empty-stage cs-empty-stage--ghost" aria-label="作品舞台">
        <div className="cs-stage-scroll">
          <div className="cs-ghost-sheet">
            <Tape position="top" />
            <AutoLiveNote
              auto={liveNoteAuto}
              messages={messages}
              phaseOverride={showGhostPreview ? "writing" : undefined}
            />
            <div className="cs-ghost-heading">
              <p className="cs-document-context cs-ghost-context">AI 正在起草方案</p>
              {showGhostPreview && autoPreview ? (
                previewTitle && !previewTitleInDoc ? (
                  <h1 className="cs-ghost-title">
                    <span className="cs-swipe">{previewTitle}</span>
                  </h1>
                ) : !previewTitle && autoPreview.blocks.length === 0 ? (
                  <div className="cs-ghost-title-skel" aria-hidden="true" />
                ) : null
              ) : (
                <div className="cs-ghost-title-skel" aria-hidden="true" />
              )}
            </div>
            <div className="cs-ghost-body">
              {showGhostPreview && autoPreview ? (
                <AutoPreviewBlocks headBlocks={[]} preview={autoPreview} compactGutter />
              ) : (
                <AutoSkeleton inset={false} />
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="cc-stage cs-empty-stage" aria-label="作品舞台">
      <div className="cs-empty-wrap">
        {autoNoChangeNotice && !loading && !error && (
          <AutoNoChangeNote notice={autoNoChangeNotice} />
        )}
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
              {showWatchingText && (
                <div className="cs-auto-watching cs-auto-watching--empty" role="status" aria-live="polite">
                  <span className="cs-auto-watching__dot" aria-hidden="true" />
                  <span>AI 在看新消息</span>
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
      </div>
    </section>
  );
}
