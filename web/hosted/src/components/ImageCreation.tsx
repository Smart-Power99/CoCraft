import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { GeneratedImage, ImageConfiguration, ImageMediaType, RunSnapshot } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";
import { RequestError } from "./RequestError";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);

export function ImageCreation({ sessionId, roomId, baseId, baseText, onPublished }: {
  sessionId: string; roomId: string; baseId: string | null; baseText?: string; onPublished: () => void;
}) {
  const [config, setConfig] = useState<ImageConfiguration | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState("");
  const [configAttempt, setConfigAttempt] = useState(0);
  const [runsLoading, setRunsLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("");
  const [count, setCount] = useState(1);
  const [references, setReferences] = useState<Pick<GeneratedImage, "id" | "url">[]>([]);
  const [runs, setRuns] = useState<RunSnapshot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const requestId = useRef<string | undefined>(undefined);
  const publishIds = useRef(new Map<string, string>());
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    setConfigLoading(true); setConfigError("");
    api.imageConfiguration(controller.signal).then(({ image }) => {
      if (!controller.signal.aborted) { setConfig(image); setSize(image?.sizes[0] ?? ""); }
    }).catch(cause => { if (!controller.signal.aborted) setConfigError(formatErrorMessage(cause)); })
      .finally(() => { if (!controller.signal.aborted) setConfigLoading(false); });
    return () => controller.abort();
  }, [sessionId, configAttempt]);
  useEffect(() => {
    if (!open) return;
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
  }, [open, sessionId, readAttempt]);
  useEffect(() => {
    const id = config?.edit && baseText?.match(/!\[[^\]]*\]\(\/api\/image-assets\/([a-f0-9-]{36})\)/)?.[1];
    if (id) setReferences([{ id, url: `/api/image-assets/${id}` }]);
    requestId.current = undefined;
  }, [baseId, baseText, config?.edit]);
  if (configLoading) return <p className="loading-line" role="status">读取图片创作…</p>;
  if (configError) return <RequestError message={configError} retryLabel="重试图片创作"
    onRetry={() => setConfigAttempt(value => value + 1)} />;
  if (!config) return null;
  const active = runs.some(run => !terminal.has(run.status));
  async function perform(action: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); setReadAttempt(value => value + 1); }
    catch (cause) { setError(formatErrorMessage(cause)); }
    finally { setBusy(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    await perform(async () => {
      await api.submitRun(sessionId, { clientId: requestId.current ??= generateClientId(), text: prompt, ...(baseId && { baseVersionId: baseId }),
        image: { prompt, referenceIds: references.map(image => image.id), size, count } });
      requestId.current = undefined;
    });
  }
  function change() { requestId.current = undefined; setError(""); }
  async function upload(file: File) {
    await perform(async () => {
      const result = await api.uploadRoomImage(sessionId, file, file.type as ImageMediaType);
      setReferences(previous => [...previous, result.file]); change();
    });
  }
  return <details className="studio-image" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>创作图片</summary>
    <div className="studio-image__body">
      <form className="room-content-form" aria-label="图片创作" onSubmit={event => void submit(event)}>
        <label>画什么或怎么修改<textarea ref={promptRef} className="input" name="prompt" rows={3} maxLength={4000}
          required value={prompt} disabled={busy} onChange={event => { setPrompt(event.target.value); change(); }} /></label>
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
        {config.edit && <label>参考图（最多 4 张）<input type="file" name="reference" accept="image/png,image/jpeg,image/webp"
          disabled={busy || references.length >= 4} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file);
          }} /></label>}
        {!!references.length && <ul className="studio-image__references">{references.map((image, index) => <li key={image.id}>
          <img src={image.url} alt={`参考图 ${index + 1}`} width={64} height={64} />
          <button type="button" className="btn-link" disabled={busy} onClick={() => {
            setReferences(previous => previous.filter(item => item.id !== image.id)); change();
          }}>移除参考图 {index + 1}</button>
        </li>)}</ul>}
        <p className="field-hint">今日图片额度 {(runs.find(run => run.imageQuota)?.imageQuota ?? config.quota).used}/{config.quota.limit} 张。</p>
        <p className="field-hint">先私下生成，满意后再分享到房间。图片请求可能收费，取消不保证退费。</p>
        <div className="room-content-dialog__actions"><button type="submit" className="btn btn--secondary btn--compact" disabled={busy || active}>
          {busy ? "正在提交…" : references.length ? "修改图片" : "生成图片"}</button></div>
      </form>
      {error && <p role="alert" className="room-create__err">{error} <button type="button" className="btn-link"
        onClick={() => { setError(""); setReadAttempt(value => value + 1); }}>重新读取状态</button></p>}
      {notice && <p role="status">{notice}</p>}
      {runsLoading && <p className="loading-line" role="status">读取图片任务…</p>}
      {!runsLoading && !error && runs.length === 0 && <p className="empty-list-copy">还没有生成的图片。写下想画的内容后开始。</p>}
      {runs.map(run => <section key={run.runId} className="studio-image__result" aria-label="图片任务">
        {!terminal.has(run.status) ? <>
          <p>{run.waitReason === "external" ? run.imageStatus === "cancel-requested" ? "正在核实取消结果，费用可能无法撤回。" : "等待图片结果，可离开后再回来。" : "正在生成图片…"}</p>
          <button type="button" className="btn-link" disabled={busy || run.imageStatus === "cancel-requested"}
            onClick={() => void perform(async () => { await api.cancelRun(run.runId); })}>取消生成</button>
        </> : run.status !== "COMPLETED" ? <>
          <p>{run.error?.message ?? (run.status === "CANCELLED" ? "已停止生成。供应商费用不保证退回。" : "图片生成失败。")}</p>
          <button type="button" className="btn-link" disabled={busy || active}
            onClick={() => void perform(async () => { await api.retryAi(sessionId, run.aiMessageId); })}>重试图片生成</button>
        </> : null}
        {run.imageResults?.map(image => <figure key={image.id}>
          <ImageResult image={image} />
          <figcaption><div className="room-content-dialog__actions">
            <a className="btn-link" href={image.url} download={`cocraft-${image.id}.${image.mediaType.split("/")[1]}`}>保存图片</a>
            {config.edit && <button type="button" className="btn-link" disabled={busy || active} onClick={() => {
              setReferences([image]); change(); promptRef.current?.focus();
            }}>继续修改</button>}
            <button type="button" className="btn-link" disabled={busy} onClick={() => void perform(async () => {
              const key = `${image.id}:${image.baseVersionId}`;
              let clientId = publishIds.current.get(key);
              if (!clientId) { clientId = generateClientId(); publishIds.current.set(key, clientId); }
              await api.publishImage(image.id, { roomId, clientId, baseId: image.baseVersionId });
              setNotice("已分享到房间，作为待采用候选。"); onPublished();
            })}>分享到房间</button>
          </div></figcaption>
        </figure>)}
      </section>)}
    </div>
  </details>;
}

function ImageResult({ image }: { image: GeneratedImage }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return failed ? <p role="alert">图片未能加载。<button type="button" className="btn-link" onClick={() => {
    setFailed(false); setAttempt(value => value + 1);
  }}>重新加载图片</button></p> : <img key={attempt} src={`${image.url}?attempt=${attempt}`} alt="生成结果"
    width={image.width} height={image.height} loading="lazy" onError={() => setFailed(true)} />;
}
