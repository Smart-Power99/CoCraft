import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { GeneratedImage, ImageConfiguration, ImageMediaType, RunSnapshot, RunTask } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { ArtifactRenderer } from "./WorkPreview";
import { RequestError } from "./RequestError";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export function useImageCreation({ enabled, sessionId, roomId, baseId, baseText, activeRuns, onPublished }: {
  enabled: boolean;
  activeRuns: readonly RunTask[];
  sessionId: string; roomId?: string; baseId: string | null; baseText?: string; onPublished?: () => void;
}) {
  const [config, setConfig] = useState<ImageConfiguration | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [configAttempt, setConfigAttempt] = useState(0);
  const [runsLoading, setRunsLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState("");
  const [count, setCount] = useState(1);
  const [references, setReferences] = useState<Pick<GeneratedImage, "id" | "url">[]>([]);
  const [runs, setRuns] = useState<RunSnapshot[]>([]);
  const [focusRequest, requestFocus] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const requestId = useRef<string | undefined>(undefined);
  const publishIds = useRef(new Map<string, string>());
  const pendingPrompt = useRef("");
  const busyRef = useRef(false);
  const activeRunKey = activeRuns.map(run => `${run.runId}:${run.status}:${run.waitReason ?? ""}`).join(",");
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setConfigLoading(true); setConfigError("");
    api.imageConfiguration(controller.signal).then(({ image }) => {
      if (!controller.signal.aborted) { setConfig(image); setSize(image?.sizes[0] ?? ""); }
    }).catch(cause => { if (!controller.signal.aborted) setConfigError(formatErrorMessage(cause)); })
      .finally(() => { if (!controller.signal.aborted) setConfigLoading(false); });
    return () => controller.abort();
  }, [enabled, sessionId, configAttempt]);
  useEffect(() => {
    if (!enabled || !config) return;
    const controller = new AbortController();
    setRunsLoading(true);
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const response = await api.imageRuns(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        const images = response.runs.filter(run => run.imageGeneration || run.imageResults?.length || run.imageStatus);
        setRuns(images);
        if (images.some(run => !terminal.has(run.status))) timer = setTimeout(read, 1200);
      } catch (cause) { if (!controller.signal.aborted) setError(formatErrorMessage(cause)); }
      finally { if (!controller.signal.aborted) setRunsLoading(false); }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled, config, sessionId, readAttempt, activeRunKey]);
  useEffect(() => {
    const id = config?.edit && baseText?.match(/!\[[^\]]*\]\(\/api\/image-assets\/([a-f0-9-]{36})\)/)?.[1];
    if (id) setReferences([{ id, url: `/api/image-assets/${id}` }]);
    requestId.current = undefined;
  }, [baseId, baseText, config?.edit]);
  const active = runs.some(run => !terminal.has(run.status));
  async function perform(action: () => Promise<void>) {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true); setError(""); setNotice("");
    try { await action(); setReadAttempt(value => value + 1); return true; }
    catch (cause) { setError(formatErrorMessage(cause)); return false; }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function submit(prompt: string) {
    if (!config || active || !prompt.trim()) return false;
    if (pendingPrompt.current !== prompt) change();
    pendingPrompt.current = prompt;
    return perform(async () => {
      await api.submitRun(sessionId, { clientId: requestId.current ??= generateClientId(), text: prompt, ...(baseId && { baseVersionId: baseId }),
        image: { prompt, referenceIds: references.map(image => image.id), size, count } });
      change();
    });
  }
  function change() { requestId.current = undefined; setError(""); }
  async function upload(files: File[], rejected = 0) {
    if (!config?.edit || busyRef.current) return;
    const accepted = files.filter(file => ["image/png", "image/jpeg", "image/webp"].includes(file.type));
    const remaining = Math.max(0, 4 - references.length);
    const warning = accepted.length > remaining ? "每次最多添加 4 张参考图。"
      : accepted.length < files.length || rejected > 0 ? "参考图支持 JPEG、PNG 和 WebP。" : "";
    if (accepted.length && remaining && !await perform(async () => {
      for (const file of accepted.slice(0, remaining)) {
        const result = await api.uploadRoomImage(sessionId, file, file.type as ImageMediaType);
        setReferences(previous => [...previous, result.file]); change();
      }
    })) return;
    if (warning) setError(warning);
  }
  const configStatus = !enabled ? null : configLoading ? <p className="loading-line" role="status">读取图片创作…</p>
    : configError ? <RequestError message={configError} retryLabel="重试图片创作"
      onRetry={() => setConfigAttempt(value => value + 1)} /> : null;
  const options = config && <div className="studio-image__options">
      <details className="studio-image__settings">
        <summary>图片设置</summary>
        <div className="studio-image__parameters">
          <label>图片比例<select className="input" name="size" value={size} disabled={busy}
            onChange={event => { setSize(event.target.value); change(); }}>
            {config.sizes.map(value => <option key={value} value={value}>{value.replace("x", " × ")}</option>)}
          </select></label>
          {config.maxCount > 1 && <label>数量<select className="input" name="count" value={count} disabled={busy}
            onChange={event => { setCount(Number(event.target.value)); change(); }}>
            {Array.from({ length: config.maxCount }, (_, i) => <option key={i} value={i + 1}>{i + 1} 张</option>)}
          </select></label>}
        </div>
        <p className="field-hint">今日图片额度 {(runs.find(run => run.imageQuota)?.imageQuota ?? config.quota).used}/{config.quota.limit} 张。</p>
      </details>
        {!!references.length && <ul className="studio-image__references">{references.map((image, index) => <li key={image.id}>
          <img src={image.url} alt={`参考图 ${index + 1}`} width={44} height={44} />
          <button type="button" className="btn-link" aria-label={`移除参考图 ${index + 1}`} disabled={busy} onClick={() => {
            setReferences(previous => previous.filter(item => item.id !== image.id)); change();
          }}>×</button>
        </li>)}</ul>}
        <p className="field-hint">图片可能收费，取消后费用可能仍会产生。</p>
      </div>;
  const feedback = <>
      {error && <p role="alert" className="room-create__err">{error} <button type="button" className="btn-link"
        onClick={() => { setError(""); setReadAttempt(value => value + 1); }}>重新读取状态</button></p>}
    </>;
  const cards = new Map<string, { content: ReactNode; direct: boolean }>();
  if (enabled && config) for (const run of runs) {
    // Retries can reuse the same reply. The run list is newest first.
    if (cards.has(run.aiMessageId)) continue;
    cards.set(run.aiMessageId, { direct: Boolean(run.imageGeneration), content:
      <section className="studio-image__result" aria-label="图片任务">
        {run.imageGeneration && (!terminal.has(run.status) ? <>
          <p>{run.waitReason === "external" ? run.imageStatus === "cancel-requested" ? "正在核实取消结果，费用可能无法撤回。" : "等待图片结果，可离开后再回来。" : "正在生成图片…"}</p>
          <button type="button" className="btn-link" disabled={busy || run.imageStatus === "cancel-requested"}
            onClick={() => void perform(async () => { await api.cancelRun(run.runId); })}>取消生成</button>
        </> : run.status !== "COMPLETED" ? <>
          <p>{run.error?.message ?? (run.status === "CANCELLED" ? "已停止生成。供应商费用不保证退回。" : "图片生成失败。")}</p>
          <button type="button" className="btn-link" disabled={busy || active}
            onClick={() => void perform(async () => { await api.retryAi(sessionId, run.aiMessageId); })}>重试图片生成</button>
        </> : null)}
        {run.imageResults?.map(image => <figure key={image.id}>
          <ArtifactRenderer artifact={{ image }} />
          <figcaption><div className="room-content-dialog__actions">
            <a className="btn-link" href={image.url} download={`cocraft-${image.id}.${image.mediaType.split("/")[1]}`}>保存图片</a>
            {config.edit && <button type="button" className="btn-link" disabled={busy || active} onClick={() => {
              setReferences([image]); change(); setOpen(true); requestFocus(value => value + 1);
            }}>继续修改</button>}
            {roomId && <button type="button" className="btn-link" disabled={busy} onClick={() => void perform(async () => {
              const key = `${image.id}:${image.baseVersionId}`;
              let clientId = publishIds.current.get(key);
              if (!clientId) { clientId = generateClientId(); publishIds.current.set(key, clientId); }
              await api.publishImage(image.id, { roomId, clientId, baseId: image.baseVersionId });
              setNotice("已分享到房间，作为待采用候选。"); onPublished?.();
            })}>分享到房间</button>}
          </div></figcaption>
        </figure>)}
      </section>,
    });
  }
  const status = enabled && config && <>
    {!open && feedback}
    {notice && <p role="status">{notice}</p>}
    {runsLoading && <p className="loading-line" role="status">读取图片任务…</p>}
  </>;
  return { available: enabled && !!config, open, setOpen, busy, active, references, focusRequest,
    canUpload: !!config?.edit && references.length < 4 && !busy, submit, upload, change,
    runIds: new Set(runs.filter(run => run.imageGeneration).map(run => run.runId)), options, feedback, configStatus, artifacts: { cards, status } };
}

export type ImageCreation = ReturnType<typeof useImageCreation>;
