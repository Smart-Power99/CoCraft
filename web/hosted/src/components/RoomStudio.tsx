import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type {
  AutoPreview,
  LiveWorkEdit,
  LiveWorkSession,
  Me,
  Message,
  RoomAuto,
  RoomWork,
  RunTask,
  Skill,
  StageSnapshot,
  StageWork,
} from "../api/types";
import { generateClientId } from "../lib/id";
import {
  diffMarkdownBlocks,
  stripLeadingTitle,
  type DiffedMarkdownBlock,
} from "../lib/markdownBlocks";
import { formatAiTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import { Stamp } from "../looseleaf/Stamp";
import type { AutoDoneSignal, AutoNoticeState, UndoAutoResult } from "../state/useRoom";
import {
  AutoDiffBlocks,
  AutoEditingBanner,
  AutoFailedNote,
  AutoGhostSheet,
  AutoLiveNote,
  AutoNoChangeNote,
  AutoPreviewBlocks,
  AutoSkeleton,
} from "./AutoStageFeedback";
import { LiveWorkEditor } from "./LiveWorkEditor";
import { PanelResizeHandle } from "./PanelResizeHandle";
import { RoomContent, type RoomSurface } from "./RoomContent";
import { useApp } from "../state/AppContext";
import { RoomWorkbench } from "./RoomWorkbench";
import { TaskSummary } from "./RoomTasks";
import { WorkPreview } from "./WorkPreview";

type WorkspaceMode = "closed" | "drawer" | "full";

type RoomStudioProps = {
  roomId: string;
  roomName: string;
  liveEdits: LiveWorkEdit[];
  me: Me;
  skills: Skill[];
  isDesktop: boolean;
  connected: boolean;
  canWrite: boolean;
  isOwner: boolean;
  activeRuns: (RunTask & { question?: string })[];
  revision: number;
  auto: RoomAuto;
  autoPreview: AutoPreview | null;
  autoNoChangeNotice: AutoNoticeState | null;
  autoFailedNotice: AutoNoticeState | null;
  lastAutoDone: AutoDoneSignal | null;
  messages: Message[];
  surface: RoomSurface;
  open: (surface: RoomSurface) => void;
  onSource: (id: string) => void;
  onUnconfirmed?: (id: string) => void;
  onChatVisible: () => void;
  onReferenceWork: (work: Pick<RoomWork, "id" | "title">) => void;
  onUndoAuto: (versionId: string) => Promise<UndoAutoResult>;
  chat: ReactNode;
};

function isAutoOrigin(work: StageWork): boolean {
  return work.origin === "auto" || work.author === "CoCraft AI";
}

function formatWorkTime(work: StageWork): string {
  const iso = work.adopted ? (work.adoptedAt || work.createdAt) : work.createdAt;
  return iso ? formatAiTime(iso) : "";
}

export function RoomStudio({
  roomId,
  roomName,
  liveEdits,
  me,
  skills,
  isDesktop,
  connected,
  canWrite,
  isOwner,
  activeRuns,
  revision,
  auto,
  autoPreview,
  autoNoChangeNotice,
  autoFailedNotice,
  lastAutoDone,
  messages,
  surface,
  open,
  onSource,
  onUnconfirmed,
  onChatVisible,
  onReferenceWork,
  onUndoAuto,
  chat,
}: RoomStudioProps) {
  const { managedTools } = useApp();
  const [mobilePane, setMobilePane] = useState<"stage" | "chat">("stage");
  const [workspace, setWorkspace] = useState<WorkspaceMode>("closed");
  const [floatingChat, setFloatingChat] = useState(false);
  const [direct, setDirect] = useState<LiveWorkSession | null>(null);
  const [privateBase, setPrivateBase] = useState<RoomWork | null>(null);
  const [working, setWorking] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const workspaceTrigger = useRef<HTMLButtonElement>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const full = workspace === "full";
  const showStage = !full && (isDesktop || mobilePane === "stage");
  const showChat = full ? floatingChat : isDesktop || mobilePane === "chat";
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [stage, setStage] = useState<StageSnapshot>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selectedRootId, setSelectedRootId] = useState<string | null>(null);
  const [fallbackTexts, setFallbackTexts] = useState<Record<string, string>>({});
  const [flashDiff, setFlashDiff] = useState<{
    workId: string;
    blocks: DiffedMarkdownBlock[];
  } | null>(null);

  const lastKnownTextByRootRef = useRef<Map<string, { workId: string; text: string }>>(new Map());
  const handledAutoDoneSeqRef = useRef<number>(0);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isDesktop) setFloatingChat(false);
  }, [isDesktop]);

  useEffect(() => {
    setSelectedRootId(null);
    setFallbackTexts({});
    setFlashDiff(null);
    lastKnownTextByRootRef.current.clear();
    handledAutoDoneSeqRef.current = 0;
  }, [roomId]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api.getStage(roomId, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setStage(data);
      setError("");
    }).catch(cause => {
      if (!controller.signal.aborted) setError(formatErrorMessage(cause));
    });
    return () => controller.abort();
  }, [roomId, revision, refresh]);

  const { adoptedWorks, pendingWorks, tabWorks, activeWork, sidePendingWorks } = useMemo(() => {
    const works = stage?.works ?? [];
    const adopted = works.filter((w) => w.adopted);
    const pending = works.filter((w) => !w.adopted);
    if (adopted.length > 0) {
      const current = adopted.find((w) => w.rootId === selectedRootId) ?? adopted[0]!;
      return {
        adoptedWorks: adopted,
        pendingWorks: pending,
        tabWorks: adopted,
        activeWork: current,
        sidePendingWorks: pending,
      };
    }
    if (pending.length > 0) {
      const roots = pending.filter((work, index) => pending.findIndex(other => other.rootId === work.rootId) === index);
      const current = roots.find((w) => w.rootId === selectedRootId) ?? roots[0]!;
      return {
        adoptedWorks: adopted,
        pendingWorks: pending,
        tabWorks: roots,
        activeWork: current,
        sidePendingWorks: pending.filter((w) => w.id !== current.id),
      };
    }
    return {
      adoptedWorks: adopted,
      pendingWorks: pending,
      tabWorks: [] as StageWork[],
      activeWork: null as StageWork | null,
      sidePendingWorks: [] as StageWork[],
    };
  }, [selectedRootId, stage]);

  // 如果 AI 总结刚刚更新或新建了某作品，切到那个作品
  useEffect(() => {
    if (!lastAutoDone || lastAutoDone.outcome !== "changed" || !lastAutoDone.versionId || !stage) {
      return;
    }
    const target = stage.works.find((w) => w.id === lastAutoDone.versionId);
    if (target && target.rootId !== selectedRootId) {
      setSelectedRootId(target.rootId);
    }
  }, [lastAutoDone, selectedRootId, stage]);

  // 兜底：若当前展示的作品在 stage 响应里没带全文 text（例如待采用版或旧后端），自动读完整文本
  useEffect(() => {
    if (!activeWork || activeWork.text !== undefined || fallbackTexts[activeWork.id] !== undefined) {
      return;
    }
    const controller = new AbortController();
    api.getWork(roomId, activeWork.id, controller.signal).then((work) => {
      if (controller.signal.aborted) return;
      setFallbackTexts((prev) => ({ ...prev, [work.id]: work.text }));
    }).catch(() => {
      // 保留 preview 显示，不阻塞界面
    });
    return () => controller.abort();
  }, [activeWork, fallbackTexts, roomId]);

  const activeRawText = activeWork
    ? (activeWork.text ?? fallbackTexts[activeWork.id] ?? activeWork.preview)
    : "";
  const activeBodyText = useMemo(
    () => (activeWork ? stripLeadingTitle(activeRawText, activeWork.title) : ""),
    [activeRawText, activeWork],
  );
  const activeHasFullText = Boolean(
    activeWork && (activeWork.text !== undefined || fallbackTexts[activeWork.id] !== undefined),
  );

  // auto.done changed 后短暂高亮改动的块
  useEffect(() => {
    if (!activeWork || !activeHasFullText) return;
    const prevEntry = lastKnownTextByRootRef.current.get(activeWork.rootId);

    if (
      lastAutoDone &&
      lastAutoDone.outcome === "changed" &&
      lastAutoDone.versionId === activeWork.id &&
      handledAutoDoneSeqRef.current !== lastAutoDone.seq
    ) {
      handledAutoDoneSeqRef.current = lastAutoDone.seq;
      const prevText = prevEntry && prevEntry.workId !== activeWork.id ? prevEntry.text : null;
      const diffed = diffMarkdownBlocks(prevText, activeBodyText);
      if (diffed.some((b) => b.state !== "same")) {
        setFlashDiff({ workId: activeWork.id, blocks: diffed });
        if (flashTimerRef.current !== null) {
          window.clearTimeout(flashTimerRef.current);
        }
        flashTimerRef.current = window.setTimeout(() => {
          flashTimerRef.current = null;
          setFlashDiff((cur) => (cur?.workId === activeWork.id ? null : cur));
        }, 4000);
      }
    }

    lastKnownTextByRootRef.current.set(activeWork.rootId, {
      workId: activeWork.id,
      text: activeBodyText,
    });
  }, [activeBodyText, activeHasFullText, activeWork, lastAutoDone]);

  const isAutoActive = auto.status === "pending" || auto.status === "working";
  const isUserEditing = Boolean(direct) || Boolean(privateBase) || workspace !== "closed";
  const isAutoWriting = Boolean(autoPreview) || (auto.status === "working" && auto.phase === "writing");
  const showEditingAutoBanner = isUserEditing && isAutoWriting;
  const showHeaderWatching = isAutoActive && !auto.likely && !autoPreview;

  function collapseWorkspace() {
    setWorkspace("closed");
    requestAnimationFrame(() => workspaceTrigger.current?.focus());
  }

  function toggleFull() {
    if (full) setWorkspace("drawer");
    else {
      setFloatingChat(isDesktop);
      setWorkspace("full");
      if (isDesktop) onChatVisible();
    }
  }

  function openChat() {
    if (full) setFloatingChat(true);
    else {
      setWorkspace("closed");
      setMobilePane("chat");
    }
    onChatVisible();
  }

  async function edit(work: Pick<StageWork, "id">, publicly: boolean) {
    setEditError("");
    setNotice("");
    if (direct) {
      setEditError("请先结束当前的直接编辑。");
      return;
    }
    setWorking(true);
    try {
      if (publicly) {
        const session = await api.startLiveEdit(roomId, { id: generateClientId(), baseId: work.id });
        setDirect(session);
      } else {
        setPrivateBase(await api.getWork(roomId, work.id, new AbortController().signal));
      }
      setMobilePane("stage");
      setWorkspace(isDesktop ? "drawer" : "full");
      requestAnimationFrame(() => workspaceTrigger.current?.focus());
    } catch (cause) {
      setEditError(formatErrorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  const showEmptyGhost = Boolean(
    stage &&
    stage.works.length === 0 &&
    !stage.pending.length &&
    ((autoPreview && autoPreview.workId === null) ||
      (isAutoActive && auto.likely && !auto.workId)),
  );

  const showNewDraftGhostAbovePending = Boolean(
    stage &&
    adoptedWorks.length === 0 &&
    pendingWorks.length > 0 &&
    !isUserEditing &&
    ((autoPreview && autoPreview.workId === null) ||
      (isAutoActive && auto.likely && !auto.workId)),
  );

  const activeEditing = activeWork ? liveEdits.find((item) => item.baseId === activeWork.id) : undefined;
  const activeLocked = activeWork ? liveEdits.some((item) => item.rootId === activeWork.rootId) : false;
  const autoTargetsActive = Boolean(
    activeWork && (!auto.workId || auto.workId === activeWork.id),
  );
  const previewTargetsActive = Boolean(
    activeWork &&
    autoPreview &&
    (autoPreview.workId === activeWork.id || (autoPreview.workId === null && adoptedWorks.length === 0)),
  );
  const showActivePreview = Boolean(!isUserEditing && previewTargetsActive && autoPreview);
  const showActiveLiveNote = Boolean(
    !showNewDraftGhostAbovePending &&
    (showActivePreview || (isAutoActive && auto.likely && autoTargetsActive)),
  );
  const showActiveSkeleton = Boolean(
    !showActivePreview && isAutoActive && auto.likely && autoTargetsActive && !isUserEditing,
  );
  const activeDiffBlocks =
    !showActivePreview && flashDiff && activeWork && flashDiff.workId === activeWork.id
      ? flashDiff.blocks
      : null;

  return <>
    {!isDesktop && !full && <nav className="studio-tabs" aria-label="房间分区">
      <button type="button" aria-current={mobilePane === "stage" ? "page" : undefined}
        aria-controls="studio-stage" onClick={() => setMobilePane("stage")}>作品</button>
      <button type="button" aria-current={mobilePane === "chat" ? "page" : undefined}
        aria-controls="studio-chat" onClick={openChat}>房间聊天</button>
    </nav>}
    <div className={`studio-grid is-workspace-${workspace}${full && showChat ? " has-floating-chat" : ""}`}>
      <section id="studio-stage" className="studio-stage" aria-label={`${roomName} · 作品`} hidden={!showStage}>
        <header className="studio-panel-head studio-stage-head">
          <div className="studio-stage-title">
            <h2 id="studio-stage-title">作品</h2>
            <span className="studio-live" data-connected={connected}><span aria-hidden="true" />{connected ? "实时同步" : "重连中"}</span>
            {showHeaderWatching && (
              <span className="stage-auto-watching" role="status" aria-live="polite">
                <span className="stage-auto-watching__dot" aria-hidden="true" />
                <span>AI 在看新消息</span>
              </span>
            )}
          </div>
          <div className="studio-stage-actions">
            <button type="button" onClick={() => open({ view: "candidates" })}>候选列表</button>
            <button type="button" onClick={() => open({ view: "favorites" })}>我的收藏</button>
            <button type="button" onClick={() => open({ view: "notes" })}>聊天笔记</button>
            <button type="button" aria-pressed={operationsOpen}
              onClick={() => setOperationsOpen(value => !value)}>{operationsOpen ? "返回作品" : "操作记录"}</button>
          </div>
        </header>
        {!operationsOpen && showEditingAutoBanner && workspace === "closed" && <AutoEditingBanner />}
        {!operationsOpen && <div className="studio-stage-scroll">
          {managedTools && <div className="studio-stage-status studio-goal">
            {stage?.goal?.text && <h3>共同目标</h3>}
            {stage?.goal?.text && <p className="room-goal-text">{stage.goal.text}</p>}
            <div className="studio-goal__actions">
              {stage?.goal && (isOwner || stage.goal.revision > 0) &&
                <button type="button" className="btn-link" onClick={() => open({ view: "goal" })}>
                  {isOwner ? stage.goal.text ? "编辑目标" : "添加目标" : "目标记录"}
                </button>}
              {stage?.tasks && (canWrite || stage.tasks.length > 0) &&
                <button type="button" className="btn-link" onClick={() => open({ view: "tasks" })}>
                  {stage.tasks.length ? "全部任务" : "新建任务"}
                </button>}
              <button type="button" className="btn-link" onClick={() => open({ view: "progress" })}>看看别人做了什么</button>
            </div>
            {stage?.tasks && <TaskSummary tasks={stage.tasks} open={open} />}
          </div>}
          {error && <p className="room-create__err studio-stage-status" role="alert">{error}{" "}
            <button type="button" className="btn-link" onClick={() => setRefresh(value => value + 1)}>重试</button>
          </p>}
          {!stage && !error && <p className="loading-line studio-stage-status">读取作品…</p>}
          {editError && <p className="room-create__err studio-stage-status" role="alert">{editError}</p>}
          {notice && <p className="studio-stage-status" role="status">{notice}</p>}
          {stage && <>
            {(stage.pending.length > 0 || activeRuns.length > 0) && <div className="studio-stage-activity" role="status">
              {stage.pending.filter(operation => !activeRuns.some(run => run.aiMessageId === operation.id)).map(operation => <span key={operation.id}><span className="studio-activity-dot" aria-hidden="true" />
                AI 正在处理「{operation.title}」</span>)}
              {activeRuns.map(run => <span key={run.runId}><span className="studio-activity-dot" aria-hidden="true" />
                {run.status === "SUSPENDED" ? "AI 等待继续" : run.status === "QUEUED" || run.status === "CREATED" ? "AI 正在排队"
                  : run.status === "CANCELLING" ? "AI 正在停止" : run.purpose ? "AI 正在创作" : "AI 正在回复"}
                {run.question ? `「${Array.from(run.question).slice(0, 48).join("")}${Array.from(run.question).length > 48 ? "…" : ""}」` : ""}
              </span>)}
            </div>}

            {stage.works.length === 0 ? (
              showEmptyGhost ? (
                <AutoGhostSheet auto={auto} autoPreview={autoPreview} messages={messages} />
              ) : !stage.pending.length ? (
                <div className="stage-sheet-wrap stage-sheet-wrap--empty">
                  {autoNoChangeNotice && <AutoNoChangeNote notice={autoNoChangeNotice} />}
                  {autoFailedNotice && <AutoFailedNote notice={autoFailedNotice} />}
                  <div className="studio-stage-empty">
                    <div className="studio-empty-art" aria-hidden="true"><i /><i /><i /></div>
                    <h3>房间还没有作品</h3>
                    {auto.enabled && auto.status !== "unavailable" && (
                      <p className="stage-empty-auto-hint">也可以直接聊，AI 会把聊到的安排自动总结成方案</p>
                    )}
                    {canWrite && <button type="button" className="btn btn--primary"
                      onClick={() => open({ view: "start", text: "" })}>发起共创</button>}
                  </div>
                </div>
              ) : null
            ) : activeWork ? (
              <div className="stage-sheet-wrap">
                {(tabWorks.length > 1 || canWrite) && (
                  <div className="stage-work-bar">
                    {tabWorks.length > 1 ? (
                      <div className="stage-work-tabs" role="tablist" aria-label="切换房间作品">
                        {tabWorks.map((item) => {
                          const selected = item.rootId === activeWork.rootId;
                          const itemAutoActive = isAutoActive && auto.likely && auto.workId === item.id;
                          return (
                            <button
                              key={item.rootId}
                              type="button"
                              role="tab"
                              aria-selected={selected}
                              className={`stage-work-tab${selected ? " is-active" : ""}`}
                              onClick={() => setSelectedRootId(item.rootId)}
                            >
                              {itemAutoActive && <span className="stage-work-tab__dot" aria-hidden="true" />}
                              <span>{item.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : <span />}
                    {canWrite && (
                      <button
                        type="button"
                        className="btn btn--secondary btn--compact"
                        onClick={() => open({ view: "start", text: "" })}
                      >
                        发起共创
                      </button>
                    )}
                  </div>
                )}

                {showNewDraftGhostAbovePending ? (
                  <AutoGhostSheet auto={auto} autoPreview={autoPreview} messages={messages} />
                ) : showActiveLiveNote ? (
                  <AutoLiveNote
                    auto={auto}
                    messages={messages}
                    phaseOverride={showActivePreview ? "writing" : undefined}
                  />
                ) : autoNoChangeNotice ? (
                  <AutoNoChangeNote notice={autoNoChangeNotice} />
                ) : autoFailedNotice ? (
                  <AutoFailedNote notice={autoFailedNotice} />
                ) : null}

                <article
                  className={`stage-sheet${activeEditing ? " is-live-editing" : ""}`}
                  aria-label={activeWork.title}
                >
                  <header className="stage-sheet__header">
                    <div className="stage-sheet__top">
                      <div className="stage-sheet__meta">
                        {activeWork.adopted ? (
                          <Stamp tone="green" seed={activeWork.id} className="studio-work__stamp">
                            当前采用
                          </Stamp>
                        ) : (
                          <span className="studio-work-status">待采用</span>
                        )}
                        {isAutoOrigin(activeWork) ? (
                          <>
                            <span className="stage-sheet__origin">CoCraft AI 总结</span>
                            {formatWorkTime(activeWork) && (
                              <span className="ll-num">{formatWorkTime(activeWork)}</span>
                            )}
                          </>
                        ) : activeWork.adopted && activeWork.adoptedBy ? (
                          <>
                            <span className="ll-num">
                              {activeWork.adoptedBy} 采用
                              {activeWork.adoptedAt ? ` · ${formatAiTime(activeWork.adoptedAt)}` : ""}
                            </span>
                            {activeWork.author && activeWork.author !== activeWork.adoptedBy && (
                              <span>作者 {activeWork.author}</span>
                            )}
                          </>
                        ) : (
                          <span className="ll-num">
                            {activeWork.author}
                            {formatWorkTime(activeWork) ? ` · ${formatWorkTime(activeWork)}` : ""}
                          </span>
                        )}
                      </div>

                      <div className="stage-sheet__actions">
                        <button
                          type="button"
                          className="btn-link btn-link--compact"
                          aria-label={`查看作品版本 ${activeWork.title}`}
                          onClick={() => open({ view: "work", id: activeWork.id })}
                        >
                          查看版本{activeWork.versionCount ? `（${activeWork.versionCount}）` : ""}
                        </button>
                        {canWrite && (
                          <>
                            <button
                              type="button"
                              className="btn-link btn-link--compact"
                              disabled={working}
                              aria-label={`私下修改 ${activeWork.title}`}
                              onClick={() => void edit(activeWork, false)}
                            >
                              私下修改
                            </button>
                            <button
                              type="button"
                              className="btn-link btn-link--compact"
                              disabled={working || activeLocked}
                              aria-label={`直接编辑 ${activeWork.title}`}
                              onClick={() => void edit(activeWork, true)}
                            >
                              直接编辑
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <h3 className="stage-sheet__title">
                      {showActivePreview && autoPreview?.title.trim()
                        ? autoPreview.title.trim()
                        : activeWork.title}
                    </h3>
                  </header>

                  {activeEditing && (
                    <div className="studio-work-live" role="status">
                      <strong>
                        {activeEditing.author} 正在编辑 ·{" "}
                        {activeEditing.section ? `${activeEditing.section} · ` : ""}
                        第 {activeEditing.line} 行
                      </strong>
                      {activeEditing.preview && <p>{activeEditing.preview}</p>}
                    </div>
                  )}

                  <div className="stage-sheet__body">
                    {showActivePreview && autoPreview ? (
                      <AutoPreviewBlocks preview={autoPreview} />
                    ) : activeDiffBlocks ? (
                      <AutoDiffBlocks blocks={activeDiffBlocks} />
                    ) : activeBodyText.trim() ? (
                      <WorkPreview text={activeBodyText} mimeType={activeWork.mimeType} />
                    ) : (
                      <p className="stage-sheet__empty-text">这份方案暂时还没有正文内容。</p>
                    )}
                    {showActiveSkeleton && <AutoSkeleton />}
                  </div>
                </article>

                {sidePendingWorks.length > 0 && (
                  <section className="stage-pending-section" aria-label="待采用版本">
                    <div className="stage-pending-section__head">
                      <h4 className="stage-pending-section__title">
                        待采用的新版本（{sidePendingWorks.length}）
                      </h4>
                    </div>
                    <div className="stage-pending-list">
                      {sidePendingWorks.map((item) => {
                        const editing = liveEdits.find((e) => e.baseId === item.id);
                        const isSameRoot = item.rootId === activeWork.rootId;
                        return (
                          <article
                            key={item.id}
                            className={`stage-pending-card${editing ? " is-live-editing" : ""}`}
                          >
                            <div className="stage-pending-card__top">
                              <span className="stage-pending-card__tag">
                                {isSameRoot ? "新改版 · 待采用" : "待采用"}
                              </span>
                              <span className="ll-num">
                                {isAutoOrigin(item) ? "CoCraft AI 总结" : item.author}
                                {item.createdAt ? ` · ${formatAiTime(item.createdAt)}` : ""}
                              </span>
                            </div>
                            <h5 className="stage-pending-card__title">{item.title}</h5>
                            {item.preview && (
                              <p className="stage-pending-card__preview">
                                {item.preview.replace(/[#*_`>\-\n]+/g, " ").trim()}
                              </p>
                            )}
                            {editing && (
                              <div className="studio-work-live" role="status">
                                <strong>{editing.author} 正在编辑 · 第 {editing.line} 行</strong>
                              </div>
                            )}
                            <div className="stage-pending-card__foot">
                              <span className="studio-work-author">
                                {item.versionCount ? `共 ${item.versionCount} 版` : ""}
                              </span>
                              <button
                                type="button"
                                className="stage-pending-card__btn"
                                aria-label={`看看待采用版本 ${item.title}`}
                                onClick={() => open({ view: "work", id: item.id })}
                              >
                                看看
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            ) : null}
          </>}
        </div>}
        <RoomContent
          roomId={roomId}
          memberId={me.id}
          operationsOpen={operationsOpen}
          surface={surface}
          open={open}
          onOperationStarted={() => { setRefresh(value => value + 1); setWorkspace("closed"); setMobilePane("stage"); }}
          onPrivateWork={id => { open(null); void edit({ id }, false); }}
          onReferenceWork={work => { onReferenceWork(work); openChat(); }}
          onStageRefresh={() => setRefresh(value => value + 1)}
          onUnconfirmed={onUnconfirmed}
          onSource={id => {
            if (full) setFloatingChat(true);
            else { setWorkspace("closed"); setMobilePane("chat"); }
            onSource(id);
          }}
          onUndoAuto={async (versionId) => {
            const result = await onUndoAuto(versionId);
            if (result.ok) setRefresh((value) => value + 1);
            return result;
          }}
          canWrite={canWrite}
          isOwner={isOwner}
          tasks={stage?.tasks}
          works={stage?.works ?? []}
          activeRuns={activeRuns}
          creationEnabled={stage?.creationEnabled === true}
          revision={revision}
        />
      </section>
      {isDesktop && showChat && <PanelResizeHandle label="调整房间聊天宽度"
        controls="studio-chat" axis="x" sizeProperty="--studio-chat-size" fromEnd />}
      <section id="studio-chat" className="studio-chat" aria-labelledby="studio-chat-title" hidden={!showChat}>
        <header className="studio-panel-head studio-chat-head">
          <h2 id="studio-chat-title">房间聊天</h2>
          {full && <button type="button" className="btn btn--ghost btn--compact" onClick={() => {
            setFloatingChat(false);
            requestAnimationFrame(() => chatToggle.current?.focus());
          }}>收起聊天</button>}
        </header>
        {chat}
      </section>
      {showStage && workspace === "drawer" && <PanelResizeHandle label="调整我的工作区高度"
        controls="studio-bench" axis="y" sizeProperty="--studio-bench-size" fromEnd />}
      <section id="studio-bench" className="studio-bench" aria-labelledby="studio-bench-title" hidden={!full && !showStage}>
        <header className="studio-panel-head studio-bench-head">
          <div className="studio-bench-heading">
            <h2 id="studio-bench-title">
              <button ref={workspaceTrigger} type="button" className="studio-bench-toggle"
                aria-controls="studio-bench-content" aria-expanded={workspace !== "closed"}
                onClick={() => workspace === "closed" ? setWorkspace(isDesktop ? "drawer" : "full") : collapseWorkspace()}>
                <span className="studio-bench-chevron" aria-hidden="true" />
                {direct && workspace !== "closed" ? "直接编辑" : "我的工作区"}
              </button>
            </h2>
            {workspace !== "closed" && <span className="studio-private">{direct ? "房间成员实时可见" :
              <><span className="studio-lock" aria-hidden="true" />仅自己可见</>}</span>}
          </div>
          {workspace !== "closed" && <div className="studio-bench-window">
            {full && !showChat && <button ref={chatToggle} type="button" className="btn btn--secondary btn--compact"
              aria-controls="studio-chat" onClick={openChat}>显示聊天</button>}
            <button type="button" className="btn btn--secondary btn--compact"
              onClick={toggleFull}>{full ? "还原抽屉" : "全屏"}</button>
          </div>}
        </header>
        <div id="studio-bench-content" className="studio-bench-content" hidden={workspace === "closed"}>
          {showEditingAutoBanner && <AutoEditingBanner />}
          <div className="studio-bench-private" hidden={Boolean(direct)}>
            <RoomWorkbench roomId={roomId} me={me} skills={skills} isDesktop={isDesktop} canWrite={canWrite}
              works={stage?.works ?? []} seed={privateBase} revision={revision} onPublished={() => setRefresh(value => value + 1)} />
          </div>
          {direct && <LiveWorkEditor key={direct.id} roomId={roomId} session={direct} canWrite={canWrite}
            onEnd={() => { setDirect(null); collapseWorkspace(); }} onPublished={() => {
              setNotice("已发布新版本，等待采用。");
              setDirect(null);
              setRefresh(value => value + 1);
              setMobilePane("stage");
              collapseWorkspace();
            }} />}
        </div>
      </section>
    </div>
  </>;
}
