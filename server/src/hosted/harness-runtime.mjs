import { createRunManager } from "../harness/core/run-manager.mjs";
import { createRunExecution } from "../harness/core/run-execution.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { persistenceGuard } from "../harness/core/persistence-policy.mjs";
import { createSQLiteRepositories } from "../harness/persistence/sqlite.mjs";
import { migrateHarness } from "../harness/persistence/migrations.mjs";
import { createCommittedReader } from "../harness/events/committed-reader.mjs";
import { createHostedRunAdapter } from "../harness/events/legacy-adapters.mjs";
import { executeSkillLoop } from "../harness/models/ai-sdk-adapter.mjs";
import { imagePart, actionMarker } from "../harness/context/hosted-context.mjs";
import { observePersonalResponse } from "./model-observation.mjs";
import { requireWriter } from "./rooms.mjs";
import { transaction } from "./db.mjs";
import { z } from "zod";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const actionText = z.string().trim().min(1).max(1500);
const proposalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("notes"), text: actionText }),
  z.strictObject({ kind: z.literal("generate"), text: actionText }),
  z.strictObject({ kind: z.literal("revise"), text: actionText, baseId: z.uuid() }),
]);

// Synchronous history/SSE snapshots read only committed state, including when the flag is off.
// The application has already authorized the business message's room before calling this.
export function persistedOutput(db, message) {
  if (message.data?.execution !== "harness") return null;
  const row = db.prepare("SELECT data FROM agent_runs WHERE session_id=? AND client_request_id=?").get(message.roomId, message.id);
  if (!row) return { text: "", reasoning: "", reasoningMs: null, run: null };
  const run = JSON.parse(row.data);
  const saved = db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? ORDER BY version DESC LIMIT 1").get(run.id);
  const body = saved ? JSON.parse(saved.data).messages[0] : null;
  return { text: body?.text ?? "", reasoning: body?.parts?.filter(p => p.type === "reasoning-summary").map(p => p.text).join("") ?? "",
    reasoningMs: null, run };
}

