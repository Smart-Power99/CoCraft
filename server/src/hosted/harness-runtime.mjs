import { failedToolResult } from "../harness/tools/results.mjs";
import { executeDirectImage } from "../harness/tools/direct-image.mjs";
import { createHmac } from "node:crypto";
import { Checkpoint, Step, ToolCall } from "../harness/schemas/contracts.mjs";
import { canonicalJson } from "../harness/schemas/canonical-json.mjs";
import { recoveryAction, recordRecoveredAttempt, settleInterrupted } from "../harness/core/recovery.mjs";
import { createRunManager } from "../harness/core/run-manager.mjs";
import { createRunExecution } from "../harness/core/run-execution.mjs";
import { builtInAgent, defineAgent } from "../harness/core/agent-registry.mjs";
import { createAgentHooks } from "../harness/core/hooks.mjs";
import { abortable } from "../harness/core/execution-policy.mjs";
import { transitionRun } from "../harness/core/state-machine.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { persistenceGuard } from "../harness/core/persistence-policy.mjs";
import { createSQLiteRepositories } from "../harness/persistence/sqlite.mjs";
import { createSQLiteQueue, ownsLease } from "../harness/persistence/queue.mjs";
import { createCommittedReader } from "../harness/events/committed-reader.mjs";
import { createHostedRunAdapter } from "../harness/events/legacy-adapters.mjs";
import { executeSkillLoop } from "../harness/models/ai-sdk-adapter.mjs";
import { LOAD_SKILL_ID, LOAD_SKILL_PERMISSION, READ_SKILL_REFERENCE_ID } from "../harness/skills/options.mjs";
import { artifactTool, attachmentTool } from "../harness/tools/read-tools.mjs";
import { roomSuggestionInput, roomSuggestionName } from "../harness/tools/room-tools.mjs";
import { inputToolId, inputToolPermission } from "../harness/schemas/elicitation.mjs";
import { imagePart, actionMarker } from "../harness/context/hosted-context.mjs";
import { createHostedRunContext, hostedContextVersion } from "../harness/context/hosted-run-context.mjs";
import { observePersonalResponse } from "./model-observation.mjs";
import { createRunWorker } from "./run-worker.mjs";
import { requireWriter } from "./rooms.mjs";
import { transaction } from "./db.mjs";
import { encryption } from "./secrets.mjs";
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
export function persistedOutput(db, message, knownRun) {
  if (message.data?.execution !== "harness") return null;
  const row = !knownRun && db.prepare("SELECT data FROM agent_runs WHERE session_id=? AND client_request_id=?").get(message.roomId, message.id);
  if (!knownRun && !row) return { text: "", reasoning: "", reasoningMs: null, run: null };
  const run = knownRun ?? JSON.parse(row.data);
  const saved = db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? AND last_event_seq<=? ORDER BY version DESC LIMIT 1").get(run.id, run.lastEventSeq);
  const checkpoint = saved ? JSON.parse(saved.data) : null;
  const body = checkpoint?.messages[0];
  return { text: body?.text ?? "", reasoning: body?.parts?.filter(p => p.type === "reasoning-summary").map(p => p.text).join("") ?? "",
    reasoningMs: null, run, checkpoint };
}

