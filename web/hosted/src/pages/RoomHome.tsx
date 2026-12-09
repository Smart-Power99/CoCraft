import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, reasoningEffortLabels, type MyBuildTask, type ReasoningEffort } from "../api/types";
import { LeiBoxComposer, type LeiBoxComposerHandle } from "../components/leibox/LeiBoxComposer";
import { Dialog } from "../components/RoomDialog";
import { RequestError } from "../components/RequestError";
import { taskStatusLabels } from "../components/RoomTasks";
import { getAvatarBucket, getRoomInitial } from "../lib/avatar";
import { stashHomeDraft } from "../lib/homeDraft";
import { navigate } from "../lib/router";
import { starterPrompts, type StarterPrompt } from "../lib/starterPrompts";
import { formatRoomListTime } from "../lib/time";
import { useIsDesktop } from "../lib/viewport";
import { formatErrorMessage, validateRoomName } from "../lib/validation";
import { useApp } from "../state/AppContext";

const MAX_IDEA = 4000;
const roomExamples = [
  { name: "一起做网站", goal: "做一个手机上易读的活动网站，补齐时间、路线和报名方式。" },
  { name: "共创绘本", goal: "写一个四页的绘本故事，一起决定角色、情节和每页画面。" },
  { name: "共同制作活动方案", goal: "定下活动流程、预算和分工，整理成一份可以执行的方案。" },
];

export function RoomHome() {
  const { me, rooms, roomsLoaded, roomsLoading, roomsError, refreshRooms, handleUnauthenticated, managedTools } = useApp();
  const [idea, setIdea] = useState("");
  const [starting, setStarting] = useState(false);
  const [effortSelection, setEffortSelection] = useState<{ model: string; level: ReasoningEffort }>();
  const [startError, setStartError] = useState("");
  const [dialog, setDialog] = useState<"create" | "join" | null>(null);
  const [tasks, setTasks] = useState<MyBuildTask[]>();
  const [taskError, setTaskError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const composer = useRef<LeiBoxComposerHandle>(null);
  const startingRef = useRef(false);
  const isDesktop = useIsDesktop();

  useEffect(() => {
    const controller = new AbortController();
    setTaskError("");
    api.getMyTasks(controller.signal)
      .then(result => { if (!controller.signal.aborted) setTasks(result.tasks); })
      .catch(error => { if (!controller.signal.aborted) setTaskError(formatErrorMessage(error)); });
    return () => controller.abort();
  }, [attempt]);

  const model = me?.model;
  const noModel = Boolean(model && !model.defaultAvailable && model.source !== "own");
  const modelKey = model?.source === "own" ? `${model.own?.baseURL}\n${model.own?.chatModel}` : model?.source ?? "";
  const modelName = model?.source === "own" ? model.own?.chatModel ?? "我的模型" : "默认模型";
  const reasoningEfforts = model?.reasoningEfforts ?? [];
  const effort = effortSelection && effortSelection.model === modelKey && reasoningEfforts.includes(effortSelection.level)
    ? effortSelection.level : undefined;
  const effortOptions = reasoningEfforts.length
    ? [{ value: "", label: "默认" }, ...reasoningEfforts.map(level => ({ value: level, label: reasoningEffortLabels[level] }))]
    : undefined;

  async function start(text: string) {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > MAX_IDEA || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setStartError("");
    try {
      const { chat } = await api.createChat();
      stashHomeDraft(chat.id, { text: trimmed, reasoningEffort: effort });
      setIdea("");
      navigate(`/chats/${encodeURIComponent(chat.id)}`);
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setStartError(formatErrorMessage(error));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }

  const recent = rooms.slice(0, 6);
  return <div className="home">
    <section className="home__hero" aria-labelledby="home-title">
      <h1 id="home-title">一起创造点什么？</h1>
      <p className="home__lead">从一个想法开始，让想象成为现实。</p>
      <div className="home-composer">
        <LeiBoxComposer handle={composer} options={{
          text: idea,
          onTextChange: next => { setIdea(next.slice(0, MAX_IDEA)); setStartError(""); },
          maxLength: MAX_IDEA,
          placeholder: "描述你的想象…",
          sendLabel: "开始创造",
          stopLabel: "正在创建对话",
          onSubmit: ({ text }) => { void start(text); },
          busy: starting,
          stopping: starting,
          disabled: starting,
          enterSends: isDesktop,
          hidePermission: true,
          hideContext: true,
          hideAttach: true,
          hideModelSelector: !effortOptions,
          efforts: effortOptions,
          models: [modelName],
          selectedModel: modelName,
          value: effort ?? "",
          onValueChange: level => setEffortSelection(level ? { model: modelKey, level: level as ReasoningEffort } : undefined),
        }} />
        <p className="home-composer__scope" role={starting ? "status" : undefined}>
          {starting ? "正在创建对话…" : "仅自己可见"}
        </p>
      </div>
      {startError && <p className="home__error" role="alert">{startError}</p>}
      {noModel && <p className="home__notice" role="status">站点还没有配置默认模型。
        <button type="button" className="btn-link" onClick={() => navigate("/settings?section=models")}>去模型设置</button></p>}
      {managedTools && <div className="home__starters" role="group" aria-label="灵感">
        {(Object.keys(starterPrompts) as StarterPrompt[]).map(key => <button type="button" key={key}
          disabled={starting} onClick={() => { setIdea(starterPrompts[key].prompt); setStartError(""); composer.current?.focus(); }}>{starterPrompts[key].label}</button>)}
      </div>}
      <div className="home__entry">
        <button type="button" className="btn" onClick={() => setDialog("create")}>创建造物间</button>
        <button type="button" className="btn" onClick={() => setDialog("join")}>加入房间</button>
      </div>
    </section>

    {tasks && tasks.length > 0 && <section className="home-section" aria-labelledby="home-tasks">
      <header><h2 id="home-tasks">我参与的任务</h2></header>
      <ul className="home-tasks">{tasks.map(task => {
        const href = `/rooms/${encodeURIComponent(task.roomId)}?task=${encodeURIComponent(task.id)}`;
        return <li key={task.id}><a href={href} onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(href);
        }}><strong>{task.title}</strong><span>{task.roomName} · {taskStatusLabels[task.status]}</span></a></li>;
      })}</ul>
    </section>}
    {taskError && <RequestError message={taskError} retryLabel="重新读取任务" onRetry={() => setAttempt(value => value + 1)} />}

    <section className="home-section" aria-labelledby="home-recent">
      <header><h2 id="home-recent">继续创造</h2></header>
      {roomsError && <RequestError message={roomsError} retryLabel="重新读取房间列表" onRetry={() => void refreshRooms()} />}
      {!roomsLoaded && roomsLoading ? <p className="loading-line" role="status">加载中…</p>
        : recent.length === 0 && !roomsError ? <p className="home__empty">还没有造物间。创建一个，再把邀请链接发给想一起创造的人。</p>
        : <ul className="home-rooms">{recent.map(room => {
          const href = `/rooms/${encodeURIComponent(room.id)}`;
          const last = room.lastMessage;
          const preview = !last ? "还没有消息" : last.kind === "system" || last.authorName === null ? last.preview
            : `${last.kind === "ai" ? "AI" : last.authorName}：${last.preview}`;
          return <li key={room.id}><a href={href} className="home-room" onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate(href);
          }}>
            <span className={`home-room__tile avatar--c${getAvatarBucket(room.id || room.name)}`} aria-hidden="true">{getRoomInitial(room.name)}</span>
            <span className="home-room__body">
              <span className="home-room__name">{room.name}{room.unread && <i className="unread-dot" aria-label="有未读消息" />}</span>
              <span className="home-room__meta">{room.memberCount} 位共同创造者{room.role === "viewer" ? " · 只读" : ""} · {formatRoomListTime(last?.createdAt ?? room.updatedAt)}</span>
              <span className="home-room__preview">{preview}</span>
            </span>
          </a></li>;
        })}</ul>}
    </section>

    {dialog === "create" && <CreateRoomDialog managedTools={managedTools} onClose={() => setDialog(null)} />}
    {dialog === "join" && <JoinRoomDialog onClose={() => setDialog(null)} />}
  </div>;
}

