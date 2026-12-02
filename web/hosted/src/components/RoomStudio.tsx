import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { LiveWorkEdit, LiveWorkSession, Me, RoomWork, Skill, StageSnapshot, StageWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { Stamp } from "../looseleaf/Stamp";
import { RoomContent, type RoomSurface } from "./RoomContent";
import { LiveWorkEditor } from "./LiveWorkEditor";
import { WorkPreview } from "./WorkPreview";
import { RoomWorkbench } from "./RoomWorkbench";

type WorkspaceMode = "closed" | "floating" | "full";

type RoomStudioProps = {
  roomId: string;
  roomName: string;
  liveEdits: LiveWorkEdit[];
  me: Me;
  skills: Skill[];
  isDesktop: boolean;
  connected: boolean;
  canWrite: boolean;
  revision: number;
  surface: RoomSurface;
  open: (surface: RoomSurface) => void;
  onSource: (id: string) => void;
  onUnconfirmed?: (id: string) => void;
  onChatVisible: () => void;
  chat: ReactNode;
};

export function RoomStudio({ roomId, roomName, liveEdits, me, skills, isDesktop, connected, canWrite, revision, surface, open, onSource, onUnconfirmed, onChatVisible, chat }: RoomStudioProps) {
  const [mobilePane, setMobilePane] = useState<"stage" | "chat">("stage");
  const [workspace, setWorkspace] = useState<WorkspaceMode>("closed");
  const [floatingChat, setFloatingChat] = useState(false);
  const [direct, setDirect] = useState<LiveWorkSession | null>(null);
  const [privateBase, setPrivateBase] = useState<RoomWork | null>(null);
  const [working, setWorking] = useState(false);
  const [editError, setEditError] = useState("");
  const [notice, setNotice] = useState("");
  const workspaceTrigger = useRef<HTMLButtonElement>(null);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const full = workspace === "full";
  const showChat = full ? floatingChat : isDesktop || mobilePane === "chat";
  const [operationsOpen, setOperationsOpen] = useState(false);
  const [stage, setStage] = useState<StageSnapshot>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!isDesktop) setFloatingChat(false);
  }, [isDesktop]);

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

  function openWorkspace() {
    setWorkspace("floating");
    requestAnimationFrame(() => workspaceHeading.current?.focus());
  }

  function collapseWorkspace() {
    setWorkspace("closed");
    requestAnimationFrame(() => workspaceTrigger.current?.focus());
  }

  function toggleFull() {
    if (full) setWorkspace("floating");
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

  async function edit(work: StageWork, publicly: boolean) {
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
        setFloatingChat(isDesktop);
        setWorkspace("full");
      } else {
        setPrivateBase(await api.getWork(roomId, work.id, new AbortController().signal));
        setWorkspace("full");
        setFloatingChat(isDesktop);
      }
      requestAnimationFrame(() => workspaceHeading.current?.focus());
    } catch (cause) {
      setEditError(formatErrorMessage(cause));
    } finally {
      setWorking(false);
    }
  }

  return <>
    {!isDesktop && !full && <nav className="studio-tabs" aria-label="房间分区">
      <button type="button" aria-current={mobilePane === "stage" && workspace === "closed" ? "page" : undefined}
        aria-controls="studio-stage" onClick={() => { setMobilePane("stage"); setWorkspace("closed"); }}>作品</button>
      <button type="button" aria-current={mobilePane === "chat" && workspace === "closed" ? "page" : undefined}
        aria-controls="studio-chat" onClick={openChat}>房间聊天</button>
      <button ref={workspaceTrigger} type="button" aria-current={workspace !== "closed" ? "page" : undefined}
        aria-controls="studio-bench" aria-expanded={workspace !== "closed"} onClick={openWorkspace}>我的工作区</button>
    </nav>}
    <div className={`studio-grid${full ? " is-workspace-full" : ""}${full && showChat ? " has-floating-chat" : ""}`}>
      <section id="studio-stage" className="studio-stage" aria-labelledby="studio-stage-title" hidden={full || (!isDesktop && mobilePane !== "stage")}>
        <header className="studio-panel-head studio-stage-head">
          <div className="studio-stage-title">
            <h2 id="studio-stage-title">{roomName}</h2>
            <span className="studio-live" data-connected={connected}><span aria-hidden="true" />{connected ? "实时同步" : "重连中"}</span>
          </div>
          <div className="studio-stage-actions">
            <button type="button" onClick={() => open({ view: "notes" })}>聊天笔记</button>
            <button type="button" aria-pressed={operationsOpen}
              onClick={() => setOperationsOpen(value => !value)}>{operationsOpen ? "返回作品" : "操作记录"}</button>
          </div>
        </header>
        {!operationsOpen && <div className="studio-stage-scroll">
          {error && <p className="room-create__err studio-stage-status" role="alert">{error}{" "}
            <button type="button" className="btn-link" onClick={() => setRefresh(value => value + 1)}>重试</button>
          </p>}
          {!stage && !error && <p className="loading-line studio-stage-status">读取作品…</p>}
          {editError && <p className="room-create__err studio-stage-status" role="alert">{editError}</p>}
          {notice && <p className="studio-stage-status" role="status">{notice}</p>}
          {stage && <>
            {!!stage.pending.length && <div className="studio-stage-activity" role="status">
              {stage.pending.map(operation => <span key={operation.id}><span className="studio-activity-dot" aria-hidden="true" />
                AI 正在处理「{operation.title}」</span>)}
            </div>}
            {stage.works.length ? <div className="studio-works">
              {stage.works.map(work => {
                const editing = liveEdits.find(item => item.baseId === work.id);
                const locked = liveEdits.some(item => item.rootId === work.rootId);
                return <article className={`studio-work${editing ? " is-live-editing" : ""}`} key={work.id}>
                <div className="studio-work__top">
                  {work.adopted
                    ? <Stamp tone="green" seed={work.id} className="studio-work__stamp">当前采用</Stamp>
                    : <span className="studio-work-status">待采用</span>}
                  <div className="studio-work__byline">
                    <span className="studio-work-author">{work.author}</span>
                    <button type="button" className="btn-link btn-link--compact studio-work__link"
                      aria-label={`查看作品版本 ${work.title}`} onClick={() => open({ view: "work", id: work.id })}>查看版本</button>
                  </div>
                </div>
                <h3>{work.title}</h3>
                {work.preview && <div className="studio-work__preview"><WorkPreview text={work.preview} compact /></div>}
                {editing && <div className="studio-work-live" role="status">
                  <strong>{editing.author} 正在编辑 · {editing.section ? `${editing.section} · ` : ""}第 {editing.line} 行</strong>
                  {editing.preview && <p>{editing.preview}</p>}
                </div>}
                {canWrite && <div className="studio-work-edit">
                  <button type="button" className="btn-link btn-link--compact" disabled={working}
                    aria-label={`私下修改 ${work.title}`} onClick={() => void edit(work, false)}>私下修改</button>
                  <button type="button" className="btn-link btn-link--compact" disabled={working || locked}
                    aria-label={`直接编辑 ${work.title}`} onClick={() => void edit(work, true)}>直接编辑</button>
                </div>}
              </article>;
              })}
            </div> : !stage.pending.length && <div className="studio-stage-empty">
              <div className="studio-empty-art" aria-hidden="true"><i /><i /><i /></div>
              <h3>房间还没有作品</h3>
              {canWrite && <button type="button" className="btn btn--primary"
                onClick={() => open({ view: "start", text: "" })}>发起共创</button>}
            </div>}
            {!!stage.works.length && canWrite && <div className="studio-stage-bottom">
              <button type="button" className="btn btn--secondary btn--compact"
                onClick={() => open({ view: "start", text: "" })}>发起共创</button>
            </div>}
          </>}
        </div>}
        <RoomContent roomId={roomId} operationsOpen={operationsOpen} surface={surface} open={open}
          onOperationStarted={() => { setRefresh(value => value + 1); setWorkspace("closed"); setMobilePane("stage"); }}
          onStageRefresh={() => setRefresh(value => value + 1)}
          onUnconfirmed={onUnconfirmed}
          onSource={id => {
            if (full) setFloatingChat(true);
            else { setWorkspace("closed"); setMobilePane("chat"); }
            onSource(id);
          }}
          canWrite={canWrite} revision={revision} />
      </section>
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
      {isDesktop && !full && <div className={`studio-dock${workspace !== "closed" ? " is-obscured" : ""}`} aria-hidden={workspace !== "closed" || undefined}>
        <button ref={workspaceTrigger} type="button" className="btn btn--primary btn--compact"
          tabIndex={workspace !== "closed" ? -1 : undefined}
          aria-controls="studio-bench" aria-expanded={workspace !== "closed"} onClick={openWorkspace}>我的工作区</button>
      </div>}
      <section id="studio-bench" className="studio-bench" aria-labelledby="studio-bench-title" hidden={workspace === "closed"}>
        <header className="studio-panel-head studio-bench-head">
          <div className="studio-bench-heading">
            <h2 id="studio-bench-title" ref={workspaceHeading} tabIndex={-1}>{direct ? "直接编辑" : "我的工作区"}</h2>
            <span className="studio-private">{direct ? "房间成员实时可见" :
              <><span className="studio-lock" aria-hidden="true" />仅自己可见</>}</span>
          </div>
          <div className="studio-bench-window">
            {full && !showChat && <button ref={chatToggle} type="button" className="btn btn--secondary btn--compact"
              aria-controls="studio-chat" onClick={openChat}>显示聊天</button>}
            <button type="button" className="btn btn--secondary btn--compact"
              onClick={toggleFull}>{full ? "还原浮窗" : "全屏"}</button>
            <button type="button" className="btn btn--ghost btn--compact" onClick={collapseWorkspace}>收起</button>
          </div>
        </header>
        <div className="studio-bench-private" hidden={Boolean(direct)}>
          <RoomWorkbench roomId={roomId} me={me} skills={skills} isDesktop={isDesktop} canWrite={canWrite}
            works={stage?.works ?? []} seed={privateBase} onPublished={() => setRefresh(value => value + 1)} />
        </div>
        {direct && <LiveWorkEditor key={direct.id} roomId={roomId} session={direct} canWrite={canWrite}
          onEnd={() => { setDirect(null); collapseWorkspace(); }} onPublished={() => {
            setNotice("已发布新版本，等待采用。");
            setDirect(null);
            setRefresh(value => value + 1);
            setMobilePane("stage");
            collapseWorkspace();
          }} />}
      </section>
    </div>
  </>;
}
