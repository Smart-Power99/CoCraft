import { Checkpoint, CheckpointExecution, Message, Step, Usage } from "../schemas/contracts.mjs";
import { HarnessEvent } from "../events/contracts.mjs";
import { RunQuery } from "../persistence/contracts.mjs";
import { ModelChunk } from "../models/executor.mjs";
import { CancelCommand, Principal } from "./runtime.mjs";
import { requireRecovery } from "./recovery.mjs";
import { HarnessError } from "./errors.mjs";
import { ExecutionBudget, ExecutionLimits } from "./execution-policy.mjs";
import { transitionRun, transitionStep } from "./state-machine.mjs";
import { createOutputBuffer, OutputBufferOptions } from "../events/output-buffer.mjs";

async function interruptible(promise, signal) {
  let abort;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally { signal.removeEventListener("abort", abort); }
}
async function acknowledge(promise, milliseconds) {
  let timer;
  try { return await Promise.race([promise.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), milliseconds); })]); }
  finally { clearTimeout(timer); }
}
function safeError(error) {
  return error instanceof HarnessError ? new HarnessError(error.code, { traceId: error.traceId }) : new HarnessError("internal_error");
}

/** Owns committed output and transitions for a fresh or safely restored Run.
 * @param {{runs: import('../persistence/contracts.mjs').RunRepository,
 * checkpoints: import('../persistence/contracts.mjs').CheckpointStore,
 * authorize: (principal: import('zod').infer<typeof Principal>, action: 'execute'|'cancel', run: import('../schemas/contracts.mjs').RunValue) => Promise<void>,
 * readBudget: (run: import('../schemas/contracts.mjs').RunValue, principal: import('zod').infer<typeof Principal>, signal: AbortSignal) => Promise<unknown>,
 * execute: (run: import('../schemas/contracts.mjs').RunValue, controls: {signal: AbortSignal, stepId: string,
 * limits: import('./execution-policy.mjs').ExecutionLimitsValue, beforeModel: (stepNumber: number) => Promise<{maxOutputTokens: number}>,
 * boundary: (phase: import('../schemas/contracts.mjs').CheckpointValue['phase'], contextVersion: string,
 * loop: import('zod').infer<typeof import('../schemas/contracts.mjs').LoopProgress>) => Promise<void>}) => AsyncIterable<import('zod').infer<typeof ModelChunk>>,
 * readCompletion?: () => { loop: import('zod').infer<typeof import('../schemas/contracts.mjs').LoopProgress>,
 * metadata?: Omit<NonNullable<import('zod').infer<typeof CheckpointExecution>['completion']>, 'usage'> },
 * validateOutput?: (output: {text: string}) => void,
 * limits?: unknown, outputBuffer?: unknown}} dependencies */
