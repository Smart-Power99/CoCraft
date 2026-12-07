import { createHash, randomUUID } from "node:crypto";
import { createUIMessageStream, pipeUIMessageStreamToResponse } from "ai";
import { HarnessError } from "../harness/core/errors.mjs";
import { settleInterrupted } from "../harness/core/recovery.mjs";
import { createRunExecution } from "../harness/core/run-execution.mjs";
import { createRunManager } from "../harness/core/run-manager.mjs";
import { createCommittedReader } from "../harness/events/committed-reader.mjs";
import { createUIMessageRunAdapter, writeUIMessageBatch } from "../harness/events/legacy-adapters.mjs";
import { executeSkillLoop } from "../harness/models/ai-sdk-adapter.mjs";
import { createSQLiteQueue } from "../harness/persistence/queue.mjs";
import { createSQLiteRepositories } from "../harness/persistence/sqlite.mjs";
import { Step } from "../harness/schemas/contracts.mjs";
import { LOAD_SKILL_ID, LOAD_SKILL_PERMISSION } from "../harness/skills/options.mjs";
import { HttpError } from "../shared/http.mjs";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
// The authenticated Local service represents one workspace account.
const principal = { actorId: "a93f3695-1f1d-4eba-a517-911fa4a7d64c" };
const digest = value => createHash("sha256").update(value).digest("hex");

