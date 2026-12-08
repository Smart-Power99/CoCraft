import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Me, PrivateDraft, RoomWork, RunSnapshot, Skill, StageWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { useRoom } from "../state/useRoom";
import { useApp } from "../state/AppContext";
import { Dialog } from "./RoomDialog";
import { ImageCreation } from "./ImageCreation";
import { Composer } from "./Composer";
import { WorkPreview } from "./WorkPreview";
import { Timeline } from "./Timeline";
import { TaskMemoryControl } from "./TaskMemoryControl";
import { RequestError } from "./RequestError";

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
  const seedId = props.seed?.id;
  const [initialDraft, setInitialDraft] = useState<PrivateDraft>();
  const [chatId, setChatId] = useState<string | null>();
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    const read = seedId ? api.openWorkbench(roomId, controller.signal) : api.getWorkbench(roomId, controller.signal);
    read
      .then(({ chat, draft }) => {
        if (controller.signal.aborted) return;
        setInitialDraft(draft);
        setChatId(chat?.id ?? null);
      })
      .catch(cause => { if (!controller.signal.aborted) setError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, readAttempt, seedId]);

  async function open() {
    setOpening(true);
    setError("");
    try {
      const { chat, draft } = await api.openWorkbench(roomId);
      setInitialDraft(draft);
      setChatId(chat.id);
    } catch (cause) {
      setError(formatErrorMessage(cause));
    } finally {
      setOpening(false);
    }
  }

  return <>
    {chatId ? <WorkbenchThread key={chatId} {...props} initialDraft={initialDraft} chatId={chatId} /> : (
      <div className="studio-bench-empty">
        {chatId === null && !seedId && <>
          <p>先私下试做，或从房间作品带入一份副本。</p>
          <button type="button" className="btn btn--primary btn--compact" disabled={opening}
            onClick={() => void open()}>{opening ? "正在打开…" : "开始创作"}</button>
        </>}
        {!chatId && (chatId === undefined || seedId) && !error && <p className="loading-line">读取工作区…</p>}
        {error && <p className="room-create__err" role="alert">{error} {(chatId === undefined || seedId) &&
          <button type="button" className="btn-link" onClick={() => setReadAttempt(count => count + 1)}>重试</button>}</p>}
      </div>
    )}
  </>;
}