function CreateRoomDialog({ managedTools, onClose }: { managedTools: boolean; onClose: () => void }) {
  const { refreshRooms, handleUnauthenticated } = useApp();
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = validateRoomName(name);
    if (invalid) { setError(invalid); return; }
    setBusy(true);
    setError("");
    try {
      const { room } = await api.createRoom(name.trim(), managedTools ? goal.trim() || undefined : undefined);
      await refreshRooms();
      onClose();
      navigate(`/rooms/${encodeURIComponent(room.id)}`);
    } catch (cause) {
      if (isApiError(cause) && cause.status === 401) handleUnauthenticated(true);
      else setError(formatErrorMessage(cause));
      setBusy(false);
    }
  }

  return <Dialog title="创建造物间" className="home-dialog" onClose={() => { if (!busy) onClose(); }}>
    <form className="home-dialog__form" onSubmit={event => void submit(event)}>
      <label className="field"><span className="field__label">房间名</span>
        <input className="input" autoFocus maxLength={40} value={name} placeholder="比如：未来城市计划"
          onChange={event => { setName(event.target.value); setError(""); }} /></label>
      {managedTools && <label className="field"><span className="field__label">共同目标（可选）</span>
        <textarea className="input" rows={3} maxLength={500} value={goal} onChange={event => setGoal(event.target.value)} /></label>}
      {managedTools && <div className="home-dialog__chips" role="group" aria-label="示例">
        {roomExamples.map(example => <button type="button" key={example.name}
          onClick={() => { setName(example.name); setGoal(example.goal); setError(""); }}>{example.name}</button>)}
      </div>}
      {error && <p className="room-create__err" role="alert">{error}</p>}
      <div className="home-dialog__actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>{busy ? "创建中…" : "创建"}</button>
      </div>
    </form>
  </Dialog>;
}

function JoinRoomDialog({ onClose }: { onClose: () => void }) {
  const [invite, setInvite] = useState("");
  const [error, setError] = useState("");

  function open(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL(invite.trim(), window.location.origin);
      if (url.origin === window.location.origin && /^\/invite\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
        onClose();
        navigate(url.pathname);
        return;
      }
    } catch { /* 格式错误与其他无效邀请使用同一条内联提示。 */ }
    setError("请输入此站点的房间邀请链接。");
  }

  return <Dialog title="加入房间" className="home-dialog" onClose={onClose}>
    <form className="home-dialog__form" onSubmit={open}>
      <label className="field"><span className="field__label">邀请链接</span>
        <input className="input" autoFocus required value={invite} placeholder="粘贴朋友发来的邀请链接"
          onChange={event => { setInvite(event.target.value); setError(""); }} /></label>
      {error && <p className="room-create__err" role="alert">{error}</p>}
      <div className="home-dialog__actions">
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="submit" className="btn btn--primary">打开邀请</button>
      </div>
    </form>
  </Dialog>;
}