/** Hosted application adapter for Run admission and worker execution. */
export function createHostedRuntime({ db, config, imageCreation, rooms, messages, models, events, skills, storage, prompt, legacyCount, readRunFile, readWorkVersion,
  readContextWorks, readTaskMemory, readContextFacts, stageRunArtifact, linkRunArtifact, approvalTools = [], approvalTtlMs = 300_000, toolsForScope = () => [], agentHooks }) {
  if (!Number.isSafeInteger(approvalTtlMs) || approvalTtlMs < 1 || approvalTtlMs > 86_400_000
    || approvalTools.some(tool => tool.definition.risk !== "read" || tool.definition.approvalRequired !== true)) {
    throw new HarnessError("invalid_input");
  }
  const worker = createRunWorker({ config, legacyCount });
  const hooks = createAgentHooks(agentHooks);
  const readUser = db.prepare("SELECT * FROM users WHERE id=?");
  const fileById = db.prepare("SELECT * FROM files WHERE id=? AND room_id=? AND message_id IS NOT NULL AND state='ready'");
  const runStatus = db.prepare("SELECT status,last_event_seq FROM agent_runs WHERE id=?");
  const retained = db.prepare(`SELECT p.ciphertext FROM agent_tool_payloads p JOIN agent_tool_calls t ON t.id=p.tool_call_id
    WHERE t.run_id=? AND t.id=? AND t.status='COMPLETED'`);
  const toolPayloads = encryption(config.secret, "harness-tool-payload-v1");
  const activeSecrets = settings => [settings.apiKey, config.secret, config.storage?.secretKey, config.storage?.accessKey].filter(Boolean);
  function toolScope(session, actorId) {
    const roomId = session.private_chat ? rooms.workbenchRoom(session.id, actorId) : session.id;
    return { sessionId: session.id, actorId, visibility: session.private_chat ? "private" : "room", ...(roomId && { roomId }) };
  }
  function mayUseApprovalTools(scope) {
    try {
      const session = rooms.requireMember(scope.sessionId, scope.actorId);
      if ((session.private_chat ? "private" : "room") !== scope.visibility) return false;
      requireWriter(session);
      if (scope.roomId) requireWriter(rooms.requireMember(scope.roomId, scope.actorId));
      return true;
    } catch (error) {
      if ([401, 403, 404].includes(error.status)) return false;
      throw error;
    }
  }
  async function scopedTools(scope) {
    if (!mayUseApprovalTools(scope)) return [];
    const configured = await toolsForScope(scope);
    const tools = scope.visibility === "private" ? [...approvalTools, ...configured]
      : configured.filter(tool => tool.definition.risk === "read" && !tool.definition.approvalRequired);
    return tools.filter(tool => tool.available(scope)).map(tool => ({ ...tool,
      available: current => mayUseApprovalTools(current) && tool.available(current) }));
  }

  async function failUnclaimed(run, code) {
    if (run?.status !== "QUEUED") return;
    // Failure cleanup can settle a never-started task after membership is revoked.
    const pending = db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(run.id);
    if (pending?.attempt !== 0) return;
    const repo = createSQLiteRepositories(db, { authorize: access => access.runId === run.id && access.action === "commit" });
    const next = transitionRun(run, { type: "fail", expectedVersion: run.version, code }, { now: new Date().toISOString() });
    try {
      await repo.runs.commit(next, run.version, { schemaVersion: 1, id: crypto.randomUUID(), runId: run.id,
        actorId: run.actorId, scope: run.input.scope, traceId: run.traceId, seq: run.lastEventSeq + 1,
        timestamp: next.updatedAt, type: "run.failed", payload: { status: "FAILED", error: next.error } });
    } catch (error) { if (error.code !== "conflict") throw error; }
  }

  const abandoned = db.prepare(`SELECT r.id, r.session_id, r.client_request_id FROM agent_runs r
    LEFT JOIN agent_run_queue q ON q.run_id=r.id
    WHERE r.status IN ('CREATED','RUNNING','CANCELLING') OR (r.status='QUEUED' AND q.attempt>0)`);
  const pendingEffect = db.prepare(`SELECT data FROM agent_tool_calls WHERE run_id=? AND status IN ('RUNNING','UNKNOWN')
    AND coalesce(json_extract(data,'$.externalJobId'),json_extract(data,'$.idempotencyKey')) IS NOT NULL ORDER BY id LIMIT 1`);
  async function settleBoundRun(record, runId, error, currentLease) {
    const saved = persistedOutput(db, record);
    const run = saved?.run;
    if (!run || run.id !== runId || terminal.has(run.status) || run.status === "SUSPENDED"
      || run.actorId !== record.author?.id || run.trigger.messageId !== record.replyTo) return null;
    const policy = { authorize: access => access.runId === runId && access.scope.sessionId === record.roomId };
    const queue = createSQLiteQueue(db, policy);
    const existing = queue.get(runId);
    if (run.status === "QUEUED" && !existing?.attempt) return null;
    // A cleanup lease invalidates the prior writer without counting as a model attempt.
    const held = currentLease ?? (existing?.attempt > 0
      ? queue.claimInterrupted({ owner: `settle:${process.pid}:${crypto.randomUUID()}`, runId, expectedVersion: run.version }) : null);
    if (existing?.attempt > 0 && !held) return null;
    const repo = createSQLiteRepositories(db, { ...policy, lease: () => held });
    const fresh = await repo.runs.get({ runId });
    if (!fresh || terminal.has(fresh.status) || fresh.status === "SUSPENDED") return null;
    const checkpoint = await repo.checkpoints.get({ runId });
    const stepRow = db.prepare("SELECT data FROM agent_steps WHERE run_id=? AND status IN ('PENDING','RUNNING') ORDER BY step_index DESC LIMIT 1").get(runId);
    const effectRow = pendingEffect.get(runId);
    try {
      return await settleInterrupted(repo.runs, { run: fresh, checkpoint, attempt: held?.attempt ?? existing?.attempt ?? 0, error: error === "cancelled" ? "interrupted" : error,
        step: stepRow && Step.parse(JSON.parse(stepRow.data)), effect: effectRow && ToolCall.parse(JSON.parse(effectRow.data)),
        activeTools: effectRow ? [] : await repo.toolCalls.unfinished({ runId }) });
    } catch (cause) { if (cause.code === "conflict") return null; throw cause; }
  }

  return {
    wake: worker.wake,
    close: worker.close,
    failUnclaimed,
    orphanCandidates() { return abandoned.all(); },
    settleBoundRun,
    async reconcileImage(run) {
      if (!imageCreation || !config.harnessRoomOperations || run.suspension?.reason !== "external") return;
      const job = imageCreation.jobsForRun(run.id, run.actorId).find(job => job.tool_call_id === run.suspension.toolCallId);
      if (job && db.prepare("SELECT 1 FROM agent_events WHERE run_id=? AND type='run.cancelling'").get(run.id)) {
        imageCreation.cancel(run.id, run.actorId);
        job.cancel_requested = 1;
      }
      const callRow = !job && db.prepare("SELECT data FROM agent_tool_calls WHERE run_id=? AND id=?").get(run.id, run.suspension.toolCallId);
      const call = callRow && ToolCall.parse(JSON.parse(callRow.data));
      if (!job && !["cocraft.generate_image", "cocraft.edit_image"].includes(call?.definition?.id)) return;
      try {
        // This adapter durably reserves before sending HTTP. No ledger row proves it never purchased.
        const result = job ? await imageCreation.poll(job) : failedToolResult("failed", new HarnessError("external_failed"));
        if (!result) return;
        const repo = createSQLiteRepositories(db, { authorize: request => {
          if (request.runId !== run.id) return false;
          try { requireWriter(rooms.requireMember(run.input.scope.sessionId, run.actorId)); return true; }
          catch { return false; }
        } });
        await repo.external.resolve({ runId: run.id, toolCallId: job?.tool_call_id ?? call.id, result,
          cancelled: Boolean(job?.cancel_requested || !job && db.prepare("SELECT 1 FROM agent_events WHERE run_id=? AND type='run.cancelling'").get(run.id)),
          payload: content => toolPayloads.encrypt(JSON.stringify({ runId: run.id, id: job?.tool_call_id ?? call.id, content })) });
      } catch (error) {
        if (!["conflict", "resume_not_ready"].includes(error.code)) console.error("Hosted 图片结果仍待核实");
      }
    },
    advanceApproval(run) {
      const repo = createSQLiteRepositories(db, { authorize: access => access.runId === run.id && access.actorId === run.actorId });
      return repo.approvals.advance({ runId: run.id });
    },
    async approvalBinding(run, call) {
      if (run.input.scope.visibility !== "private") return null;
      let session;
      try { session = rooms.requireMember(run.input.scope.sessionId, run.actorId); }
      catch (error) { if ([401, 403, 404].includes(error.status)) return null; throw error; }
      const scope = toolScope(session, run.actorId);
      scope.suggestionVersions = [...(run.input.contextAnchor?.works ?? []).map(work => work.id),
        ...(run.input.baseVersionId ? [run.input.baseVersionId] : [])];
      const tool = (await scopedTools(scope)).find(item =>
        item.definition.id === call.definition?.id && item.definition.version === call.definition?.version);
      if (!tool || !run.definition.tools.includes(tool.definition.id) || !tool.available(scope)) return null;
      const resource = tool.bind(call.arguments, scope);
      return resource && { resource, description: tool.definition.description, risk: tool.definition.risk, effect: tool.effect,
        ...tool.describe?.(call.arguments, scope) };
    },
    findRecovery(record) {
      const saved = persistedOutput(db, record);
      const run = saved?.run;
      if (!["RUNNING", "QUEUED"].includes(run?.status) || run.actorId !== record.author?.id || run.trigger.messageId !== record.replyTo) return null;
      if (!saved.checkpoint || pendingEffect.get(run.id)) return null;
      const checkpoint = Checkpoint.parse(saved.checkpoint);
      const action = recoveryAction(checkpoint);
      if (!action || checkpoint.lastEventSeq !== run.lastEventSeq) return null;
      const resumedPause = run.status === "QUEUED" && action === "tools" && checkpoint.pendingToolCallIds.length === 1
        && Boolean(checkpoint.execution.resumedAt);
      if (run.status === "QUEUED" && !resumedPause) return null;
      const row = db.prepare("SELECT data FROM agent_steps WHERE run_id=? AND id=?").get(run.id, checkpoint.execution.stepId);
      if (!row) return null;
      const step = Step.parse(JSON.parse(row.data));
      if (step.status !== "RUNNING" && !(step.status === "COMPLETED" && action === "finalize")) return null;
      return { run, checkpoint, step, action, resumedPause };
    },
    validateInput(text, settings) { persistenceGuard(activeSecrets(settings))(text); },
    async run(job, room, trigger, assistant, settings, restore, retryOfRunId) {
      const principal = { actorId: assistant.author.id };
      let adapter, execution, runId, heldLease, heartbeat, publishing = Promise.resolve(), cancelling, notified = false;
      let proposal = restore?.checkpoint.execution?.completion?.proposal;
      let completedLoop;
      const observation = { pending: [], refusal: "", filtered: false };
      const data = { ...assistant.data };
      if (restore?.checkpoint.execution?.completion?.refused) data.guardrail = "refused";
      const reportedReasoning = restore?.checkpoint.execution?.completion?.usage?.reasoningTokens;
      if (reportedReasoning !== undefined) data.reasoningTokens = reportedReasoning;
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
        secrets, lease: () => heldLease,
        authorize: access => {
          if (access.action === "retry-source") {
            if (access.runId !== retryOfRunId || access.scope.sessionId !== room.id) return false;
            try { return access.actorId === principal.actorId || authorize(principal.actorId, true).role === "owner"; }
            catch { return false; }
          }
          if (access.actorId !== principal.actorId || access.scope.sessionId !== room.id
            || access.scope.visibility !== (room.private_chat ? "private" : "room")
            || access.scope.roomId !== (room.private_chat ? undefined : room.id)) return false;
          try { authorize(principal.actorId, !["read", "events", "checkpoint", "observe"].includes(access.action)); return true; }
          catch { return false; }
        },
      });
      function assertLease() {
        if (!ownsLease(db, runId, heldLease)) throw new HarnessError("conflict");
      }
      const projectMessage = ({ run, projection }) => {
        let artifactEvent;
        const final = transaction(db, () => {
        authorize(principal.actorId);
        const record = messages.get(room.id, assistant.id);
        if (!record || record.replyTo !== trigger.id || record.author?.id !== principal.actorId) throw new HarnessError("forbidden");
        if (!terminal.has(run.status) || record.status !== "streaming") return record;
        const latest = persistedOutput(db, record);
        if (latest?.run?.version !== run.version) throw new HarnessError("conflict");
        if (heldLease) assertLease();
        else if (db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(runId)?.attempt > 0) throw new HarnessError("conflict");
        const output = projection.messages[0];
        data.runStatus = run.status;
        if (!restore) data.executionMetrics = job.metrics.finish(run.status === "COMPLETED");
        inspect(data);
        const committedProposal = latest.checkpoint?.execution?.completion?.proposal;
        if (committedProposal) inspect(committedProposal);
        if (run.status === "COMPLETED") artifactEvent = linkRunArtifact(record, runId, output?.body.text ?? "");
        const projected = messages.finish(room.id, assistant.id, {
          status: { COMPLETED: "done", FAILED: "failed", CANCELLED: "stopped" }[run.status],
          text: output?.body.text ?? "", reasoning: output?.reasoningSummary ?? "",
          error: run.error ? { code: run.error.code, message: run.error.userMessage } : null,
          stoppedBy: projection.cancelledBy, data: { ...data, ...(committedProposal && run.status === "COMPLETED" && { proposal: committedProposal }) },
        });
        models.settle(assistant.id, run.status === "FAILED" || (run.status === "CANCELLED" && !heldLease));
        return projected;
        });
        if (artifactEvent) events.message(artifactEvent);
        return final;
      };
      let sentText = 0, sentReasoning = 0;
      const publish = () => {
        const next = publishing.then(async () => {
          const run = await repo.runs.get({ runId });
          if (heldLease) assertLease();
          if (!heldLease && run.status !== "QUEUED" && !terminal.has(run.status)) return;
          if (!terminal.has(run.status) && data.runStatus !== run.status) {
            authorize(principal.actorId);
            data.runStatus = run.status;
            events.message(transaction(db, () => {
              if (heldLease) assertLease();
              return messages.updateData(room.id, assistant.id, data);
            }));
          }
          const batch = await adapter.read(principal);
          if (heldLease) assertLease();
          for (const frame of batch.frames) {
            if (frame.event === "message") events.message(frame.data);
            else if (frame.event === "snapshot") {
              for (const field of ["text", "reasoning"]) {
                const text = frame.data[field];
                if (text) events.delta(room.id, assistant.id, field, text, 0, true);
                if (field === "text") sentText = text.length; else sentReasoning = text.length;
              }
            } else {
              const field = frame.event === "delta" ? "text" : "reasoning";
              events.delta(room.id, assistant.id, field, frame.data.text, field === "text" ? sentText : sentReasoning, true);
              if (field === "text") sentText += frame.data.text.length; else sentReasoning += frame.data.text.length;
            }
          }
          if (terminal.has(run.status) && !notified) {
            notified = true;
            try { await abortable(hooks.notify("afterRun", { runId, agentId: run.agentId, status: run.status }), AbortSignal.timeout(5000)); }
            catch { console.error("Hosted afterRun Hook 执行失败"); }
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
      try {
        authorize(principal.actorId, true);
        const agentVersion = restore?.run.agentVersion ?? hostedContextVersion;
        const directImage = trigger.data?.imageRequest;
        const roomOperation = !room.private_chat && Boolean(trigger.purpose);
        const structuredRoom = data.structuredRoom === true;
        const legacyMarker = settings.groupAi && !roomOperation && !structuredRoom;
        const roomSkillContext = settings.groupAi && agentVersion === 3 ? settings.roomSkillContext : undefined;
        const artifactRoomId = room.private_chat ? rooms.workbenchRoom(room.id, principal.actorId) : room.id;
        const kind = directImage ? "image" : roomOperation ? "creation" : !room.private_chat ? "room" : artifactRoomId ? "workspace" : "chat";
        const grants = new Set(settings.agent?.permissions ?? builtInAgent(kind).permissions);
        const context = !directImage && agentVersion >= hostedContextVersion && createHostedRunContext({
          authorize, actorId: principal.actorId, room, trigger, messages, settings, artifactRoomId, readContextWorks, readRunFile,
          readTaskMemory, readContextFacts, readWorkVersion, structuredRoom,
        });
        const finalizing = restore?.action === "finalize";
        const connectionRevision = context && !finalizing && createHmac("sha256", config.secret)
          .update(JSON.stringify([settings.baseURL, settings.apiKey, Boolean(settings.usage), Boolean(settings.groupAi)])).digest("hex");
        const frozen = context && !restore ? transaction(db, context.freeze) : null;
        const { base: frozenBase, ...references } = frozen ?? {};
        const base = frozenBase ?? (directImage && trigger.data?.workspaceBaseId
          ? readWorkVersion(artifactRoomId, principal.actorId, trigger.data.workspaceBaseId) : undefined);
        const anchor = context ? restore ? restore.run.input.contextAnchor
          : { ...references, connectionRevision, vision: Boolean(settings.vision) } : undefined;
        const { request, works = [] } = directImage ? { request: { system: "按用户明确参数生成图片，不调用文本模型规划。" } } : finalizing ? { request: { system: restore.run.definition.systemPrompt } }
          : context ? { request: { system: context.instructions(restore?.run.definition.systemPrompt) }, works: anchor?.works ?? [] }
          : await prompt(authorize(principal.actorId, true), trigger, { ...settings, options: {},
            ...(settings.groupAi && agentVersion >= 3 && { instructions: settings.roomInstructions }),
          }, false, job.controller.signal, true);
        const assembledRoom = authorize(principal.actorId, true);
        const disabled = settings.groupAi ? models.roomAgent.get().disabledSkills : JSON.parse(readUser.get(principal.actorId).disabled_skills);
        const hasSkills = restore?.run.agentVersion >= 5 ? restore.run.definition.tools.includes(LOAD_SKILL_ID)
          : grants.has("skills") && settings.profile?.capabilities.includes("tools") !== false;
        const skillSelection = !hasSkills ? "none" : settings.groupAi ? agentVersion >= 4 ? "auto" : "none" : settings.skill;
        const selectedSkills = new Map(settings.groupAi && agentVersion < 4 || !hasSkills ? [] : [...(settings.skillCatalog ?? skills)]
          .filter(([slug]) => !disabled.includes(slug) && (agentVersion < 4 || skillSelection === "auto" || skillSelection === slug))
          .map(([slug, skill]) => [slug, agentVersion >= 4 ? skill : {
            slug, name: skill.name, description: skill.description, body: skill.body,
          }]));
        const hasSkillReferences = skillSelection !== "none" && [...selectedSkills.values()].some(skill => Object.keys(skill.references ?? {}).length);
        const modelCalls = roomOperation ? 1 : hasSkillReferences && skillSelection === "auto" ? 3 : 2;
        const attachmentIds = room.private_chat && (anchor?.vision ?? settings.vision) ? trigger.attachments.map(file => file.id) : [];
        const grantScope = toolScope(room, principal.actorId);
        const referenceId = restore?.run.input.baseVersionId ?? base?.versionId;
        if (artifactRoomId) grantScope.suggestionVersions = [...works.map(work => work.id), ...(referenceId ? [referenceId] : [])];
        const candidates = finalizing || !grants.has("integrations") ? [] : await scopedTools(grantScope);
        const scopedApprovalTools = restore ? candidates.filter(tool => restore.run.definition.tools.includes(tool.definition.id)) : candidates;
        const model = (context && restore?.run.definition.model) || { connectionId: settings.groupAi ? "hosted-room" : "hosted-personal", modelId: settings.chatModel,
          ...(settings.temperature !== undefined && { temperature: settings.temperature }),
          ...(settings.maxOutputTokens && { maxOutputTokens: settings.maxOutputTokens }),
          ...(settings.reasoningEffort && { reasoningEffort: settings.reasoningEffort }),
          ...(context && settings.profile && { profile: settings.profile }) };
        if (!restore && agentHooks) {
          model.maxOutputTokens = await abortable(hooks.outputLimit("beforeRun", { actorId: principal.actorId, kind,
            modelId: model.modelId }, model.maxOutputTokens ?? 4096), AbortSignal.any([job.controller.signal, AbortSignal.timeout(5000)]));
        }
        const definition = restore?.run.definition ?? (directImage ? defineAgent("image", { instructions: request.system,
          model: { connectionId: "hosted-image", modelId: config.image.modelId, profile: settings.profile }, tools: [directImage.referenceIds.length ? "cocraft.edit_image" : "cocraft.generate_image"], skills: [] }) : defineAgent(kind, { instructions: request.system, model,
          tools: model.profile?.capabilities.includes("tools") === false ? [] : [...(hasSkills ? [LOAD_SKILL_ID] : []),
            ...(room.private_chat && grants.has("input") ? [inputToolId] : []),
            ...(hasSkillReferences ? [READ_SKILL_REFERENCE_ID] : []),
            ...(attachmentIds.length && grants.has("resources") ? [attachmentTool.id] : []),
            ...(artifactRoomId && (grants.has("resources") || kind === "creation") && (room.private_chat || works.length) ? [artifactTool.id] : []),
            ...scopedApprovalTools.map(tool => tool.definition.id),
          ], skills: [...selectedSkills.keys()], ...(settings.skillCatalog && {
            skillRevisions: Object.fromEntries([...selectedSkills].map(([slug, skill]) => [slug, skill.revision])),
          }), configRevision: settings.agent?.revision ?? settings.roomRevision }));
        const manager = createRunManager({ runs: repo.runs, authorize: permit, readDefinition: async () => definition });
        const scope = room.private_chat ? { sessionId: room.id, visibility: "private" }
          : { sessionId: room.id, roomId: room.id, visibility: "room", roomContextRevision: anchor?.roomRevision ?? assembledRoom.seq };
        const run = restore?.run ?? await manager.submit({ definition, ...(retryOfRunId && { retryOfRunId }),
          trigger: { kind: roomOperation ? "room-operation" : settings.groupAi ? "room-mention" : "chat", messageId: trigger.id },
          input: { clientRequestId: assistant.id, scope, ...(anchor && { contextAnchor: anchor }),
            ...(base && { artifactId: base.artifactId, baseVersionId: base.versionId }), message: { text: trigger.text,
            parts: [...(trigger.text ? [{ type: "text", text: trigger.text }] : []),
              ...trigger.attachments.map(file => ({ type: "image", fileId: file.id, mediaType: file.mediaType }))] } } }, principal);
        runId = run.id;
        data.runId = runId;
        const queue = createSQLiteQueue(db, { authorize: access => {
          if (access.actorId !== principal.actorId || access.scope.sessionId !== room.id) return false;
          try { authorize(principal.actorId, true); return true; } catch { return false; }
        } });
        const reader = createCommittedReader({ ...repo, authorize: async identity => { authorize(identity.actorId); } });
        adapter = createHostedRunAdapter({ reader, runId, messageId: assistant.id, projectMessage });
        const runs = { ...repo.runs, commit: async (run, version, events, checkpoint, entities) => {
          if (run.status === "COMPLETED" && assistant.data?.artifactOutput === true) {
            try {
              assertLease();
              await stageRunArtifact(assistant, runId, checkpoint.messages[0].text);
              assertLease();
            } catch (error) {
              if (error.code === "artifact_unavailable") throw new HarnessError("storage_busy");
              if (error.code === "artifact_invalid") throw new HarnessError("model_error");
              if ([403, 404].includes(error.status)) throw new HarnessError("forbidden");
              throw error;
            }
          }
          const saved = await repo.runs.commit(run, version, events, checkpoint, entities);
          await publish();
          return saved;
        } };
        execution = createRunExecution({ runs, checkpoints: repo.checkpoints, toolCalls: repo.toolCalls,
          readCompletion: () => ({ loop: completedLoop, metadata: {
            ...(proposal && { proposal }), ...(data.guardrail === "refused" && { refused: true }),
          } }),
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
            return { modelCalls, outputTokens: 200_000 };
          },
          limits: { maxSteps: modelCalls, maxOutputChars: settings.groupAi || roomOperation ? 30_000 : 100_000,
            maxOutputTokens: (context ? model.maxOutputTokens : settings.maxOutputTokens) ?? 4096 },
          execute: async function* (current, controls) {
            if (directImage) {
              yield* executeDirectImage({ run: current, controls, service: imageCreation, args: directImage,
                scope: grantScope, restore: restore?.checkpoint, complete: loop => { completedLoop = loop; },
                authorize: async () => { authorize(principal.actorId, true); } });
              models.markOutput(assistant.id);
              return;
            }
            let outputMarked = false;
            const markOutput = () => {
              job.metrics.token();
              authorize(principal.actorId, true);
              if (current.input.baseVersionId) artifactAccess();
              if (outputMarked) return;
              transaction(db, () => {
                assertLease();
                if (!['RUNNING', 'CANCELLING'].includes(runStatus.get(runId)?.status)) throw new HarnessError("conflict");
                models.markOutput(assistant.id);
              });
              outputMarked = true;
            };
            const connection = { ...settings, api: model.profile?.protocol ?? (settings.groupAi ? "openai-compatible" : "openai-chat") };
            if (room.private_chat) connection.fetch = observePersonalResponse(settings.fetch, observation, () => {
              if (controls.signal.aborted) return;
              markOutput();
              if (!data.reasoningStarted) {
                data.reasoningStarted = true;
                events.message(transaction(db, () => { assertLease(); return messages.updateData(room.id, assistant.id, data); }));
              }
            });
            let modelMessages, proposedWorks = works, readImage, assemble, sourceFingerprint;
            if (context) {
              if (!anchor || anchor.connectionRevision !== connectionRevision || current.input.message.text !== trigger.text || (!room.private_chat
                && anchor.roomRevision !== current.input.scope.roomContextRevision)) throw new HarnessError("resume_not_ready");
              const fixedBase = current.input.baseVersionId && { artifactId: current.input.artifactId, versionId: current.input.baseVersionId };
              ({ modelMessages, works: proposedWorks, readImage, assemble, fingerprint: sourceFingerprint } =
                transaction(db, () => context.build(anchor, request.system, fixedBase)));
            } else {
              const currentRequest = room.private_chat ? (await prompt(authorize(principal.actorId, true), trigger,
                { ...settings, options: {} }, false, controls.signal, true)).request : request;
              const rawMessages = currentRequest.messages ?? [{ role: "user", content: currentRequest.prompt }];
              modelMessages = [{ role: "system", parts: [{ type: "text", text: request.system }] },
                ...rawMessages.map(message => ({ role: message.role, parts: typeof message.content === "string"
                  ? [{ type: "text", text: message.content }]
                  : message.content.map(part => part.type === "image" ? { type: "image", fileId: part.image } : part) }))];
              readImage = async (fileId, { signal }) => {
                authorize(principal.actorId, true);
                const file = fileById.get(fileId, room.id);
                if (!file) throw new HarnessError("forbidden");
                const part = await imagePart(storage, file, signal);
                authorize(principal.actorId, true);
                return { bytes: part.image, mediaType: part.mediaType };
              };
            }
            const hasAttachmentScope = current.definition.tools.includes(attachmentTool.id) && attachmentIds.length;
            const hasArtifactScope = current.definition.tools.includes(artifactTool.id) && artifactRoomId;
            function artifactAccess(work) {
              try {
                authorize(principal.actorId, true);
                rooms.requireMember(artifactRoomId, principal.actorId);
                return work?.();
              } catch (error) {
                if ([403, 404].includes(error.status)) throw new HarnessError("forbidden");
                throw error;
              }
            }
            const resources = {
              ...(hasAttachmentScope && { files: { ids: attachmentIds, read: (fileId, signal) =>
                readRunFile({ fileId, sessionId: room.id, messageId: trigger.id, actorId: principal.actorId }, signal) } }),
              ...(hasArtifactScope && { artifact: { authorize: versionId => artifactAccess(versionId
                ? () => readWorkVersion(artifactRoomId, principal.actorId, versionId) : undefined), read: versionId =>
                artifactAccess(() => readWorkVersion(artifactRoomId, principal.actorId, versionId)) } }),
            };
            const contextVersion = createHmac("sha256", config.secret).update(JSON.stringify({ model, modelMessages,
              settings: [settings.baseURL, settings.apiKey, settings.skill, Boolean(settings.usage), Boolean(settings.groupAi)],
              ...(anchor && { anchor: canonicalJson(anchor), sourceFingerprint }),
              skills: [...selectedSkills.values()].sort((a, b) => a.slug.localeCompare(b.slug))
                .map(({ slug, name, description, body, references }) => [slug, { slug, name, description, body,
                  ...(references && { references }), ...((agentVersion >= 4 && selectedSkills.get(slug).version) && {
                    version: selectedSkills.get(slug).version,
                  }) }]),
              ...(roomSkillContext && { roomSkillContext }),
              ...(agentVersion >= 4 && scopedApprovalTools.length && { scopedTools: scopedApprovalTools.map(({ definition }) =>
                [definition.id, definition.version]).sort(([a], [b]) => String(a).localeCompare(String(b))) }),
              ...(hasAttachmentScope && { attachmentIds }), ...(hasArtifactScope && { artifactRoomId }),
            })).digest("hex");
            if (restore && restore.checkpoint.execution.contextVersion !== contextVersion) throw new HarnessError("resume_not_ready");
            let tail = "", marked = false;
            for await (const chunk of executeSkillLoop({ runId, stepId: controls.stepId, model, messages: modelMessages }, {
              connection, signal: AbortSignal.any([controls.signal, job.controller.signal]),
              beforeModel: async index => {
                const ceiling = model.maxOutputTokens ?? 4096;
                const maxOutputTokens = await hooks.outputLimit("beforeModelCall", { runId, index, modelId: model.modelId }, ceiling);
                const allowed = await controls.beforeModel(index);
                authorize(principal.actorId, true);
                if (current.input.baseVersionId) artifactAccess();
                if (anchor?.memoryRevision) {
                  const note = readTaskMemory(room.id, principal.actorId);
                  if (!note.enabled || note.revision !== anchor.memoryRevision) throw new HarnessError("resume_not_ready");
                }
                return { maxOutputTokens: Math.min(allowed.maxOutputTokens, maxOutputTokens) };
              },
              ...controls.limits, onOutput: markOutput,
              readImage,
            }, { skills: selectedSkills, skill: skillSelection, roomSkillContext, assemble, hooks,
              ...(context && {
                retainResult(id, content) {
                  const payload = JSON.stringify({ runId, id, content });
                  if (Buffer.byteLength(payload) > 128_000) throw new HarnessError("tool_output_limit");
                  return toolPayloads.encrypt(payload);
                },
                retainedResult(id) {
                  authorize(principal.actorId, true);
                  const row = retained.get(runId, id);
                  if (!row) return undefined;
                  const saved = JSON.parse(toolPayloads.decrypt(row.ciphertext));
                  if (saved.id !== id || saved.runId !== runId) throw new HarnessError("resume_not_ready");
                  return saved.content;
                },
              }),
              resources,
              ...(room.private_chat && { pauseForInput: controls.pauseForInput }),
              ...(scopedApprovalTools.length && { approvals: { tools: scopedApprovalTools, scope: grantScope,
                get: toolCallId => repo.approvals.forCall({ runId, toolCallId }), pause: controls.pauseForApproval, ttlMs: approvalTtlMs } }),
              beforeTool: controls.beforeTool,
              // Hosted personal v1 checkpoints already granted the built-in skill read implicitly.
              agentToolIds: new Set(current.agentId === "hosted-personal" && current.agentVersion === 1
                ? [LOAD_SKILL_ID] : current.definition.tools),
              toolPermissions: new Set([...(selectedSkills.size ? [LOAD_SKILL_PERMISSION] : []),
                ...(room.private_chat ? [inputToolPermission] : []),
                ...(hasAttachmentScope ? [attachmentTool.permission] : []), ...(hasArtifactScope ? [artifactTool.permission] : []),
                ...scopedApprovalTools.flatMap(tool => tool.definition.permissions),
              ]),
              restore: restore?.checkpoint, boundary: (phase, loop, update) => controls.boundary(phase, contextVersion, loop, update),
              onComplete: loop => {
                completedLoop = loop;
                if (!structuredRoom) return;
                const suggestions = loop.tools.filter(tool => "name" in tool && tool.name === roomSuggestionName
                  && tool.status === "completed" && !tool.errorCode);
                if (suggestions.length > 1) throw new HarnessError("model_error");
                if (suggestions.length) {
                  const action = roomSuggestionInput.parse(suggestions[0].args);
                  const baseTitle = action.baseId && (proposedWorks.find(work => work.id === action.baseId)?.title
                    ?? readWorkVersion(artifactRoomId, principal.actorId, action.baseId).title);
                  proposal = { ...action, ...(baseTitle && { baseTitle }) };
                  inspect(proposal);
                }
              },
              authorize: async (action, { slug }) => {
                authorize(principal.actorId, true);
                const disabledNow = settings.groupAi ? models.roomAgent.get().disabledSkills : JSON.parse(readUser.get(principal.actorId).disabled_skills);
                if ((action === "skill" && disabledNow.includes(slug))
                  || (action === "model" && disabledNow.some(id => selectedSkills.has(id)))) throw new HarnessError("forbidden");
                if (settings.canUseSkill && (action === "skill"
                  ? !settings.canUseSkill(slug, selectedSkills.get(slug)?.revision)
                  : action === "model" && [...selectedSkills].some(([id, skill]) => !settings.canUseSkill(id, skill.revision)))) {
                  throw new HarnessError("forbidden");
                }
              } })) {
              if (chunk.type === "text-delta") { markOutput(); job.metrics.text(); }
              if (chunk.type === "usage") job.metrics.usage(chunk.usage);
              if (chunk.type === "usage" && chunk.usage.reasoningTokens !== undefined) data.reasoningTokens = chunk.usage.reasoningTokens;
              if (!legacyMarker || chunk.type !== "text-delta") {
                if (chunk.type === "finish") {
                  if (legacyMarker && !marked && tail) yield { type: "text-delta", text: tail };
                  if (marked) {
                    try {
                      const parsed = proposalSchema.safeParse(JSON.parse(tail));
                      if (parsed.success) {
                        const base = parsed.data.kind === "revise" && proposedWorks.find(work => work.id === parsed.data.baseId);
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
        job.wake = () => { execution.wake(runId); worker.wake(); };
        job.cancel = async () => {
          cancelling ??= cancel();
          try { return await cancelling; }
          finally { cancelling = undefined; job.wake(); }
        };
        await publish();
        job.admission?.resolve(runId);
        const owner = `hosted:${process.pid}:${globalThis.crypto.randomUUID()}`;
        const recoveringLease = restore && !restore.resumedPause;
        const expectedStatus = recoveringLease ? "RUNNING" : "QUEUED";
        heldLease = await worker.wait({ runId, actorId: principal.actorId, roomId: room.id, order: job.order,
          isPending: () => {
            const current = runStatus.get(runId);
            return current?.status === expectedStatus && (!restore || current.last_event_seq === restore.checkpoint.lastEventSeq);
          },
          authorize: () => authorize(principal.actorId, true),
          claim: limits => queue.claim({ owner, runId, ...(recoveringLease && { checkpointVersion: restore.checkpoint.version }) }, limits) });
        if (heldLease) {
          const leaseIdentity = { runId, owner, fencingToken: heldLease.fencingToken };
          heartbeat = setInterval(() => {
            try { heldLease = queue.renew(leaseIdentity); }
            catch { job.interrupted = true; job.controller.abort(new HarnessError("interrupted")); }
          }, 5000);
          heartbeat.unref();
          if ((await repo.runs.get({ runId })).status === expectedStatus) {
            if (recoveringLease) {
              const current = await repo.runs.get({ runId });
              restore = { ...restore, checkpoint: await recordRecoveredAttempt(runs, current, restore.checkpoint, heldLease.attempt - 1) };
            }
            await execution.executeRun({ runId }, principal, restore);
          }
        }
        await publish();
      } catch (cause) {
        // Security/storage cleanup publishes only already committed text, never late model memory.
        job.admission?.reject(cause);
        const error = job.interrupted ? new HarnessError("interrupted") : cause instanceof HarnessError ? cause : new HarnessError("internal_error");
        if ((restore && !heldLease) || (heldLease && !ownsLease(db, runId, heldLease))) return;
        const current = messages.get(room.id, assistant.id);
        if (current?.status === "streaming") {
          if (heldLease) await settleBoundRun(current, runId, error.code, heldLease);
          else await failUnclaimed(persistedOutput(db, current)?.run, error.code);
          if (heldLease && !ownsLease(db, runId, heldLease)) return;
          data.executionMetrics = job.metrics.finish();
          const saved = persistedOutput(db, current);
          let artifactEvent;
          const final = transaction(db, () => {
            if (heldLease) assertLease();
            const status = saved?.run?.status;
            if (status === "SUSPENDED") return messages.updateData(room.id, assistant.id, { ...data, runStatus: status });
            const cancelledBy = status === "CANCELLED" && db.prepare(`SELECT json_extract(data,'$.payload.cancelledBy') AS actor
              FROM agent_events WHERE run_id=? AND type IN ('run.cancelling','run.cancelled')
              AND json_extract(data,'$.payload.cancelledBy') IS NOT NULL ORDER BY seq DESC LIMIT 1`).get(saved.run.id)?.actor;
            const record = messages.get(room.id, assistant.id);
            if (record.status !== "streaming") return record;
            if (status === "COMPLETED") artifactEvent = linkRunArtifact(record, saved.run.id, saved.text);
            const result = messages.finish(room.id, assistant.id, { text: saved?.text ?? "", reasoning: saved?.reasoning ?? "",
              status: status === "COMPLETED" ? "done" : status === "CANCELLED" ? "stopped" : "failed",
              stoppedBy: cancelledBy || null,
              error: ["COMPLETED", "CANCELLED"].includes(status) ? null : saved?.run?.error
                ? { code: saved.run.error.code, message: saved.run.error.userMessage } : { code: error.code, message: error.userMessage }, data });
            models.settle(assistant.id, !["COMPLETED", "CANCELLED"].includes(status));
            return result;
          });
          if (artifactEvent) events.message(artifactEvent);
          events.message(final);
        }
        console.error(`Hosted Runtime 未完成：${error.code}`);
      } finally {
        clearInterval(heartbeat);
        if (heldLease) worker.release(runId);
        await Promise.all(observation.pending);
        await publishing;
      }
    },
  };
}
