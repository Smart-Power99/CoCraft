import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Block, DiffEntry } from "../api/artifacts";
import type { Role, UserRef } from "../api/types";
import { MAX_BLOCKS, newBlockId, restoreBlock } from "./blocks";
import { ConflictPanel } from "./ConflictPanel";
import { OriginalNote, type NotePosition } from "./OriginalNote";
import { InsertGap, StageBlock } from "./StageBlock";
import { useArtifact } from "./useArtifact";
import { authorName, useStageDocument } from "./useStageDocument";
import { useEditingPresence, useStagePresence } from "./useStagePresence";
import "./stage.css";

export type StageProps = {
  roomId: string;
  role: Role;
  me: UserRef;
  artifactId: string;
  onDraftModeChange?: (inDraft: boolean) => void;
};

type Artifact = ReturnType<typeof useArtifact>;

function DraftBar({
  artifact,
  changed,
  canPush,
}: {
  artifact: Artifact;
  changed: number;
  canPush: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const { action, actionError, data, draft, saveError, saveStatus } = artifact;
  if (!data || !draft) return null;
  const behind = data.head.n > draft.baseN;
  const saving =
    saveStatus === "saving" ? "保存中…" : saveStatus === "failed" ? "保存失败" : "已保存";

  return (
    <div className="cs-push-wrap">
      <footer className="cs-push">
        <div className="cs-push-status">
          <span aria-live="polite">
            基于 v{draft.baseN} · 改了 {changed} 块 · {saving}
          </span>
          {behind && <strong>主线已经到 v{data.head.n} 了</strong>}
          {saveError && (
            <div className="cs-actions">
              <span role="alert" className="cs-error">
                {saveError}
              </span>
              <button
                type="button"
                className="cs-button"
                disabled={!!action}
                onClick={() => void artifact.flushDraft()}
              >
                重试
              </button>
            </div>
          )}
          {actionError && (
            <span role="alert" className="cs-error">
              {actionError}
            </span>
          )}
        </div>
        <div className="cs-actions cs-push-actions">
          {confirm ? (
            <>
              <span>丢弃这份草稿？</span>
              <button
                type="button"
                className="cs-button cs-danger"
                disabled={!!action}
                onClick={() => void artifact.discardDraft()}
              >
                {action === "discard" ? "正在丢弃…" : "确认丢弃"}
              </button>
              <button
                type="button"
                className="cs-button"
                disabled={!!action}
                onClick={() => setConfirm(false)}
              >
                取消
              </button>
            </>
          ) : (
            <>
              <input
                type="text"
                className="cs-push-note"
                aria-label="推送说明（选填）"
                placeholder="改了什么（选填）"
                maxLength={120}
                disabled={!!action}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
              {behind && (
                <button
                  type="button"
                  className="cs-button cs-primary"
                  disabled={!!action}
                  onClick={() => void artifact.syncDraft("rebase")}
                >
                  {action === "rebase" ? "正在合并…" : "先合并主线"}
                </button>
              )}
              <button
                type="button"
                className={`cs-button${behind ? "" : " cs-primary"}`}
                disabled={!!action || !canPush}
                onClick={() => void artifact.syncDraft("push", { message })}
              >
                {action === "push" ? "正在推送…" : "推上去"}
              </button>
              <button
                type="button"
                className="cs-button cs-danger"
                disabled={!!action}
                onClick={() => setConfirm(true)}
              >
                丢弃草稿
              </button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}

function useNotice(newVersion: Artifact["newVersion"]) {
  const [hidden, setHidden] = useState<string | null>(null);
  const version = newVersion?.version.id;
  const dated = newVersion?.receivedAt;
  useEffect(() => {
    if (!version || dated === undefined) return;
    const timer = setTimeout(() => setHidden(version), Math.max(0, dated + 5_000 - Date.now()));
    return () => clearTimeout(timer);
  }, [dated, version]);
  return newVersion && hidden !== version && Date.now() < newVersion.receivedAt + 5_000
    ? newVersion
    : null;
}

export function Stage(props: StageProps) {
  return <StageSurface key={JSON.stringify([props.roomId, props.artifactId])} {...props} />;
}

function StageSurface({ roomId, role, me, artifactId, onDraftModeChange }: StageProps) {
  const artifact = useArtifact(roomId, artifactId);
  const work = useStageDocument(artifactId, artifact);
  const { view, data, draft, showChanges } = artifact;
  const notice = useNotice(artifact.newVersion);
  const scroll = useRef<HTMLDivElement>(null);
  const mainView = useRef<HTMLButtonElement>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [insertAfter, setInsertAfter] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState<NotePosition | null>(null);
  const canEdit = role !== "viewer" && !!data && data.role !== "viewer";
  const draftView = view === "draft";
  const watchView = view.startsWith("draft:");
  const historic = view.startsWith("version:");
  const conflict =
    artifact.conflict?.action === "undo"
      ? artifact.conflict
      : draftView
        ? artifact.conflict
        : null;
  const canChange = canEdit && !!draft && draftView && !conflict;
  const blockId = canChange && draft.blocks.some(({ id }) => id === editingId) ? editingId : null;
  const canInsert = canChange && draft.blocks.length < MAX_BLOCKS;
  const changes =
    draftView && work.baseBlocks
      ? work.entries.filter(({ status }) => status !== "same").length
      : (draft?.changed ?? 0);
  const flashing = view === "head" && !!notice && Date.now() < notice.receivedAt + 3_000;

  useStagePresence(roomId, artifactId, view, blockId, !!data);
  const editingPresence = useEditingPresence(data?.presence, artifactId, me.id);

  useEffect(() => {
    onDraftModeChange?.(canChange || !!conflict);
  }, [canChange, conflict, onDraftModeChange]);

  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, 0);
    setEditingId(null);
    setInsertAfter(undefined);
    setNote(null);
  }, [view]);

  const fallbackFocus = useCallback(() => mainView.current, []);
  const openOriginal = (entry: DiffEntry, trigger: HTMLElement) =>
    setNote({ entry, trigger, baseline: work.baseline ?? null });
  const editBlock = (id: string) => {
    setEditingId(id);
    setInsertAfter(undefined);
  };
  const finish = (id: string) => {
    setEditingId(null);
    window.requestAnimationFrame(() => {
      const block = Array.from(
        scroll.current?.querySelectorAll<HTMLElement>("[data-stage-block]") ?? [],
      ).find((node) => node.dataset.stageBlock === id);
      block?.focus({ preventScroll: true });
    });
  };

  function insert(after: string | null, type: "heading" | "paragraph") {
    let id: string | undefined;
    artifact.updateBlocks((blocks) => {
      if (blocks.length >= MAX_BLOCKS) return blocks;
      const position = after === null ? 0 : blocks.findIndex((block) => block.id === after) + 1;
      if (after && position < 1) return blocks;
      id = newBlockId(blocks);
      const block: Block = { id, type, text: type === "heading" ? "## 新标题" : "" };
      return [...blocks.slice(0, position), block, ...blocks.slice(position)];
    });
    setInsertAfter(undefined);
    if (id) editBlock(id);
  }

  function move(id: string, step: number) {
    artifact.updateBlocks((blocks) => {
      const index = blocks.findIndex((block) => block.id === id);
      const target = index + step;
      if (index < 0 || target < 0 || target >= blocks.length) return blocks;
      const reordered = [...blocks];
      [reordered[index], reordered[target]] = [reordered[target]!, reordered[index]!];
      return reordered;
    });
  }

  function renderGap(after: string | null) {
    if (!canInsert || artifact.action) return null;
    const open = insertAfter === after;
    return (
      <InsertGap
        after={after}
        open={open}
        onToggle={() => setInsertAfter(open ? undefined : after)}
        onOpen={() => setInsertAfter(after)}
        onClose={() => setInsertAfter(undefined)}
        onInsert={(type) => insert(after, type)}
      />
    );
  }

  const originalBlocks = work.baseBlocks;
  const firstBlock = work.entries.find(({ to }) => !!to)?.to;
  const titleInDocument =
    firstBlock?.type === "heading" && firstBlock.text.trim() === `# ${work.title}`;
  const selectedName = watchView
    ? `围观${work.watchName ? ` ${work.watchName}` : ""}`
    : `v${view.slice(8)}`;

  return (
    <section className="cc-stage" aria-label="作品舞台">
      <header className="cs-toolbar">
        <div className="cs-view-tabs" role="group" aria-label="舞台视图">
          <button
            ref={mainView}
            type="button"
            className="cs-button"
            aria-pressed={view === "head"}
            onClick={() => artifact.selectView("head")}
          >
            主线
          </button>
          {canEdit && (
            <button
              type="button"
              className="cs-button"
              aria-pressed={draftView}
              onClick={() => artifact.openDraft(me)}
              disabled={!!artifact.action}
            >
              {draft ? `我的草稿 · ${changes} 处` : "开始改"}
            </button>
          )}
          {(watchView || historic) && (
            <span className="cs-active-view">
              <span>{selectedName}</span>
              <button
                type="button"
                className="cs-button cs-quiet"
                aria-label={`关闭${selectedName}`}
                onClick={() => {
                  artifact.selectView("head");
                  mainView.current?.focus();
                }}
              >
                ×
              </button>
            </span>
          )}
        </div>
        <div className="cs-view-options">
          <button
            type="button"
            className="cs-button cs-quiet cs-diff-toggle"
            aria-pressed={showChanges}
            onClick={() => artifact.setShowChanges(!showChanges)}
            disabled={!data || !!conflict}
          >
            <span className="cs-switch" aria-hidden="true" />
            显示改动
          </button>
        </div>
      </header>
      {conflict ? (
        <ConflictPanel
          key={`${conflict.action}:${conflict.head.id}:${conflict.blocks.map(({ blockId }) => blockId).join(",")}`}
          conflict={conflict}
          disabled={!canEdit || !!artifact.action}
          working={!!artifact.action}
          error={artifact.actionError}
          onSubmit={(resolutions) => {
            if (conflict.action === "undo") {
              void artifact.undo(conflict.versionN, resolutions);
            } else {
              void artifact.syncDraft(conflict.action, { resolutions });
            }
          }}
          onReturn={artifact.closeConflicts}
        />
      ) : (
        <>
          <div className="cs-canvas">
            <div className="cs-stage-scroll" ref={scroll}>
              <div className="cs-sheet">
                {artifact.error && (
                  <div className="cs-actions cs-error" role="alert">
                    {artifact.error}
                    <button
                      type="button"
                      className="cs-button"
                      onClick={() => void artifact.refresh()}
                    >
                      重试
                    </button>
                  </div>
                )}
                {work.error && (
                  <div className="cs-actions cs-error" role="alert">
                    {work.error}
                    <button type="button" className="cs-button" onClick={work.retry}>
                      重试
                    </button>
                  </div>
                )}
                {!data && !artifact.error && (
                  <p role="status" className="cs-sheet-inset cs-caption">
                    正在打开作品…
                  </p>
                )}
                {data && work.watchMissing && (
                  <div className="cs-sheet-inset cs-watch-ended" role="status">
                    <p>对方已推送或丢弃了这份草稿。</p>
                    <button
                      type="button"
                      className="cs-button"
                      onClick={() => artifact.selectView("head")}
                    >
                      回到主线
                    </button>
                  </div>
                )}
                {data && !work.watchMissing && (
                  <>
                    <div className="cs-sheet-inset cs-document-heading">
                      <p className="cs-document-context">
                        {watchView
                          ? `你在看 ${work.watchName ?? "对方"} 的草稿（只读）`
                          : draftView
                            ? `我的草稿 · 基于 v${draft?.baseN ?? data.head.n}`
                            : historic
                              ? `版本 ${selectedName}（只读）`
                              : `主线 v${data.head.n}`}
                      </p>
                      {work.title && !titleInDocument && (
                        <h1>
                          <span className="cs-swipe">{work.title}</span>
                        </h1>
                      )}
                    </div>
                    {work.busy && (
                      <p role="status" className="cs-sheet-inset cs-caption">
                        正在打开内容…
                      </p>
                    )}
                    {!work.busy && !work.error && !work.entries.length && (
                      <div className="cs-sheet-inset cs-empty-blocks">
                        <p className="cs-caption">还没有内容。</p>
                        {canInsert && (
                          <div className="cs-actions">
                            <button
                              type="button"
                              className="cs-button"
                              onClick={() => insert(null, "paragraph")}
                            >
                              ＋ 加一段
                            </button>
                            <button
                              type="button"
                              className="cs-button"
                              onClick={() => insert(null, "heading")}
                            >
                              ＋ 加标题
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <div className="cs-blocks" key={view === "head" ? data.head.id : view}>
                      {renderGap(null)}
                      {work.entries.map((entry) => {
                        const id = entry.id;
                        const index = canChange
                          ? draft.blocks.findIndex((block) => block.id === id)
                          : -1;
                        return (
                          <Fragment key={id}>
                            <StageBlock
                              entry={entry}
                              showChanges={showChanges}
                              flashing={flashing}
                              presence={editingPresence.get(id)}
                              findAuthor={work.findAuthor}
                              onOriginal={openOriginal}
                              edit={
                                canChange && index >= 0
                                  ? {
                                      active: blockId === id,
                                      disabled: !!artifact.action,
                                      canInsert,
                                      canMoveUp: index > 0,
                                      canMoveDown: index < draft.blocks.length - 1,
                                      begin: () => editBlock(id),
                                      finish: () => finish(id),
                                      insert: () => setInsertAfter(id),
                                      write: (text) =>
                                        artifact.updateBlocks((blocks) =>
                                          blocks.map((block) =>
                                            block.id === id ? { ...block, text } : block,
                                          ),
                                        ),
                                      remove: () => {
                                        artifact.updateBlocks((blocks) =>
                                          blocks.filter((block) => block.id !== id),
                                        );
                                        setEditingId(null);
                                      },
                                      move: (step) => move(id, step),
                                    }
                                  : undefined
                              }
                            />
                            {entry.to && renderGap(id)}
                          </Fragment>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
            {notice && (
              <aside className="cs-new-version" aria-live="polite">
                <p>
                  {authorName(notice.version.author, notice.version.authorKind)} 推了 v
                  {notice.version.n}
                  {notice.version.message ? `：${notice.version.message}` : ""}
                </p>
                <button
                  type="button"
                  className="cs-button cs-quiet"
                  onClick={() => {
                    artifact.selectView(`version:${notice.version.n}`, true);
                  }}
                >
                  看改动
                </button>
              </aside>
            )}
          </div>
          {canChange && <DraftBar artifact={artifact} changed={changes} canPush={work.canPush} />}
        </>
      )}
      {note && (
        <OriginalNote
          key={note.entry.id}
          {...note}
          fallback={fallbackFocus}
          onClose={() => setNote(null)}
          onEdit={
            canChange && !artifact.action && note.entry.to
              ? () => {
                  const id = note.entry.id;
                  setNote(null);
                  editBlock(id);
                }
              : undefined
          }
          onRestore={
            canChange && !artifact.action && originalBlocks && (note.entry.to || canInsert)
              ? () => {
                  artifact.updateBlocks((blocks) =>
                    restoreBlock(blocks, originalBlocks, note.entry),
                  );
                  setEditingId(null);
                  setNote(null);
                }
              : undefined
          }
        />
      )}
    </section>
  );
}