function messageUuid(key) {
  // Local client IDs can be arbitrary strings. A deterministic v8 ID links retries to the same saved question.
  const bytes = Buffer.from(key, "hex");
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export function createLocalChatRuntime(store) {
  const db = store.harnessDatabase;
  const previousAttempt = db.prepare(`SELECT data FROM agent_runs WHERE actor_id=? AND session_id=?
    AND substr(client_request_id,1,32)=? ORDER BY rowid DESC LIMIT 1`);
  const missing = db.prepare(`SELECT r.session_id AS sessionId, c.data FROM agent_runs r
    JOIN agent_checkpoints c ON c.run_id=r.id AND c.version=(SELECT max(v.version) FROM agent_checkpoints v WHERE v.run_id=r.id)
    LEFT JOIN messages m ON m.threadId=r.session_id AND m.id=json_extract(c.data,'$.execution.messageId')
    WHERE r.actor_id=? AND r.status='COMPLETED' AND m.id IS NULL ORDER BY r.rowid`);

  function saveAnswer(sessionId, checkpoint) {
    const id = checkpoint?.execution?.messageId;
    const text = checkpoint?.messages[0]?.text;
    if (id && text && !store.message(sessionId, id)) {
      store.saveMessage(sessionId, { id, role: "assistant", parts: [{ type: "text", text }] });
    }
  }
  for (const row of missing.all(principal.actorId)) saveAnswer(row.sessionId, JSON.parse(row.data));

  return {
    async respond({ res, settings, skills, sessionId, inputId, text, history, system, selection, signal }) {
      const key = digest(JSON.stringify([sessionId, inputId])).slice(0, 32);
      const priorRow = previousAttempt.get(principal.actorId, sessionId, key);
      const prior = priorRow && JSON.parse(priorRow.data);
      const canAccess = (actorId, scope) => actorId === principal.actorId && scope.visibility === "private"
        && scope.sessionId === sessionId && Boolean(store.thread(sessionId));
      let lease;
      const policy = { authorize: access => canAccess(access.actorId, access.scope) };
      const queue = createSQLiteQueue(db, policy);
      const repo = createSQLiteRepositories(db, { ...policy, secrets: settings.apiKey ? [settings.apiKey] : [], lease: () => lease });
      if (prior?.status === "COMPLETED") {
        saveAnswer(sessionId, await repo.checkpoints.get({ runId: prior.id }));
        throw new HttpError(409, "该条消息已经处理，请刷新对话");
      }
      if (prior && !terminal.has(prior.status)) {
        const queued = queue.get(prior.id);
        if (queued?.attempt) lease = queue.claimInterrupted({ owner: randomUUID(), runId: prior.id, expectedVersion: prior.version });
        if (queued?.attempt && !lease) throw new HttpError(409, "上次运行仍在结算，请稍后重试");
        const row = db.prepare("SELECT data FROM agent_steps WHERE run_id=? AND status IN ('PENDING','RUNNING')").get(prior.id);
        await settleInterrupted(repo.runs, { run: prior, checkpoint: await repo.checkpoints.get({ runId: prior.id }),
          step: row && Step.parse(JSON.parse(row.data)), activeTools: await repo.toolCalls.unfinished({ runId: prior.id }),
          attempt: queued?.attempt ?? 0 });
        lease = undefined;
      }

      const agentTools = selection === "auto" ? [LOAD_SKILL_ID] : [];
      const model = { connectionId: "local-litellm", modelId: settings.chatModel };
      const definition = { id: "local-chat", kind: "chat", version: 1, systemPrompt: system,
        model, tools: agentTools, skills: selection === "auto" ? [...skills.keys()] : [] };
      const manager = createRunManager({ runs: repo.runs, authorize: async (actor, _action, scope) => {
        if (!canAccess(actor.actorId, scope)) throw new HarnessError("forbidden");
      }, readDefinition: async () => definition });
      const run = await manager.submit({ definition, trigger: { kind: "chat", messageId: messageUuid(key) },
        ...(prior && { retryOfRunId: prior.id }),
        input: { clientRequestId: key + randomUUID().replaceAll("-", ""), scope: { sessionId, visibility: "private" }, message: { text } },
      }, principal);
      const query = { runId: run.id };
      lease = queue.claim({ ...query, owner: randomUUID() });
      if (!lease) throw new HttpError(409, "本地对话仍在生成回复");
      const leaseIdentity = { ...query, owner: lease.owner, fencingToken: lease.fencingToken };
      const leaseController = new AbortController();
      const heartbeat = setInterval(() => {
        try { lease = queue.renew(leaseIdentity); }
        catch (_error) { leaseController.abort(new HarnessError("interrupted")); }
      }, 5000).unref();
      const reader = createCommittedReader({ ...repo, authorize: async (actor, current) => {
        if (!canAccess(actor.actorId, current.input.scope)) throw new HarnessError("forbidden");
      } });
      const adapter = createUIMessageRunAdapter({ reader, runId: run.id });
      const messages = [{ role: "system", parts: [{ type: "text", text: system }] }, ...history];
      const contextVersion = digest(JSON.stringify([model, messages, [...skills.values()].map(({ slug, name, body }) => [slug, name, body])]));
      let running;
      const stream = createUIMessageStream({ onError: error => new HarnessError(error instanceof HarnessError ? error.code : "internal_error").userMessage,
        execute: ({ writer }) => {
          let loop;
          const publish = async () => {
            const batch = await adapter.read(principal);
            if (!signal.aborted) writeUIMessageBatch(writer, batch);
          };
          const execution = createRunExecution({ checkpoints: repo.checkpoints, toolCalls: repo.toolCalls,
            runs: { ...repo.runs, commit: async (...args) => {
              const saved = await repo.runs.commit(...args);
              if (saved.status === "COMPLETED") saveAnswer(sessionId, await repo.checkpoints.get(query));
              await publish();
              return saved;
            } },
            authorize: async (actor, _action, current) => {
              if (!canAccess(actor.actorId, current.input.scope)) throw new HarnessError("forbidden");
            },
            readBudget: async () => ({ modelCalls: agentTools.length ? 2 : 1, outputTokens: 200_000 }),
            readCompletion: () => ({ loop }),
            validateOutput: message => {
              if (!message.text.trim()) throw new HarnessError("model_error");
            },
            limits: { maxSteps: agentTools.length ? 2 : 1, runTimeoutMs: 120_000, maxOutputChars: 100_000 },
            execute: (current, controls) => executeSkillLoop({ runId: current.id, stepId: controls.stepId, model, messages }, {
              ...controls.limits, connection: settings, beforeModel: controls.beforeModel,
              signal: AbortSignal.any([controls.signal, leaseController.signal]),
            }, { skills, skill: selection, agentToolIds: new Set(agentTools), toolPermissions: new Set([LOAD_SKILL_PERMISSION]),
              authorize: async () => { if (!canAccess(principal.actorId, current.input.scope)) throw new HarnessError("forbidden"); },
              beforeTool: controls.beforeTool, boundary: (phase, progress, update) => controls.boundary(phase, contextVersion, progress, update),
              onComplete: result => { loop = result; },
            }),
          });
          async function cancel() {
            for (let attempt = 0; attempt < 8; attempt++) {
              const current = await repo.runs.get(query);
              if (terminal.has(current.status)) return;
              try { await execution.cancel({ ...query, expectedVersion: current.version }, principal); return; }
              catch (error) { if (error.code !== "conflict" || attempt === 7) throw error; }
            }
          }
          let cancellation;
          const stop = () => { cancellation = cancel(); void cancellation.catch(() => {}); };
          signal.addEventListener("abort", stop, { once: true });
          running = (async () => {
            try {
              if (signal.aborted) stop();
              else await execution.executeRun(query, principal);
            } finally {
              signal.removeEventListener("abort", stop);
              await cancellation;
            }
          })();
          return running;
        },
      });
      try {
        await pipeUIMessageStreamToResponse({ response: res, stream });
      } finally {
        try { await running; }
        finally { clearInterval(heartbeat); }
      }
    },
  };
}
