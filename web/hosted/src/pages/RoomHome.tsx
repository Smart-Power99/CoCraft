import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { MyBuildTask } from "../api/types";
import { RoomList } from "../components/RoomList";
import { taskStatusLabels } from "../components/RoomTasks";
import { navigate } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";

export function RoomHome() {
  const [invite, setInvite] = useState("");
  const [inviteError, setInviteError] = useState("");
  const [tasks, setTasks] = useState<MyBuildTask[]>();
  const [taskError, setTaskError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setTaskError("");
    api.getMyTasks(controller.signal)
      .then(result => { if (!controller.signal.aborted) setTasks(result.tasks); })
      .catch(error => { if (!controller.signal.aborted) setTaskError(formatErrorMessage(error)); });
    return () => controller.abort();
  }, [attempt]);

  function openInvite(event: FormEvent) {
    event.preventDefault();
    try {
      const url = new URL(invite.trim(), window.location.origin);
      if (url.origin === window.location.origin && /^\/invite\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
        navigate(url.pathname);
        return;
      }
    } catch { /* Malformed URLs get the same inline error as other invalid invitations. */ }
    setInviteError("请输入此站点的房间邀请链接。");
  }

  return <div className="room-home">
    <h1>造物间</h1>
    <details>
      <summary>加入房间</summary>
      <form className="room-content-form" onSubmit={openInvite}>
        <label>邀请链接<input className="input" required value={invite}
          onChange={event => { setInvite(event.target.value); setInviteError(""); }} /></label>
        {inviteError && <p className="room-create__err" role="alert">{inviteError}</p>}
        <button type="submit" className="btn btn--secondary btn--compact">打开邀请</button>
      </form>
    </details>
    <RoomList activeRoomId={null} homeTasks={<section className="room-home__tasks" aria-labelledby="my-build-tasks">
      <h2 id="my-build-tasks">我参与的任务</h2>
      {taskError ? <p className="room-create__err" role="alert">{taskError}{" "}
        <button type="button" className="btn-link" onClick={() => setAttempt(value => value + 1)}>重试</button>
      </p> : !tasks ? <p className="loading-line" role="status">读取任务…</p> : tasks.length === 0
        ? <p className="empty-list-copy">你还没有参与中的任务。</p>
        : <ul className="notes-confirmed-list">{tasks.map(task => {
          const href = `/rooms/${encodeURIComponent(task.roomId)}?task=${encodeURIComponent(task.id)}`;
          return <li key={task.id}><a href={href} className="btn-link notes-confirmed-item__link" onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate(href);
          }}>{task.title}</a><span className="notes-confirmed-item__meta">{task.roomName} · {taskStatusLabels[task.status]}</span></li>;
        })}</ul>}
    </section>} />
  </div>;
}
