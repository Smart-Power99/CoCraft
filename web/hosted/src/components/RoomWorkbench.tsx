import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Me, RoomWork, RunSnapshot, Skill, StageWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { useRoom } from "../state/useRoom";
import { useApp } from "../state/AppContext";
import { Composer } from "./Composer";
import { WorkPreview } from "./WorkPreview";
import { Timeline } from "./Timeline";
import { TaskMemoryControl } from "./TaskMemoryControl";

type WorkbenchProps = {
  roomId: string;
  me: Me;
  skills: Skill[];
  isDesktop: boolean;
  canWrite: boolean;
  works: StageWork[];
  seed: RoomWork | null;
  revision: number;
  onPublished: () => void;
};

export function RoomWorkbench(props: WorkbenchProps) {
  const { roomId } = props;
  const [chatId, setChatId] = useState<string | null>();
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api.getWorkbench(roomId, controller.signal)
      .then(({ chat }) => { if (!controller.signal.aborted) setChatId(chat?.id ?? null); })
      .catch(cause => { if (!controller.signal.aborted) setError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, readAttempt]);

  async function open() {
    setOpening(true);
    setError("");
    try {
      const { chat } = await api.openWorkbench(roomId);
      setChatId(chat.id);
    } catch (cause) {
      setError(formatErrorMessage(cause));
    } finally {
      setOpening(false);
    }
  }

  return <>
    {chatId ? <WorkbenchThread {...props} chatId={chatId} /> : (
      <div className="studio-bench-empty">
        {chatId === null && <>
          <p>和 Agent 一起创作，或从房间作品带入一份副本。</p>
          <button type="button" className="btn btn--primary btn--compact" disabled={opening}
            onClick={() => void open()}>{opening ? "正在打开…" : "开始创作"}</button>
        </>}
        {chatId === undefined && !error && <p className="loading-line">读取工作区…</p>}
        {error && <p className="room-create__err" role="alert">{error} {chatId === undefined &&
          <button type="button" className="btn-link" onClick={() => setReadAttempt(count => count + 1)}>重试</button>}</p>}
      </div>
    )}
  </>;
}