/** Hosted application adapter. SDK remains the only tool loop; no worker or automatic retry. */
export function createHostedRuntime({ db, config, rooms, messages, models, events, skills, storage, prompt }) {
  migrateHarness(db);
  const readUser = db.prepare("SELECT * FROM users WHERE id=?");
  const fileById = db.prepare("SELECT * FROM files WHERE id=? AND room_id=? AND message_id IS NOT NULL AND state='ready'");
  const activeSecrets = settings => [settings.apiKey, config.secret, config.storage?.secretKey, config.storage?.accessKey].filter(Boolean);

  return {
    validateInput(text, settings) { persistenceGuard(activeSecrets(settings))(text); },
    async run(job, room, trigger, assistant, settings) {
      const principal = { actorId: assistant.author.id };
      let adapter, execution, runId, publishing = Promise.resolve(), cancelling;
      let proposal;
      const observation = { pending: [], refusal: "", filtered: false };
      const data = { ...assistant.data };
      const authorize = (actorId, write = false) => {
        try {
          if (!readUser.get(actorId)) throw new Error();
          const current = rooms.requireMember(room.id, actorId);
          if (write) requireWriter(current);
          return current;
        } catch { throw new HarnessError("forbidden"); }
      };
      const permit = async identity => { authorize(identity.actorId, true); };
      const secrets = activeSecrets(settings);
      const inspect = persistenceGuard(secrets);
      const repo = createSQLiteRepositories(db, {
        secrets,
        authorize: access => {
          if (access.actorId !== principal.actorId || access.scope.sessionId !== room.id
            || access.scope.visibility !== (room.private_chat ? "private" : "room")
            || access.scope.roomId !== (room.private_chat ? undefined : room.id)) return false;
          try { authorize(principal.actorId, !["read", "events", "checkpoint", "observe"].includes(access.action)); return true; }
          catch { return false; }
        },
      });
      const projectMessage = ({ run, projection }) => transaction(db, () => {
        authorize(principal.actorId);
        const record = messages.get(room.id, assistant.id);
        if (!record || record.replyTo !== trigger.id || record.author?.id !== principal.actorId) throw new HarnessError("forbidden");
        if (!terminal.has(run.status) || record.status !== "streaming") return record;
        const output = projection.messages[0];
        data.runStatus = run.status;
        data.executionMetrics = job.metrics.finish(run.status === "COMPLETED");
        inspect(data);
        if (proposal) inspect(proposal);
        const final = messages.finish(room.id, assistant.id, {
          status: { COMPLETED: "done", FAILED: "failed", CANCELLED: "stopped" }[run.status],
          text: output?.body.text ?? "", reasoning: output?.reasoningSummary ?? "",
          error: run.error ? { code: run.error.code, message: run.error.userMessage } : null,
          stoppedBy: projection.cancelledBy, data: { ...data, ...(proposal && { proposal }) },
        });
        models.settle(assistant.id, run.status === "FAILED");
        return final;
      });
      let sentText = 0, sentReasoning = 0;
      const publish = () => {
        const next = publishing.then(async () => {
          const run = await repo.runs.get({ runId });
          if (!terminal.has(run.status) && data.runStatus !== run.status) {
            authorize(principal.actorId);
            data.runStatus = run.status;
            events.message(transaction(db, () => messages.updateData(room.id, assistant.id, data)));
          }
          const batch = await adapter.read(principal);
          for (const frame of batch.frames) {
            if (frame.event === "message") events.message(frame.data);
            else if (frame.event === "snapshot") {
              for (const field of ["text", "reasoning"]) {
                const text = frame.data[field];
                if (text) events.delta(room.id, assistant.id, field, text, 0);
                if (field === "text") sentText = text.length; else sentReasoning = text.length;
              }
            } else {
              const field = frame.event === "delta" ? "text" : "reasoning";
              events.delta(room.id, assistant.id, field, frame.data.text, field === "text" ? sentText : sentReasoning);
              if (field === "text") sentText += frame.data.text.length; else sentReasoning += frame.data.text.length;
            }
          }
        });
        publishing = next.catch(() => {});
        return next;
      };
      const cancel = async () => {
        if (!runId) return;
        for (let attempts = 0; attempts < 8; attempts++) {
          const run = await repo.runs.get({ runId });
          if (terminal.has(run.status) || run.status === "CANCELLING") return;
          try { return await execution.cancel({ runId, expectedVersion: run.version }, { actorId: job.stoppedBy ?? principal.actorId }); }
          catch (error) { if (error.code !== "conflict" || attempts === 7) throw error; }
        }
      };
      const onAbort = () => {
        if (job.interrupted) return;
        cancelling ??= cancel(); void cancelling.catch(() => {});
      };
      try {
        authorize(principal.actorId, true);
        const { request, works = [] } = await prompt(authorize(principal.actorId, true), trigger,
          { ...settings, options: {} }, false, job.controller.signal, true);
        const assembledRoom = authorize(principal.actorId, true);
        const disabled = JSON.parse(readUser.get(principal.actorId).disabled_skills);
        const selectedSkills = settings.groupAi ? new Map() : new Map([...skills].filter(([slug]) => !disabled.includes(slug)));
        const model = { connectionId: settings.groupAi ? "hosted-room" : "hosted-personal", modelId: settings.chatModel,
          ...(settings.temperature !== undefined && { temperature: settings.temperature }),
          ...(settings.maxOutputTokens && { maxOutputTokens: settings.maxOutputTokens }),
          ...(settings.reasoningEffort && { reasoningEffort: settings.reasoningEffort }) };
        const definition = { id: settings.groupAi ? "hosted-room" : "hosted-personal", version: 1,
          kind: settings.groupAi ? "room" : "chat", systemPrompt: request.system,
          model, tools: [], skills: [...selectedSkills.keys()] };
        const manager = createRunManager({ runs: repo.runs, authorize: permit, readDefinition: async () => definition });
        const scope = room.private_chat ? { sessionId: room.id, visibility: "private" }
          : { sessionId: room.id, roomId: room.id, visibility: "room", roomContextRevision: assembledRoom.seq };
        const run = await manager.submit({ definition, trigger: { kind: settings.groupAi ? "room-mention" : "chat", messageId: trigger.id },
          input: { clientRequestId: assistant.id, scope, message: { text: trigger.text,
            parts: [...(trigger.text ? [{ type: "text", text: trigger.text }] : []),
              ...trigger.attachments.map(file => ({ type: "image", fileId: file.id, mediaType: file.mediaType }))] } } }, principal);
        runId = run.id;
        const reader = createCommittedReader({ ...repo, authorize: async identity => { authorize(identity.actorId); } });
        adapter = createHostedRunAdapter({ reader, runId, messageId: assistant.id, projectMessage });
        const runs = { ...repo.runs, commit: async (...args) => {
          const saved = await repo.runs.commit(...args);
          await publish();
          return saved;
        } };
        execution = createRunExecution({ runs, checkpoints: repo.checkpoints,
          validateOutput: ({ text }) => { if (!text.trim() && !proposal) throw new HarnessError("model_error"); },
          authorize: async (identity, action, current) => {
            const member = authorize(identity.actorId, true);
            if (action === "execute" && identity.actorId !== current.actorId) throw new HarnessError("forbidden");
            if (action === "cancel" && identity.actorId !== current.actorId && member.role !== "owner") throw new HarnessError("forbidden");
          },
          readBudget: async () => {
            authorize(principal.actorId, true);
            // The admission transaction already reserved the real daily quota exactly once.
            if (settings.usage && !db.prepare("SELECT 1 FROM ai_pending_usage WHERE message_id=?").get(assistant.id)) throw new HarnessError("budget_exceeded");
            return { modelCalls: 2, outputTokens: 200_000 };
          },
          limits: { maxOutputChars: settings.groupAi ? 30_000 : 100_000, maxOutputTokens: settings.maxOutputTokens ?? 4096 },
          execute: async function* (current, controls) {
            let outputMarked = false;
            const markOutput = () => {
              job.metrics.token();
              authorize(principal.actorId, true);
              if (outputMarked) return;
              models.markOutput(assistant.id);
              outputMarked = true;
            };
            const connection = { ...settings, api: settings.groupAi ? "openai-compatible" : "openai-chat" };
            if (room.private_chat) connection.fetch = observePersonalResponse(settings.fetch, observation, () => {
              if (controls.signal.aborted) return;
              markOutput();
              if (!data.reasoningStarted) {
                data.reasoningStarted = true;
                events.message(transaction(db, () => messages.updateData(room.id, assistant.id, data)));
              }
            });
            const rawMessages = request.messages ?? [{ role: "user", content: request.prompt }];
            const modelMessages = [{ role: "system", parts: [{ type: "text", text: request.system }] },
              ...rawMessages.map(message => ({ role: message.role, parts: typeof message.content === "string"
                ? [{ type: "text", text: message.content }]
                : message.content.map(part => part.type === "image" ? { type: "image", fileId: part.image } : part) }))];
            let tail = "", marked = false;
            for await (const chunk of executeSkillLoop({ runId, stepId: controls.stepId, model, messages: modelMessages }, {
              connection, signal: AbortSignal.any([controls.signal, job.controller.signal]),
              beforeModel: controls.beforeModel, ...controls.limits, onOutput: markOutput,
              readImage: async (fileId, context) => {
                authorize(principal.actorId, true);
                const file = fileById.get(fileId, room.id);
                if (!file) throw new HarnessError("forbidden");
                const part = await imagePart(storage, file, context.signal);
                authorize(principal.actorId, true);
                return { bytes: part.image, mediaType: part.mediaType };
              },
            }, { skills: selectedSkills, skill: settings.groupAi ? "none" : settings.skill,
              authorize: async () => { authorize(principal.actorId, true); } })) {
              if (chunk.type === "text-delta") { markOutput(); job.metrics.text(); }
              if (chunk.type === "usage") job.metrics.usage(chunk.usage);
              if (chunk.type === "usage" && chunk.usage.reasoningTokens !== undefined) data.reasoningTokens = chunk.usage.reasoningTokens;
              if (!settings.groupAi || chunk.type !== "text-delta") {
                if (chunk.type === "finish") {
                  if (settings.groupAi && !marked && tail) yield { type: "text-delta", text: tail };
                  if (marked) {
                    try {
                      const parsed = proposalSchema.safeParse(JSON.parse(tail));
                      if (parsed.success) {
                        const base = parsed.data.kind === "revise" && works.find(work => work.id === parsed.data.baseId);
                        if (parsed.data.kind !== "revise" || base) proposal = { ...parsed.data, ...(base && { baseTitle: base.title }) };
                      }
                    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
                    if (proposal) inspect(proposal);
                  }
                  await Promise.all(observation.pending);
                  if (observation.refusal.trim()) {
                    data.guardrail = "refused";
                    inspect(observation.refusal);
                    yield { type: "text-delta", text: observation.refusal.trim() };
                  }
                }
                yield chunk;
                continue;
              }
              tail += chunk.text;
              if (marked) continue;
              const index = tail.indexOf(actionMarker);
              if (index >= 0) {
                if (index) yield { type: "text-delta", text: tail.slice(0, index) };
                tail = tail.slice(index + actionMarker.length); marked = true;
              } else {
                // Hold every possible marker prefix, even across one-character deltas.
                let keep = Math.min(actionMarker.length - 1, tail.length);
                while (keep && !actionMarker.startsWith(tail.slice(-keep))) keep--;
                const text = tail.slice(0, tail.length - keep);
                tail = tail.slice(tail.length - keep);
                if (text) yield { type: "text-delta", text };
              }
            }
          },
        });
        job.cancel = () => { cancelling ??= cancel(); return cancelling; };
        job.controller.signal.addEventListener("abort", onAbort, { once: true });
        await publish();
        if (job.controller.signal.aborted) {
          if (job.interrupted) throw new HarnessError("interrupted");
          await cancel(); return;
        }
        if (run.status === "QUEUED") await execution.executeRun({ runId }, principal);
        else if (terminal.has(run.status)) await publish();
        else throw new HarnessError("conflict");
        if (cancelling) await cancelling;
      } catch (cause) {
        // Security/storage cleanup publishes only already committed text, never late model memory.
        const error = job.interrupted ? new HarnessError("interrupted") : cause instanceof HarnessError ? cause : new HarnessError("internal_error");
        const current = messages.get(room.id, assistant.id);
        if (current?.status === "streaming") {
          data.executionMetrics = job.metrics.finish();
          const saved = persistedOutput(db, current);
          const final = transaction(db, () => {
            const status = saved?.run?.status;
            const cancelledBy = status === "CANCELLED" && db.prepare(`SELECT json_extract(data,'$.payload.cancelledBy') AS actor
              FROM agent_events WHERE run_id=? AND type IN ('run.cancelling','run.cancelled')
              AND json_extract(data,'$.payload.cancelledBy') IS NOT NULL ORDER BY seq DESC LIMIT 1`).get(saved.run.id)?.actor;
            const result = messages.finish(room.id, assistant.id, { text: saved?.text ?? "", reasoning: saved?.reasoning ?? "",
              status: status === "COMPLETED" ? "done" : status === "CANCELLED" ? "stopped" : "failed",
              stoppedBy: cancelledBy || null,
              error: ["COMPLETED", "CANCELLED"].includes(status) ? null : saved?.run?.error
                ? { code: saved.run.error.code, message: saved.run.error.userMessage } : { code: error.code, message: error.userMessage }, data });
            models.settle(assistant.id, !["COMPLETED", "CANCELLED"].includes(status));
            return result;
          });
          events.message(final);
        }
        console.error(`Hosted Runtime 未完成：${error.code}`);
      } finally {
        job.controller.signal.removeEventListener("abort", onAbort);
        await Promise.all(observation.pending);
        await publishing;
      }
    },
  };
}
