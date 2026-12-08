import { useEffect, useId, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { RunApproval, RunInput } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { RequestError } from "./RequestError";

type Wait = { kind: "approval"; id: string; value: RunApproval }
  | { kind: "input"; id: string; value: RunInput }
  | { kind: "external" };

export function RunWaitCard({ runId }: { runId: string }) {
  const titleId = useId();
  const [wait, setWait] = useState<Wait | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false);
    const { signal } = controller;
    async function load() {
      const { run } = await api.getRun(runId, signal);
      if (run.status !== "SUSPENDED") return;
      if (run.approvalId) {
        const { approval } = await api.getRunApproval(runId, run.approvalId, signal);
        if (!signal.aborted) setWait({ kind: "approval", id: run.approvalId, value: approval });
      } else if (run.inputRequestId) {
        const { input } = await api.getRunInput(runId, run.inputRequestId, signal);
        if (!signal.aborted) setWait({ kind: "input", id: run.inputRequestId, value: input });
      } else if (run.waitReason === "external" && !signal.aborted) {
        setWait({ kind: "external" });
      }
    }
    void load().catch(error => {
      if (!signal.aborted) setLoadError(formatErrorMessage(error, "无法加载任务请求，请重试。"));
    }).finally(() => { if (!signal.aborted) setLoaded(true); });
    return () => controller.abort();
  }, [attempt, runId]);

  async function submit(action: () => Promise<unknown>) {
    if (submitting || submitted) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      await action();
      setSubmitted(true);
    } catch (error) {
      setSubmitError(formatErrorMessage(error, "无法提交，请重试。"));
    } finally {
      setSubmitting(false);
    }
  }

  function answer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (wait?.kind !== "input") return;
    const form = new FormData(event.currentTarget);
    const answers: Record<string, string | boolean> = {};
    for (const field of wait.value.request.fields) {
      const value = String(form.get(field.key) ?? "");
      if (!value.trim()) {
        setSubmitError("请填写所有补充信息。");
        return;
      }
      answers[field.key] = field.type === "boolean" ? value === "true" : value;
    }
    void submit(() => api.submitRunInput(runId, wait.id, answers));
  }

  if (loadError) return <div className="run-wait">
    <RequestError message={loadError} onRetry={() => {
      setLoadError("");
      setAttempt(value => value + 1);
    }} />
  </div>;
  if (!wait) return loaded ? null : <p className="loading-line" role="status">读取待确认请求…</p>;
  if (wait.kind === "external") return <section className="run-wait" aria-labelledby={titleId}>
    <h2 id={titleId}>等待核实工具结果</h2>
    <p>外部服务未确认这次操作的结果。请先到相关服务查看记录，任务已暂停自动执行。</p>
  </section>;

  const disabled = submitting || submitted;
  const isWrite = wait.kind === "approval" && (wait.value.risk === "write" || wait.value.risk === "external");
  const actionLabel = wait.kind === "approval" && wait.value.action === "publish" ? "发布候选"
    : wait.kind === "approval" && wait.value.action === "adopt" ? "采用候选" : isWrite ? "执行操作" : "读取";
  return <section className="run-wait" aria-labelledby={titleId} aria-busy={submitting}>
    {wait.kind === "approval" ? <>
      <h2 id={titleId}>允许 AI {isWrite ? actionLabel : "读取资料"}？</h2>
      <p>{wait.value.description ?? "当前无法确认操作目标。"}</p>
      {wait.value.effect && <p>{wait.value.effect}</p>}
      {wait.value.preview && <p className="run-wait__preview">{wait.value.preview}</p>}
      <p>{isWrite ? (wait.value.action ? "工具操作本身不单独收费，后续模型调用按当前配置计费。"
        : "外部服务费用按该服务的配置计算，后续模型调用按当前配置计费。")
        : "批准后，AI 会将读取内容用于当前任务。工具读取本身不单独收费，后续模型调用按当前配置计费。"}</p>
      <details>
        <summary>技术详情</summary>
        <dl className="run-wait__details">
          <dt>工具调用</dt><dd>{wait.value.toolCallId}</dd>
          {wait.value.resourceKind && <><dt>资源类型</dt><dd>{wait.value.resourceKind}</dd></>}
          <dt>有效至</dt><dd><time dateTime={wait.value.expiresAt}>{new Date(wait.value.expiresAt).toLocaleString("zh-CN")}</time></dd>
        </dl>
      </details>
      {wait.value.status === "pending" && !submitted && <div className="run-wait__actions">
        <button type="button" className="btn btn--primary btn--compact" disabled={disabled || !wait.value.description}
          onClick={() => void submit(() => api.decideRunApproval(runId, wait.id, "approved"))}>批准{actionLabel}</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={disabled}
          onClick={() => void submit(() => api.decideRunApproval(runId, wait.id, "denied"))}>拒绝</button>
      </div>}
      {wait.value.status !== "pending" && !submitted && <p role="status">此审批已{{
        approved: "批准", denied: "拒绝", expired: "过期", cancelled: "取消",
      }[wait.value.status]}。</p>}
    </> : <>
      <h2 id={titleId}>补充信息</h2>
      <p>{wait.value.request.question}</p>
      {wait.value.pending && !submitted && <form className="run-wait__form" onSubmit={answer}>
        {wait.value.request.fields.map(field => <label key={field.key}>
          {field.label}
          {field.type === "text" ? <input className="input" name={field.key} maxLength={500} required disabled={disabled} /> :
            <select className="input" name={field.key} defaultValue="" required disabled={disabled}>
              <option value="" disabled>请选择</option>
              {field.type === "choice" ? field.options.map(option => <option key={option}>{option}</option>) :
                <><option value="true">是</option><option value="false">否</option></>}
            </select>}
        </label>)}
        <div className="run-wait__actions">
          <button className="btn btn--primary btn--compact" disabled={disabled}>提交并继续</button>
        </div>
      </form>}
    </>}
    {submitted && <p role="status">已提交，任务将继续。</p>}
    {submitError && <p className="run-wait__error" role="alert">{submitError}</p>}
  </section>;
}