function WorkbenchThread({ chatId, roomId, me, skills, isDesktop, canWrite, works, seed, revision, onPublished }: WorkbenchProps & { chatId: string }) {
  const chat = useRoom(chatId);
  const { managedTools } = useApp();
  const [roomSkills, setRoomSkills] = useState<Skill[]>([]);
  useEffect(() => {
    if (!managedTools) return;
    const controller = new AbortController();
    api.getSkills(roomId, controller.signal).then(({ skills: scoped }) => {
      if (!controller.signal.aborted) setRoomSkills(scoped);
    }).catch(() => {
      if (!controller.signal.aborted) setRoomSkills([]);
    });
    return () => controller.abort();
  }, [managedTools, roomId, skills]);
  const visibleSkills = managedTools ? roomSkills : skills;
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const [replyError, setReplyError] = useState("");
  const [baseId, setBaseId] = useState(seed?.id ?? "");
  const [base, setBase] = useState<RoomWork | null>(seed);
  const [baseError, setBaseError] = useState("");
  const [compare, setCompare] = useState(Boolean(seed));
  const [editing, setEditing] = useState(Boolean(seed));
  const [manualText, setManualText] = useState<string | undefined>(seed?.text);
  const [pendingSeed, setPendingSeed] = useState<RoomWork | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState("");
  const [publishError, setPublishError] = useState("");
  const [contextNotice, setContextNotice] = useState<RunSnapshot["contextNotice"]>();
  const request = useRef<{ key: string; clientId: string } | null>(null);
  const seenSeed = useRef(seed);
  const draft = chat.messages.slice().reverse()
    .find(message => message.kind === "ai" && message.status === "done" && message.text.trim());
  const text = manualText ?? draft?.text ?? "";
  const comparison = compare && base?.id === baseId ? base : null;
  const newVersionKey = JSON.stringify([undefined, text]);
  const updateVersionKey = JSON.stringify([baseId, text]);
  const currentPublished = published === newVersionKey || published === updateVersionKey;
  const contextRunId = chat.activeRuns.at(-1)?.runId ?? draft?.data?.runId;
  const adopted = base?.rootId && works.find(work => work.rootId === base.rootId && work.adopted);
  const staleBase = base?.id === baseId && (base.staleBase || (base.adopted && adopted && adopted.id !== baseId));

  useEffect(() => {
    setContextNotice(undefined);
    if (!contextRunId || !chat.runApi) return;
    const controller = new AbortController();
    api.getRun(contextRunId, controller.signal).then(({ run }) => {
      if (!controller.signal.aborted) setContextNotice(run.contextNotice);
    }).catch(() => {});
    return () => controller.abort();
  }, [contextRunId, chat.runApi, revision]);

  useEffect(() => {
    if (!seed || seenSeed.current === seed) return;
    seenSeed.current = seed;
    if (manualText !== undefined && manualText !== seed.text) setPendingSeed(seed);
    else loadSeed(seed);
  }, [seed, manualText]);

  useEffect(() => {
    if (!compare || !baseId) return;
    const controller = new AbortController();
    setBaseError("");
    api.getWork(roomId, baseId, controller.signal)
      .then(work => { if (!controller.signal.aborted) setBase(work); })
      .catch(cause => { if (!controller.signal.aborted) setBaseError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, baseId, compare]);

  function loadSeed(work: RoomWork) {
    setManualText(work.text);
    setBase(work);
    setBaseId(work.id);
    setEditing(true);
    setCompare(true);
    setPendingSeed(null);
    setPublishError("");
  }

  async function publish(update = false) {
    if (!text.trim() || !canWrite || publishing || (update && !comparison)) return;
    const target = update ? baseId : undefined;
    const key = JSON.stringify([target, text]);
    if (published === key) return;
    request.current = request.current?.key === key ? request.current : { key, clientId: generateClientId() };
    setPublishing(true);
    setPublishError("");
    try {
      await api.submitWorkbenchDraft(roomId, { text, clientId: request.current.clientId,
        ...(manualText === undefined && draft && { draftId: draft.id }), ...(target ? { baseId: target } : {}) });
      setPublished(key);
      onPublished();
    } catch (cause) {
      setPublishError(formatErrorMessage(cause));
    } finally {
      setPublishing(false);
    }
  }

  if (chat.loading) return <p className="studio-bench-empty loading-line">加载个人对话…</p>;
  if (!chat.room || chat.loadError || chat.revoked) return <div className="studio-bench-empty">
    <p className="room-create__err" role="alert">{chat.loadError ?? "无法打开个人对话。"}</p>
    <button type="button" className="btn btn--secondary btn--compact" onClick={() => void chat.reload()}>重试</button>
  </div>;

  return <div className="studio-bench-body has-draft">
    <div className="studio-agent-thread">
      {chat.runApi && <TaskMemoryControl sessionId={chatId} />}
      {chat.connectionStatus === "reconnecting" && <p className="status-banner status-banner--warn" role="status">个人对话正在重连…</p>}
      {replyError && <p className="status-banner status-banner--warn" role="alert">{replyError}</p>}
      {chat.stopError && <p className="status-banner status-banner--warn" role="alert">{chat.stopError}</p>}
      <Timeline roomId={chatId} ownerId={me.id} myUserId={me.id} myRole="owner" privateChat
        skills={visibleSkills} messages={chat.messages} pendingMessages={chat.pendingMessages} hasMore={chat.hasMore}
        loadingMore={chat.loadingMore} hasStreamingAi={chat.streamingAiMessages.length > 0}
        stoppingIds={chat.stoppingIds}
        scrollRef={scrollRef} isNearBottomRef={nearBottom} onLoadOlder={chat.loadOlderMessages}
        onRetryPending={id => void chat.retryPendingMessage(id)}
        onStopAi={chat.stopAi}
        onSend={async text => {
          const result = await chat.sendMessage(text, true, me.skillPreferences.defaultSkill, undefined, [],
            chat.runApi ? baseId || undefined : undefined);
          if (!result.ok) throw new Error(result.networkError ? "发送未确认，请在原消息重试。" : result.error.message);
        }}
        onRetryAi={async id => {
          setReplyError("");
          const error = await chat.retryAi(id);
          if (error) setReplyError(formatErrorMessage(error));
        }} />
      <Composer me={me} role="owner" skills={visibleSkills} isDesktop={isDesktop} roomId={roomId} privateChat
        placeholder="和 Agent 创作…" streamingAiMessages={chat.streamingAiMessages}
        runApi={chat.runApi} activeRuns={chat.activeRuns}
        stoppingIds={chat.stoppingIds} onStopAi={chat.stopAi}
        onSend={(text, askAi, skill, effort, attachments) => chat.sendMessage(text, askAi, skill, effort, attachments,
          chat.runApi ? baseId || undefined : undefined)}
        onFocusInput={() => {
          if (nearBottom.current) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
        }} />
    </div>
    <section
      className="studio-draft"
      aria-label="个人草稿"
      onDragOver={event => {
        if (Array.from(event.dataTransfer.types).includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "none";
        }
      }}
      onDrop={event => {
        if (Array.from(event.dataTransfer.types).includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className="studio-draft__head">
        <h3>我的草稿</h3>
        <div className="studio-draft-actions">
          {draft && manualText !== undefined && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => {
              if (manualText !== draft.text && !window.confirm("用最新 Agent 回复替换当前草稿？")) return;
              setManualText(undefined);
            }}>用 Agent 回复</button>}
          <button type="button" className="btn btn--secondary btn--compact" aria-pressed={editing}
            onClick={() => setEditing(value => !value)}>{editing ? "预览" : "编辑内容"}</button>
          {(works.length > 0 || baseId) && <button type="button" className="btn btn--secondary btn--compact"
            aria-expanded={compare} onClick={() => setCompare(value => !value)}>{canWrite ? "更新版本" : "对照版本"}</button>}
          {canWrite && <button type="button" className="btn btn--primary btn--compact"
            disabled={publishing || !text.trim() || published === newVersionKey}
            onClick={() => void publish()}>{publishing ? "保存中…" : "发布版本"}</button>}
        </div>
      </div>
      {(staleBase || contextNotice) && <p className="status-banner status-banner--warn" role="status">
        {contextNotice?.accessChanged ? "已失去房间版本访问权限。" :
          contextNotice?.goalChanged && contextNotice?.versionChanged ? "共享目标和采用版本已更新，草稿仍沿用原基线。" :
          contextNotice?.goalChanged ? "共享目标已更新，草稿仍沿用原基线。" : "采用版本已更新，草稿仍沿用原基线。"}
      </p>}
      {pendingSeed && <div className="studio-draft__head">
        <span>带入「{pendingSeed.title}」的版本</span>
        <button type="button" className="btn btn--secondary btn--compact" onClick={() => {
          if (text && text !== pendingSeed.text && !window.confirm("用这个版本替换当前草稿？")) return;
          loadSeed(pendingSeed);
        }}>载入副本</button>
      </div>}
      {compare && <div className="studio-version-tools">
        <select className="input" aria-label="选择对照版本" value={baseId} disabled={publishing}
          onChange={event => { setBaseId(event.target.value); setPublishError(""); }}>
          <option value="">选择作品版本</option>
          {baseId && !works.some(work => work.id === baseId) && <option value={baseId}>{base?.title ?? "已选版本"}</option>}
          {works.map(work => <option key={work.id} value={work.id}>{work.title} · {work.adopted ? "已采用" : "待采用"}</option>)}
        </select>
        {canWrite && <button type="button" className="btn btn--primary btn--compact"
          disabled={publishing || !text.trim() || !comparison || published === updateVersionKey}
          onClick={() => void publish(true)}>确认更新</button>}
      </div>}
      <div className={`studio-draft__sheets${compare && baseId ? " is-comparing" : ""}`}>
        {compare && baseId && <div className="studio-draft__sheet">
          <h4>房间版本</h4>
          {baseError ? <p className="room-create__err" role="alert">{baseError}</p> :
            comparison ? <WorkPreview text={comparison.text} /> : <p role="status">读取版本…</p>}
        </div>}
        <div className={`studio-draft__sheet${editing ? " is-editing" : ""}`}>
          {editing ? <textarea aria-label="编辑私人草稿" className="input studio-work-editor"
            placeholder="输入内容、媒体链接或 HTML 代码块…" value={text} maxLength={30_000}
            onChange={event => { setManualText(event.target.value); setPublishError(""); }} /> :
            text ? <WorkPreview text={text} /> : <p className="studio-empty-copy">草稿会显示在这里。</p>}
        </div>
      </div>
      {(publishError || currentPublished) && <div className="studio-draft__footer">
        {publishError ? <p className="room-create__err" role="alert">{publishError}</p> :
          <p role="status">已发布，等待采用</p>}
      </div>}
    </section>
  </div>;
}