export function createRunExecution({ runs, checkpoints, authorize, readBudget, execute, validateOutput, readCompletion, limits: rawLimits = {}, outputBuffer = {} }) {
  const parsed = ExecutionLimits.safeParse(rawLimits);
  const bufferOptions = OutputBufferOptions.safeParse(outputBuffer);
  if (!parsed.success || !bufferOptions.success || !runs || !checkpoints || typeof authorize !== "function"
    || typeof readBudget !== "function" || typeof execute !== "function"
    || (validateOutput !== undefined && typeof validateOutput !== "function")) throw new HarnessError("invalid_input");
  const limits = parsed.data;
  const active = new Map();
  const now = () => new Date().toISOString();
  function serial(job, work) {
    const result = job.tail.then(work);
    job.tail = result.catch(() => {});
    return result;
  }
  async function permit(principal, action, run) {
    if (await authorize(principal, action, run) !== undefined) throw new HarnessError("forbidden");
  }
  async function find(query) {
    const run = await runs.get(query);
    if (!run) throw new HarnessError("not_found");
    return run;
  }
  async function write(run, type, payload, entities, checkpoint) {
    const next = { ...run, version: run.version + 1, updatedAt: now() };
    const stepId = entities?.step?.record.id;
    return runs.commit(next, run.version, HarnessEvent.parse({ schemaVersion: 1, id: globalThis.crypto.randomUUID(),
      runId: run.id, actorId: run.actorId, scope: run.input.scope, traceId: run.traceId, seq: run.lastEventSeq + 1,
      timestamp: next.updatedAt, type, payload, ...(stepId && { stepId }) }), checkpoint, entities);
  }
  async function change(run, command, checkpoint, completedMessage) {
    const { cancelledBy, ...stateCommand } = command;
    const next = transitionRun(run, { ...stateCommand, expectedVersion: run.version }, { now: now() });
    const type = { start: "run.started", complete: "run.completed", fail: "run.failed", cancel: next.status === "CANCELLED" ? "run.cancelled" : "run.cancelling", cancelled: "run.cancelled" }[command.type];
    const event = HarnessEvent.parse({ schemaVersion: 1, id: globalThis.crypto.randomUUID(),
      runId: run.id, actorId: run.actorId, scope: run.input.scope, traceId: run.traceId,
      seq: run.lastEventSeq + 1, timestamp: next.updatedAt, type,
      payload: { status: next.status, ...(next.error && { error: next.error }), ...(cancelledBy && { cancelledBy }) } });
    if (completedMessage) {
      const messageEvent = HarnessEvent.parse({ ...event, id: globalThis.crypto.randomUUID(), type: "message.completed", payload: completedMessage });
      return runs.commit(next, run.version, [messageEvent, { ...event, seq: event.seq + 1 }], checkpoint);
    }
    return runs.commit(next, run.version, event, checkpoint);
  }
  async function stepChange(run, job, type, unknown = false, checkpoint) {
    const previous = job.step;
    const command = type === "cancelled" && previous.status === "PENDING" ? "cancel" : type;
    const record = transitionStep(previous, { type: command, expectedVersion: previous.version }, {
      now: now(), ...(command === "cancelled" && { cancellation: { entityId: previous.id, runId: run.id, confirmationId: globalThis.crypto.randomUUID() } }),
    });
    const event = unknown ? "step.unknown" : { complete: "step.completed", fail: "step.failed", cancelled: "step.cancelled", start: "step.started" }[type];
    const saved = await write(run, event, { stepId: record.id }, { step: { record, expectedVersion: previous.version } }, checkpoint);
    job.step = record;
    return saved;
  }
  return {
    wake(runId) { active.get(runId)?.checkCancellation?.(); },
    /** @param {unknown} rawQuery @param {unknown} rawPrincipal
     * @param {{ checkpoint: import('../schemas/contracts.mjs').CheckpointValue, step: import('zod').infer<typeof Step> }} [restore] */
    async executeRun(rawQuery, rawPrincipal, restore) {
      const query = RunQuery.safeParse(rawQuery);
      const identity = Principal.safeParse(rawPrincipal);
      if (!query.success || !identity.success) throw new HarnessError("invalid_input");
      try {
        const candidate = await find(query.data);
        await permit(identity.data, "execute", candidate);
        if (candidate.actorId !== identity.data.actorId) throw new HarnessError("forbidden");
      } catch (error) { throw safeError(error); }
      if (active.has(query.data.runId)) throw new HarnessError("conflict");
      const job = { tail: Promise.resolve(), controller: new AbortController(), step: null };
      active.set(query.data.runId, job);
      let timer, cancellationPoll, output;
      try {
        const principal = identity.data;
        const restored = restore && Checkpoint.parse(restore.checkpoint);
        const action = restored && requireRecovery(restored);
        let executionState = restored?.execution;
        let run = await serial(job, async () => {
          const current = await find(query.data);
          await permit(principal, "execute", current);
          if (current.actorId !== principal.actorId) throw new HarnessError("forbidden");
          if (restored) {
            const latest = await checkpoints.get(query.data);
            const step = Step.parse(restore.step);
            if (current.status !== "RUNNING" || restored.runId !== current.id || latest?.version !== restored.version
              || latest.lastEventSeq !== current.lastEventSeq || step.runId !== current.id || step.id !== executionState.stepId
              || (step.status !== "RUNNING" && !(step.status === "COMPLETED" && action === "finalize"))) {
              throw new HarnessError("resume_not_ready");
            }
            job.step = step;
            return current;
          }
          if (current.status !== "QUEUED") throw new HarnessError("conflict");
          return change(current, { type: "start" });
        });
        const elapsed = restored ? Math.max(0, Date.now() - Date.parse(job.step.createdAt)) : 0;
        timer = setTimeout(() => job.controller.abort(new HarnessError("run_timeout")), Math.max(1, limits.runTimeoutMs - elapsed));
        if (!restored) run = await serial(job, async () => {
          const current = await find(query.data);
          const time = now();
          job.step = Step.parse({ schemaVersion: 1, id: globalThis.crypto.randomUUID(), runId: current.id,
            index: 0, version: 0, phase: "model", attempt: 1, status: "PENDING", createdAt: time, updatedAt: time });
          const created = await write(current, "step.created", { stepId: job.step.id }, { step: { record: job.step, expectedVersion: null } });
          if (job.controller.signal.aborted || current.status === "CANCELLING") return created;
          return stepChange(created, job, "start");
        });
        const messageId = executionState?.messageId ?? globalThis.crypto.randomUUID();
        if (!restored) run = await serial(job, async () => write(await find(query.data), "message.started", { messageId }));
        const signal = job.controller.signal;
        let checkingCancellation = false;
        job.checkCancellation = async () => {
          if (checkingCancellation || signal.aborted) return;
          checkingCancellation = true;
          try {
            const saved = await find(query.data);
            if (saved.status === "CANCELLING") job.controller.abort(new HarnessError("cancelled"));
          } catch (error) { job.controller.abort(safeError(error)); }
          finally { checkingCancellation = false; }
        };
        cancellationPoll = setInterval(job.checkCancellation, 100);
        await job.checkCancellation();
        const priorOutput = restored?.messages[0];
        let text = priorOutput?.text ?? "";
        let summary = priorOutput?.parts?.filter(part => part.type === "reasoning-summary").map(part => part.text).join("") ?? "";
        let usage = executionState?.completion?.usage ?? null, failure = null, unknown = false, finished = action === "finalize";
        const message = (body = { text, summary }) => Message.parse({ text: body.text, parts: [
          ...(body.text ? [{ type: "text", text: body.text }] : []),
          ...(body.summary ? [{ type: "reasoning-summary", text: body.summary, visibility: "public" }] : []),
        ] });
        const checkpoint = async (current, body, phase, progress = executionState) => {
          const latest = await checkpoints.get({ runId: current.id });
          return Checkpoint.parse({ schemaVersion: 1, runId: current.id, version: (latest?.version ?? 0) + 1,
            lastEventSeq: current.lastEventSeq, phase, messages: [message(body)], pendingToolCallIds: [],
            ...(progress && { execution: progress }), createdAt: now() });
        };
        output = createOutputBuffer({ options: bufferOptions.data, initial: { text, summary }, readOutput: () => ({ text, summary }),
          onFailure: error => job.controller.abort(safeError(error)),
          commitDelta: (field, delta, body) => serial(job, async () => {
            const current = await find(query.data);
            await permit(principal, "execute", current);
            return write(current, "message.delta", { messageId, field, text: delta }, undefined,
              await checkpoint(current, body, "streaming"));
          }),
        });
        let calls = executionState?.calls ?? 0, reserved = executionState?.reservedTokens ?? 0;
        async function saveBoundary(phase, contextVersion, loop) {
          await output.flush();
          return serial(job, async () => {
            signal.throwIfAborted();
            const current = await find(query.data);
            if (current.status !== "RUNNING") throw new HarnessError("cancelled");
            await permit(principal, "execute", current);
            if (executionState && contextVersion !== executionState.contextVersion) throw new HarnessError("resume_not_ready");
            const progress = CheckpointExecution.parse({ messageId, stepId: job.step.id, contextVersion, calls, reservedTokens: reserved, loop });
            const saved = await checkpoint(current, output.snapshot(), phase, progress);
            await write(current, "checkpoint.saved", { version: saved.version, lastEventSeq: current.lastEventSeq + 1 }, undefined, saved);
            executionState = progress;
          });
        }
        const pump = (async () => {
          try {
            signal.throwIfAborted();
            if (finished) return;
            const grant = ExecutionBudget.safeParse(await interruptible(readBudget(run, principal, signal), signal));
            if (!grant.success) throw new HarnessError("budget_exceeded");
            const beforeModel = async stepNumber => {
              signal.throwIfAborted();
              await interruptible(permit(principal, "execute", run), signal);
              const current = ExecutionBudget.safeParse(await interruptible(readBudget(run, principal, signal), signal));
              if (stepNumber !== calls || calls >= limits.maxSteps) throw new HarnessError("model_step_limit");
              if (!current.success || calls >= Math.min(grant.data.modelCalls, current.data.modelCalls)) throw new HarnessError("budget_exceeded");
              const available = Math.min(grant.data.outputTokens, current.data.outputTokens) - reserved;
              const tokens = Math.min(limits.maxOutputTokens, run.definition.model.maxOutputTokens ?? limits.maxOutputTokens, available);
              if (tokens < 1) throw new HarnessError("budget_exceeded");
              calls++; reserved += tokens;
              if (executionState) await saveBoundary("streaming", executionState.contextVersion, executionState.loop);
              return { maxOutputTokens: tokens };
            };
            for await (const value of execute(run, { signal, stepId: job.step.id, limits: { ...limits }, beforeModel, boundary: saveBoundary })) {
              signal.throwIfAborted();
              if (finished) throw new HarnessError("invalid_input");
              const chunk = ModelChunk.parse(value);
              if (chunk.type === "text-delta" || chunk.type === "reasoning-summary") {
                const available = Math.min(limits.maxOutputChars - text.length - summary.length,
                  chunk.type === "reasoning-summary" ? 32_000 - summary.length : 100_000 - text.length);
                if (chunk.type === "text-delta") text += chunk.text.slice(0, available);
                else summary += chunk.text.slice(0, available);
                await output.append();
                if (chunk.text.length > available) throw new HarnessError("model_output_limit");
              }
              if (chunk.type === "usage") usage = Usage.parse(chunk.usage);
              if (chunk.type === "finish") {
                if (!calls) throw new HarnessError("invalid_input");
                if (chunk.reason === "length") throw new HarnessError("model_output_limit");
                if (chunk.reason === "content-filter") throw new HarnessError("model_content_filtered");
                if (chunk.reason === "tool-calls") throw new HarnessError("model_step_limit");
                finished = true;
              }
            }
            if (!finished) throw new HarnessError("model_error");
            // Applications may have a validated non-text result (Hosted's existing action proposal).
            // Default text-only execution still rejects an empty reply.
            if (validateOutput) {
              if (validateOutput({ text }) !== undefined) throw new HarnessError("invalid_input");
            } else if (!text.trim()) throw new HarnessError("model_error");
          } catch (error) { failure = safeError(error); }
        })();
        try { await interruptible(pump, signal); }
        catch {
          unknown = !(await acknowledge(pump, limits.cancellationTimeoutMs));
          failure = safeError(signal.reason);
        }
        // Flush outside the settlement lock; each delta uses the same per-Run mutation queue as cancel.
        await output.close();
        // One serialized settlement wins against cancellation. Late abandoned pumps never write storage.
        return await serial(job, async () => {
          let current = await find(query.data);
          if (current.status !== "CANCELLING") {
            try { await permit(principal, "execute", current); } catch (error) { failure = safeError(error); }
          }
          const cancelled = current.status === "CANCELLING";
          if (unknown) failure = new HarnessError("cancellation_failed");
          if (executionState && !cancelled && !failure && !executionState.completion && readCompletion) {
            const { loop, metadata } = readCompletion();
            executionState = CheckpointExecution.parse({ ...executionState, loop, completion: { usage, ...metadata } });
          }
          const phase = !executionState || executionState.completion ? "after-model" : "streaming";
          if (job.step.status !== "COMPLETED") {
            const type = unknown ? "unknown" : cancelled || job.step.status === "PENDING" ? "cancelled" : failure ? "fail" : "complete";
            const saved = executionState?.completion && type === "complete" ? await checkpoint(current, output.snapshot(), phase) : undefined;
            current = await stepChange(current, job, type, unknown, saved);
          }
          if (usage && JSON.stringify(current.usage) !== JSON.stringify(usage)) {
            const saved = executionState?.completion ? await checkpoint(current, output.snapshot(), phase) : undefined;
            current = await write({ ...current, usage }, "usage.updated", { usage }, undefined, saved);
          }
          const finalCheckpoint = await checkpoint(current, output.snapshot(), phase);
          if (cancelled && !unknown) return change(current, { type: "cancelled" }, finalCheckpoint);
          if (failure) return change(current, { type: "fail", code: failure.code === "cancelled" ? "model_error" : failure.code }, finalCheckpoint);
          return change(current, { type: "complete" }, finalCheckpoint, { messageId, message: message() });
        });
      } catch (error) {
        throw safeError(error);
      } finally {
        clearTimeout(timer);
        clearInterval(cancellationPoll);
        output?.stop();
        job.controller.abort();
        active.delete(query.data.runId);
      }
    },
    async cancel(raw, rawPrincipal) {
      const command = CancelCommand.safeParse(raw);
      const identity = Principal.safeParse(rawPrincipal);
      if (!command.success || !identity.success) throw new HarnessError("invalid_input");
      const job = active.get(command.data.runId);
      const work = async () => {
        const run = await find({ runId: command.data.runId });
        await permit(identity.data, "cancel", run);
        if (run.version !== command.data.expectedVersion) throw new HarnessError("conflict");
        if (run.status === "CANCELLING") {
          job?.controller.abort(new HarnessError("cancelled"));
          return run;
        }
        // Cross-process cancellation persists intent; only the execution owner acknowledges it.
        const cancelled = await change(run, { type: "cancel", cancelledBy: identity.data.actorId });
        job?.controller.abort(new HarnessError("cancelled"));
        return cancelled;
      };
      try { return await (job ? serial(job, work) : work()); }
      catch (error) { throw safeError(error); }
    },
  };
}