function WorkbenchThread({ initialDraft, chatId, roomId, me, skills, isDesktop, canWrite, works, seed, revision, onPublished }: WorkbenchProps & { chatId: string; initialDraft?: PrivateDraft }) {
  const chat = useRoom(chatId);
  const { managedTools } = useApp();
  const [roomSkills, setRoomSkills] = useState<Skill[]>([]);
  const [roomSkillsError, setRoomSkillsError] = useState("");
  const [roomSkillsAttempt, setRoomSkillsAttempt] = useState(0);
  useEffect(() => {
    if (!managedTools) return;
    const controller = new AbortController();
    setRoomSkillsError("");
    api.getSkills(roomId, controller.signal).then(({ skills: scoped }) => {
      if (!controller.signal.aborted) setRoomSkills(scoped);
    }).catch(error => {
      if (!controller.signal.aborted) { setRoomSkills([]); setRoomSkillsError(formatErrorMessage(error)); }
    });
    return () => controller.abort();
  }, [managedTools, roomId, skills, roomSkillsAttempt]);
  const visibleSkills = managedTools ? roomSkills : skills;
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const [replyError, setReplyError] = useState("");
  const [baseId, setBaseId] = useState(initialDraft ? initialDraft.baseId ?? "" : seed?.id ?? "");
  const [comparisonId, setComparisonId] = useState(baseId);
  const [base, setBase] = useState<RoomWork | null>(initialDraft ? null : seed);
  const [baseError, setBaseError] = useState("");
  const [compare, setCompare] = useState(isDesktop && Boolean(initialDraft?.baseId || seed));
  const [mobilePane, setMobilePane] = useState<"chat" | "draft">(initialDraft || seed ? "draft" : "chat");
  const [editing, setEditing] = useState(Boolean(seed));
  const [manualText, setManualText] = useState<string | undefined>(initialDraft?.text ?? seed?.text);
  const [pendingSeed, setPendingSeed] = useState<RoomWork | null>(initialDraft && seed && initialDraft.baseId !== seed.id ? seed : null);
  const [saved, setSaved] = useState(initialDraft);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [share, setShare] = useState<{ text: string; baseId?: string; draftId?: string; imageIds: string[] } | null>(null);
  const [sourceDraftId, setSourceDraftId] = useState<string>();
  const [publishing, setPublishing] = useState(false);
  const [published, setPublished] = useState("");
  const [publishError, setPublishError] = useState("");
  const [contextNotice, setContextNotice] = useState<RunSnapshot["contextNotice"]>();
  const request = useRef<{ key: string; clientId: string } | null>(null);
  const seenSeed = useRef(seed);
  const draft = chat.messages.slice().reverse()
    .find(message => message.kind === "ai" && message.status === "done" && message.text.trim());
  const text = manualText ?? draft?.text ?? "";
  const isSaved = Boolean(saved && saved.text === text && saved.baseId === (baseId || null));
  async function save() {
    setSaving(true);
    setSaveError("");
    try {
      setSaved(await api.savePrivateDraft(roomId, { text, baseId: baseId || null, revision: saved?.revision ?? 0 }));
    } catch (cause) {
      setSaveError(formatErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }
  const selectedBase = base?.id === baseId ? base : null;
  const currentPublished = published === JSON.stringify([baseId || undefined, text.trim()]);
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
    setMobilePane("draft");
    seenSeed.current = seed;
    if (text && (text !== seed.text || baseId !== seed.id)) setPendingSeed(seed);
    else loadSeed(seed);
  }, [seed, text, baseId]);

  useEffect(() => {
    if (!baseId) return;
    const controller = new AbortController();
    setBaseError("");
    api.getWork(roomId, baseId, controller.signal)
      .then(work => { if (!controller.signal.aborted) setBase(work); })
      .catch(cause => { if (!controller.signal.aborted) setBaseError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, baseId]);

  function loadSeed(work: RoomWork) {
    setManualText(work.text);
    setSourceDraftId(undefined);
    setBase(work);
    setBaseId(work.id);
    setComparisonId(work.id);
    setEditing(true);
    setCompare(isDesktop);
    setMobilePane("draft");
    setPendingSeed(null);
    setPublishError("");
  }

  function startBlank() {
    if (text && !window.confirm("从空白开始？当前草稿将在下次保存时被替换。")) return;
    setManualText("");
    setSourceDraftId(undefined);
    setBaseId("");
    setBase(null);
    setComparisonId("");
    setCompare(false);
    setPendingSeed(null);
    setEditing(true);
    setSaveError("");
    setPublishError("");
    setPublished("");
    request.current = null;
  }

  async function publish() {
    if (!share || !canWrite || publishing) return;
    const key = JSON.stringify(share);
    request.current = request.current?.key === key ? request.current : { key, clientId: generateClientId() };
    setPublishing(true);
    setPublishError("");
    try {
      await api.submitWorkbenchDraft(roomId, { ...share, clientId: request.current.clientId });
      setPublished(JSON.stringify([share.baseId, share.text]));
      setShare(null);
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

  return <>
    {!isDesktop && <nav className="studio-tabs" aria-label="私人工作区分区">
      <button type="button" aria-current={mobilePane === "chat" ? "page" : undefined} onClick={() => setMobilePane("chat")}>与 AI 对话</button>
      <button type="button" aria-current={mobilePane === "draft" ? "page" : undefined} onClick={() => setMobilePane("draft")}>我的草稿</button>
    </nav>}
    <div className="studio-bench-body has-draft" data-mobile-pane={isDesktop ? undefined : mobilePane}>
    <div className="studio-agent-thread">
      {managedTools && roomSkillsError && <RequestError message={roomSkillsError} retryLabel="重新读取房间技能"
        onRetry={() => setRoomSkillsAttempt(value => value + 1)} />}
      {chat.runApi && <TaskMemoryControl sessionId={chatId} />}
      {chat.runApi && canWrite && <ImageCreation sessionId={chatId} roomId={roomId} baseId={baseId || null} baseText={selectedBase?.text}
        onPublished={onPublished} />}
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
      <Composer me={me} role="owner" skills={visibleSkills} isDesktop={isDesktop} roomId={chat.runApi ? chatId : roomId} privateChat
        placeholder="说说想做什么…" streamingAiMessages={chat.streamingAiMessages}
        workReference={chat.runApi && selectedBase ? { title: selectedBase.title } : undefined}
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
        {isDesktop && <h3>我的草稿</h3>}
        <div className="studio-draft-actions">
          {(text || baseId) && <button type="button" className="btn-link btn-link--compact"
            disabled={saving || publishing} onClick={startBlank}>从空白开始</button>}
          {draft && manualText !== undefined && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => {
              if (manualText !== draft.text && !window.confirm("用最新 AI 回复替换当前草稿？")) return;
              setSourceDraftId(draft.id);
              setManualText(undefined);
            }}>用 AI 回复</button>}
          <button type="button" className="btn btn--secondary btn--compact" aria-pressed={editing}
            onClick={() => setEditing(value => !value)}>{editing ? "预览" : "编辑内容"}</button>
          {(works.length > 0 || baseId) && <button type="button" className="btn btn--secondary btn--compact"
            aria-expanded={compare} onClick={() => setCompare(value => !value)}>对照版本</button>}
          {(editing || text || saved) && <button type="button" className="btn btn--secondary btn--compact"
            disabled={saving || isSaved || (!text && !saved)} onClick={() => void save()}>
            {saving ? "保存中…" : isSaved ? "草稿已保存" : "保存草稿"}</button>}
          {canWrite && <button type="button" className="btn btn--primary btn--compact"
            disabled={publishing || !text.trim() || Boolean(baseId && !selectedBase)}
            onClick={() => {
              setPublishError("");
              setShare({ text: text.trim(), baseId: baseId || undefined, draftId: manualText === undefined ? draft?.id : sourceDraftId, imageIds: [] });
            }}>分享为候选</button>}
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
        <select className="input" aria-label="选择对照版本" value={comparisonId}
          onChange={event => setComparisonId(event.target.value)}>
          <option value="">选择作品版本</option>
          {baseId && !works.some(work => work.id === baseId) && <option value={baseId}>{base?.title ?? "已选版本"}</option>}
          {works.map(work => <option key={work.id} value={work.id}>{work.title} · {work.adopted ? "已采用" : "待采用"}</option>)}
          {comparisonId && comparisonId !== baseId && !works.some(work => work.id === comparisonId) &&
            <option value={comparisonId}>已选对照版本</option>}
        </select>
      </div>}
      <div className={`studio-draft__sheets${compare && comparisonId ? " is-comparing" : ""}`}>
        {compare && comparisonId && <div className="studio-draft__sheet">
          <h4>房间版本</h4>
          {comparisonId !== baseId ? <ComparisonPreview key={comparisonId} roomId={roomId} id={comparisonId} /> :
            baseError ? <p className="room-create__err" role="alert">{baseError}</p> :
            base?.id === baseId ? <WorkPreview text={base.text} mimeType={base.artifact?.mimeType} /> : <p role="status">读取版本…</p>}
        </div>}
        <div className={`studio-draft__sheet${editing ? " is-editing" : ""}`}>
          {editing ? <textarea aria-label="编辑私人草稿" className="input studio-work-editor"
            placeholder="输入内容、媒体链接或 HTML 代码块…" value={text} maxLength={30_000}
            onChange={event => {
              if (manualText === undefined) setSourceDraftId(draft?.id);
              setManualText(event.target.value);
              setPublishError("");
            }} /> :
            text ? <WorkPreview text={text} /> : <p className="studio-empty-copy">草稿会显示在这里。</p>}
        </div>
      </div>
      <span className="sr-only" role="status">{isSaved ? "私人草稿已保存" : ""}</span>
      {saveError && <p className="room-create__err" role="alert">{saveError}</p>}
      {currentPublished && <div className="studio-draft__footer">
        <p role="status">已分享，等待采用</p>
      </div>}
      {share && <Dialog title="分享候选" onClose={() => { if (!publishing) { setShare(null); setPublishError(""); } }}>
        <p>房间成员将看到以下正文和勾选的图片。请检查网页源码、链接和图片里的私人信息。</p>
        <pre className="candidate-source">{share.text}</pre>
        {chat.messages.some(message => message.attachments.length) && <fieldset className="candidate-images" disabled={publishing}>
          <legend>随候选分享的图片（最多 9 张）</legend>
          {chat.messages.flatMap(message => message.attachments).map((file, index) => <label key={file.id}>
            <input type="checkbox" checked={share.imageIds.includes(file.id)} aria-label={`分享配图 ${index + 1}`}
              disabled={!share.imageIds.includes(file.id) && share.imageIds.length >= 9}
              onChange={event => setShare({ ...share, imageIds: event.target.checked ? [...share.imageIds, file.id] : share.imageIds.filter(id => id !== file.id) })} />
            <img loading="lazy" src={file.url} alt={`配图 ${index + 1}`} />
          </label>)}
        </fieldset>}
        {publishError && <p role="alert" className="room-create__err">{publishError}</p>}
        <div className="room-content-dialog__actions">
          <button type="button" className="btn btn--secondary btn--compact" disabled={publishing} onClick={() => { setShare(null); setPublishError(""); }}>返回编辑</button>
          <button type="button" className="btn btn--primary btn--compact" disabled={publishing} onClick={() => void publish()}>{publishing ? "分享中…" : "确认分享"}</button>
        </div>
      </Dialog>}
    </section>
  </div></>;
}

function ComparisonPreview({ roomId, id }: { roomId: string; id: string }) {
  const [work, setWork] = useState<RoomWork>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api.getWork(roomId, id, controller.signal)
      .then(result => { if (!controller.signal.aborted) setWork(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, id]);
  if (error) return <p className="room-create__err" role="alert">{error}</p>;
  return work ? <WorkPreview text={work.text} mimeType={work.artifact?.mimeType} /> : <p role="status">读取版本…</p>;
}
