import { api } from "../api/client";
import { isApiError, type RunSnapshot, type RunStatus } from "../api/types";

export const runIsTerminal = (status: RunStatus) => ["COMPLETED", "FAILED", "CANCELLED"].includes(status);
const statuses = new Set(["CREATED", "QUEUED", "RUNNING", "CANCELLING", "SUSPENDED", "COMPLETED", "FAILED", "CANCELLED"]);

export function watchRun(runId: string, seed: RunSnapshot | undefined, handlers: {
  update: (run: RunSnapshot) => void;
  terminal: (run: RunSnapshot, signal: AbortSignal) => void;
  unauthorized: (status: number) => void;
}) {
  const controller = new AbortController();
  const { signal } = controller;
  let current: RunSnapshot;
  let source: EventSource | undefined;
  let timer: number | undefined;
  let retryMs = 1000;

  function show() {
    handlers.update(current);
    if (!runIsTerminal(current.status)) return false;
    source?.close();
    handlers.terminal(current, signal);
    return true;
  }

  function open(snapshot: RunSnapshot) {
    if (signal.aborted) return;
    current = snapshot;
    if (show()) return;
    const stream = new EventSource(`/api/agent/runs/${encodeURIComponent(runId)}/events?after=${snapshot.lastEventSeq}`);
    source = stream;
    stream.onopen = () => { retryMs = 1000; };
    // Native EventSource reconnects from Last-Event-ID. A rejected request needs a fresh
    // authenticated snapshot so that revocation is distinguishable from network loss.
    stream.onerror = () => { if (stream.readyState === EventSource.CLOSED) reload(stream); };
    stream.addEventListener("resync-required", () => reload(stream));
    stream.addEventListener("run-event", raw => {
      if (signal.aborted || source !== stream) return;
      const event = raw as MessageEvent<string>;
      try {
        const frame = JSON.parse(event.data);
        if (frame.runId !== runId || frame.seq !== Number(event.lastEventId) || !Number.isSafeInteger(frame.seq)) return reload(stream);
        if (frame.seq <= current.lastEventSeq) return;
        if (frame.seq !== current.lastEventSeq + 1) return reload(stream);
        let { status, text } = current;
        if (frame.type === "message.delta" && typeof frame.payload.text === "string") text += frame.payload.text;
        if (frame.type === "message.completed" && typeof frame.payload.text === "string") text = frame.payload.text;
        if (frame.type.startsWith("run.") && statuses.has(frame.payload.status)) status = frame.payload.status;
        let toolProgress = current.toolProgress;
        if (frame.type.startsWith("tool.") && typeof frame.payload.toolCallId === "string"
          && ["PENDING", "RUNNING", "COMPLETED", "FAILED", "DENIED", "CANCELLED", "UNKNOWN"].includes(frame.payload.status)) {
          const tool = { id: frame.payload.toolCallId, status: frame.payload.status };
          const previous = toolProgress ?? [];
          toolProgress = previous.some(item => item.id === tool.id) ? previous.map(item => item.id === tool.id ? tool : item) : [...previous, tool];
        }
        current = { ...current, text, status, ...(toolProgress && { toolProgress }), lastEventSeq: frame.seq };
        show();
      } catch { reload(stream); }
    });
  }

  async function refresh() {
    try {
      const { run } = await api.getRun(runId, signal);
      open(run);
    } catch (error) {
      if (signal.aborted) return;
      if (isApiError(error) && [401, 403, 404].includes(error.status)) {
        handlers.unauthorized(error.status);
        return;
      }
      timer = window.setTimeout(() => void refresh(), retryMs);
      retryMs = Math.min(retryMs * 2, 8000);
    }
  }
  function reload(stream: EventSource) {
    if (source !== stream || signal.aborted) return;
    stream.close();
    source = undefined;
    void refresh();
  }

  if (seed) open(seed);
  else void refresh();
  return () => {
    controller.abort();
    source?.close();
    window.clearTimeout(timer);
  };
}
