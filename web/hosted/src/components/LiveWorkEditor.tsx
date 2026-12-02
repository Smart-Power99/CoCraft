import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { isApiError, type LiveWorkSession } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { WorkPreview } from "./WorkPreview";

type Props = {
  roomId: string;
  session: LiveWorkSession;
  canWrite: boolean;
  onEnd: () => void;
  onPublished: () => void;
};

export function LiveWorkEditor({ roomId, session, canWrite, onEnd, onPublished }: Props) {
  const [text, setText] = useState(session.text);
  const [cursor, setCursor] = useState(0);
  const [preview, setPreview] = useState(true);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [syncError, setSyncError] = useState("");
  const [lease, setLease] = useState(session);
  const [expired, setExpired] = useState(false);
  const revision = useRef(session.revision);
  const latest = useRef({ text, cursor });
  latest.current = { text, cursor };
  const request = useRef<{ text: string; clientId: string } | null>(null);

  const sync = useCallback(async (active: () => boolean) => {
    try {
      await api.updateLiveEdit(roomId, lease.id, { ...latest.current, revision: ++revision.current });
      if (active()) setSyncError("");
    } catch (error) {
      if (!active()) return;
      setSyncError(formatErrorMessage(error));
      if (isApiError(error) && error.code === "work_edit_expired") setExpired(true);
    }
  }, [roomId, lease.id]);

  useEffect(() => {
    if (!canWrite || expired) return;
    let active = true;
    const heartbeat = window.setInterval(() => void sync(() => active), 12_000);
    return () => { active = false; window.clearInterval(heartbeat); };
  }, [canWrite, expired, sync]);

  useEffect(() => {
    if (!canWrite || expired) return;
    let active = true;
    const timer = window.setTimeout(() => void sync(() => active), 280);
    return () => { active = false; window.clearTimeout(timer); };
  }, [text, cursor, canWrite, expired, sync]);

  async function close() {
    if (text !== session.text && !window.confirm("退出直接编辑并放弃未发布的改动？")) return;
    setPending(true);
    try {
      if (!expired) await api.closeLiveEdit(roomId, lease.id);
      onEnd();
    } catch (error) {
      if (isApiError(error) && ["work_edit_expired", "forbidden"].includes(error.code)) onEnd();
      else setFailure(formatErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function reconnect() {
    setPending(true);
    setFailure("");
    try {
      const next = await api.startLiveEdit(roomId, { id: generateClientId(), baseId: session.baseId });
      revision.current = next.revision;
      setLease(next);
      setExpired(false);
      setSyncError("");
    } catch (error) {
      setFailure(formatErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function publish() {
    setPending(true);
    setFailure("");
    request.current = request.current?.text === text ? request.current : { text, clientId: generateClientId() };
    try {
      await api.publishLiveEdit(roomId, lease.id, { text, clientId: request.current.clientId });
      onPublished();
    } catch (error) {
      setFailure(formatErrorMessage(error));
      if (isApiError(error) && error.code === "work_edit_expired") setExpired(true);
    } finally {
      setPending(false);
    }
  }

  return <div
    className="studio-live-editor"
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
      <h3>{session.title}</h3>
      <div className="studio-draft-actions">
        <button type="button" className="btn btn--secondary btn--compact" aria-pressed={preview}
          onClick={() => setPreview(value => !value)}>{preview ? "隐藏预览" : "预览"}</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={pending}
          onClick={() => void close()}>退出编辑</button>
        {expired && canWrite ? <button type="button" className="btn btn--primary btn--compact" disabled={pending}
          onClick={() => void reconnect()}>重新连接</button> :
          <button type="button" className="btn btn--primary btn--compact"
            disabled={pending || !canWrite || text.trim() === session.text.trim() || !text.trim()}
            onClick={() => void publish()}>{pending ? "处理中…" : "更新版本"}</button>}
      </div>
    </div>
    {(failure || syncError || !canWrite) && <p className="studio-editor-error" role="alert">
      {failure || syncError || "房间权限已变为只读，仍可复制当前内容。"}
    </p>}
    <div className={`studio-live-editor__body${preview ? " has-preview" : ""}`}>
      <textarea className="input studio-work-editor" aria-label="直接编辑房间作品" maxLength={30_000}
        value={text} readOnly={!canWrite || pending}
        onChange={event => { setText(event.target.value); setCursor(event.target.selectionStart); }}
        onSelect={event => setCursor(event.currentTarget.selectionStart)} />
      {preview && <div className="studio-draft__sheet"><WorkPreview text={text} /></div>}
    </div>
  </div>;
}
