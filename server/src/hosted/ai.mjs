import { skillInstructions } from "../harness/skills/options.mjs";
import { executionMetrics } from "./execution-metrics.mjs";
import { reportedUsage } from "../harness/models/ai-sdk-adapter.mjs";
import { createHostedContextBuilder, actionMarker } from "../harness/context/hosted-context.mjs";
import { observePersonalResponse } from "./model-observation.mjs";
import { createHostedRuntime, persistedOutput } from "./harness-runtime.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { APICallError, streamText } from "ai";
import { z } from "zod";
import { connectLiteLLM, reasoningEffort } from "../shared/litellm.mjs";
import { transaction } from "./db.mjs";
import { createChatModel } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { rateLimit } from "./limits.mjs";
import { readSkillPreferences } from "./models.mjs";
import { requireWriter, roleName, roomAiSettings } from "./rooms.mjs";

const deltaInterval = 80;
const replyTimeout = 180_000;
const autoDelay = 2500;
const reasoningLimit = 32_000;
const interrupted = { code: "interrupted", message: "服务重启，回复中断" };
const emptyReply = { code: "empty_reply", message: "CoCraft AI 没有返回文字，请重试" };
const timedOut = { code: "timeout", message: "模型回复超时，请稍后重试" };
const tooLong = { code: "output_too_long", message: "内容超出长度限制，请缩小操作范围后重试" };
const mention = /(^|[\s\p{P}\p{Script=Han}])@CoCraft[ \t]+AI(?=[\s\p{P}\p{Script=Han}]|$)[ \t，,：:]*/iu;
const discussionQuestion = /[？?]\s*$|(?:大家觉得|有什么建议|怎么看|怎么做|有谁知道|有人知道)/u;
const actionText = z.string().trim().min(1).max(1500);
const actionProposal = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("notes"), text: actionText }),
  z.strictObject({ kind: z.literal("generate"), text: actionText }),
  z.strictObject({ kind: z.literal("revise"), text: actionText, baseId: z.uuid() }),
]);

function failRoomBusy(count) {
  fail("ai_busy", `房间里已有 ${count} 个 AI 回答在进行，请稍后再试`);
}

const modelError = { code: "model_error", message: "模型未能完成回复，请重试或检查模型设置" };

function generationError(error) {
  if (!APICallError.isInstance(error)) return modelError;
  const status = error.statusCode;
  return {
    code: "gateway_error",
    message: Number.isInteger(status) && status >= 100 && status <= 599
      ? `模型网关返回 HTTP ${status}，请检查密钥、模型设置或联系管理员。`
      : "模型网关请求失败，请检查网关地址、网络和模型设置。",
  };
}

function outputOf({ text, reasoning, reasoningMs }) {
  return { text, reasoning, reasoningMs };
}

export const postInput = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  text: z.string().default(""),
  attachments: z.array(z.uuid()).max(9).default([]),
  askAi: z.boolean().default(false),
  skill: z.string().optional(),
  reasoningEffort: reasoningEffort.optional(),
  parentId: z.uuid().nullable().optional(),
});

export function createAi({ db, config, rooms, messages, models, events, skills, storage, notifyAuto }) {
  const active = new Map();
  const activeByRoom = new Map();
  const localSkillOptions = skillInstructions(skills);
  const automatic = new Map();
  const takePost = rateLimit(20, 60_000);
  const lastPublicReply = db.prepare(`SELECT created_at FROM messages
    WHERE room_id=? AND kind='ai' AND purpose IS NULL ORDER BY seq DESC LIMIT 1`);
  const recentWorks = db.prepare(`SELECT work.id, substr(request.text, 1, 100) AS title
    FROM messages work JOIN messages request ON request.id=work.reply_to
    WHERE work.room_id=? AND work.kind='ai' AND work.purpose='operation' AND work.status='done'
    ORDER BY work.seq DESC LIMIT 12`);
  const readUser = db.prepare("SELECT * FROM users WHERE id=?");
  const harnessReply = db.prepare("SELECT 1 FROM messages WHERE reply_to=? AND kind='ai' AND json_extract(data,'$.execution')='harness' LIMIT 1");
  const roomReplyCount = roomId => activeByRoom.get(roomId)?.size ?? 0;

  function preferredSkill(user, fallback = "auto") {
    const { defaultSkill, disabled } = readSkillPreferences(user);
    return defaultSkill && (["auto", "none"].includes(defaultSkill) ||
      (skills.has(defaultSkill) && !disabled.includes(defaultSkill))) ? defaultSkill : fallback;
  }

  function verifyReply(room, user, skill, groupAi, effort) {
    const count = roomReplyCount(room.id);
    if (count >= roomAiSettings(room, config.roomAiConcurrencyMax).aiConcurrency) failRoomBusy(count);
    if (active.size >= config.aiConcurrency) fail("ai_capacity");
    if (groupAi) {
      const { instructions, disabledSkills, ...serverModel } = models.roomAgent.select();
      const enabled = [...skills.values()].filter(item => !disabledSkills.includes(item.slug));
      const skillGuidance = enabled.length ? [
        "需要时自动选用以下合适的 CoCraft 技能，直接给结果。",
        ...enabled.map(({ name, description, body }) => `「${name}」${description}\n${body}`),
      ].join("\n\n") : "";
      return {
        ...serverModel, groupAi: true, usage: models.sharedUsage(user), skill: "auto",
        instructions: [instructions, skillGuidance].filter(Boolean).join("\n\n"),
      };
    }
    const local = models.selectForReply(user);
    if (effort && !local.reasoningEfforts?.includes(effort)) {
      fail("invalid_input", "当前模型不支持这档思考强度，请重新选择后发送。");
    }
    const disabled = new Set(readSkillPreferences(user).disabled);
    if (skill !== "auto" && skill !== "none" && !skills.has(skill)) fail("invalid_input", "没有找到这个技能");
    if (disabled.has(skill)) fail("invalid_input", "该技能已停用，请在设置中启用");
    const options = skill === "auto" && disabled.size
      ? skillInstructions(new Map([...skills].filter(([slug]) => !disabled.has(slug))))(skill)
      : localSkillOptions(skill);
    return { ...local, options, skill, reasoningEffort: effort };
  }

  function reserveReply(trigger, settings, isAutomatic = false, useHarness = false, actorId = trigger.author.id) {
    const data = {
      ...(settings.groupAi && { groupAi: true, ...(isAutomatic && { automatic: true }) }),
      ...(settings.reasoningEffort && { reasoningEffort: settings.reasoningEffort }),
      ...(useHarness && { execution: "harness" }),
    };
    const assistant = messages.add(trigger.roomId, {
      kind: "ai", authorId: useHarness ? actorId : trigger.author.id, skill: settings.skill, replyTo: trigger.id, status: "streaming",
      purpose: trigger.purpose, data: Object.keys(data).length ? data : null,
    });
    models.reserve(assistant.id, settings);
    return assistant;
  }

  function flush(job) {
    clearTimeout(job.timer);
    job.timer = null;
    if (job.purpose) return;
    for (const field of ["reasoning", "text"]) {
      const sent = job.sent[field];
      if (sent === job[field].length) continue;
      events.delta(job.roomId, job.id, field, job[field].slice(sent), sent);
      job.sent[field] = job[field].length;
    }
  }

  function finish(job, result) {
    result.data = { ...result.data, executionMetrics: job.metrics.finish(result.status === "done") };
    const final = transaction(db, () => {
      const message = messages.finish(job.roomId, job.id, { ...result, ...outputOf(job) });
      models.settle(job.id, result.status === "failed");
      return message;
    });
    flush(job);
    events.message(final);
  }

  const prompt = createHostedContextBuilder({
    messages, storage, roleName,
    readMembers: roomId => rooms.members(roomId),
    readRecentWorks: roomId => recentWorks.all(roomId),
  });
  const runtime = config.harnessEnabled
    ? createHostedRuntime({ db, config, rooms, messages, models, events, skills, storage, prompt }) : null;
  const useRuntime = (room, trigger) => Boolean(runtime && !trigger.purpose
    && (room.private_chat || mention.test(trigger.text)));

  async function generate(job, room, trigger, settings, isAutomatic) {
    const timeout = AbortSignal.timeout(replyTimeout);
    const signal = AbortSignal.any([job.controller.signal, timeout]);
    const publicReply = Boolean(settings.groupAi && !job.purpose);
    const personalReply = Boolean(room.private_chat && !job.purpose);
    const data = settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {};
    const observation = { pending: [], refusal: "", filtered: false };
    let error = null;
    let tail = "";
    let marked = false;
    let outputLength = 0;
    let proposal;
    let pendingUsage = Boolean(settings.usage);
    let reasoningStartedAt = null;
    let reasoningRemaining = reasoningLimit;
    // 正文或思考任一先出现就算模型有产出，失败时不再退额度。
    const markOutput = () => {
      if (!pendingUsage) return true;
      try {
        models.markOutput(job.id);
        pendingUsage = false;
        return true;
      } catch {
        error = modelError;
        job.controller.abort();
        return false;
      }
    };
    const append = text => {
      if (!text || !markOutput()) return;
      job.metrics.text();
      if (!job.text && reasoningStartedAt !== null) job.reasoningMs = Math.round(performance.now() - reasoningStartedAt);
      job.text += text;
      job.timer ??= setTimeout(() => flush(job), deltaInterval);
    };
    const appendReasoning = text => {
      if (job.purpose || reasoningRemaining <= 0 || !markOutput()) return;
      reasoningStartedAt ??= performance.now();
      const characters = Array.from(text).slice(0, reasoningRemaining);
      reasoningRemaining -= characters.length;
      job.reasoning += characters.join("");
      job.timer ??= setTimeout(() => flush(job), deltaInterval);
    };
    const receive = text => {
      outputLength += text.length;
      if ((job.purpose || publicReply) && outputLength > 30_000) {
        error = tooLong;
        if (job.purpose) job.text = "";
        job.controller.abort();
        return;
      }
      if (!publicReply) return append(text);
      tail += text;
      if (marked) return;
      const markerAt = tail.indexOf(actionMarker);
      if (markerAt !== -1) {
        append(tail.slice(0, markerAt));
        tail = tail.slice(markerAt + actionMarker.length);
        marked = true;
        return;
      }
      // Hold only a possible partial operation marker between stream events.
      const lastNewline = tail.lastIndexOf("\n");
      const keepFrom = lastNewline !== -1 && actionMarker.startsWith(tail.slice(lastNewline))
        ? lastNewline : tail.length;
      append(tail.slice(0, keepFrom));
      tail = tail.slice(keepFrom);
    };
    try {
      const { request, works } = await prompt(room, trigger, settings, isAutomatic, signal);
      // In private chats with automatic skills, hide narration preceding a tool call.
      const guardFirstStep = Boolean(request.tools);
      let step = -1, held = "", holding = false, dropping = false;
      const release = () => {
        holding = false;
        if (held) receive(held);
        held = "";
      };
      const connection = personalReply ? {
        ...settings,
        fetch: observePersonalResponse(settings.fetch, observation, () => {
          job.metrics.token();
          if (data.reasoningStarted || job.text || signal.aborted || active.get(job.id) !== job) return;
          data.reasoningStarted = true;
          // Persist only the state change so reconnecting clients can restore it.
          const message = transaction(db, () => messages.updateData(job.roomId, job.id, data));
          events.message(message);
        }),
      } : settings;
      const result = streamText({
        // 房间公开回复走兼容接口，才能拿到思考过程；个人对话和作品操作沿用原连接。
        model: publicReply ? createChatModel(connection) : connectLiteLLM(connection).chat(settings.chatModel),
        temperature: settings.temperature, maxOutputTokens: settings.maxOutputTokens,
        ...(settings.reasoningEffort && { providerOptions: { openai: { reasoningEffort: settings.reasoningEffort } } }),
        ...request, abortSignal: signal, maxRetries: 0,
        onError: () => {}, telemetry: { isEnabled: false },
      });
      for await (const part of result.fullStream) {
        // Drain the SDK stream after abort so its internal tee can finish.
        if (signal.aborted) continue;
        if (((part.type === "reasoning-delta" || part.type === "text-delta") && part.text)
          || (part.type === "tool-input-delta" && part.delta)) job.metrics.token();
        if (part.type === "error" || part.type === "tool-error") {
          error = generationError(part.error);
          job.controller.abort();
          continue;
        }
        if (part.type === "finish" && part.finishReason === "error") error = modelError;
        if (personalReply && part.type === "finish-step" && part.finishReason === "content-filter") observation.filtered = true;
        if (part.type === "start-step") {
          step++;
          holding = guardFirstStep && step === 0;
          dropping = false;
          held = "";
          continue;
        }
        if (part.type === "tool-input-start" || part.type === "tool-call") {
          if (holding) { held = ""; holding = false; dropping = true; }
          continue;
        }
        if (part.type === "finish-step") {
          job.metrics.usage(reportedUsage(part.usage));
          if (holding) release();
          continue;
        }
        if (part.type === "reasoning-delta") {
          // 个人对话只显示「思考中」状态，思考文本仅在房间公开回复里保存和推送。
          if (part.text && publicReply) appendReasoning(part.text);
          continue;
        }
        if (part.type !== "text-delta" || !part.text || dropping) continue;
        if (holding) {
          held += part.text;
          if (Array.from(held).length >= 80 || held.includes("\n")) release();
          continue;
        }
        receive(part.text);
      }
      if (holding && !error && !signal.aborted) release();

      if (!marked && !signal.aborted) append(tail);
      else if (marked && !signal.aborted && !error) {
        try {
          const parsed = actionProposal.safeParse(JSON.parse(tail));
          if (parsed.success) {
            const action = parsed.data;
            const base = action.kind === "revise" && works.find(work => work.id === action.baseId);
            if (action.kind !== "revise" || base) proposal = { ...action, ...(base && { baseTitle: base.title }) };
          }
        } catch (cause) {
          if (!(cause instanceof SyntaxError)) throw cause;
        }
      }
    } catch (cause) {
      error ??= generationError(cause);
    }

    await Promise.all(observation.pending);
    if (observation.reasoningTokens !== undefined) data.reasoningTokens = observation.reasoningTokens;
    const refusal = observation.refusal.trim();
    if (!error && !signal.aborted) {
      if (observation.filtered) {
        job.text = "";
        data.guardrail = "filtered";
      } else if (refusal) {
        job.text = refusal;
        data.guardrail = "refused";
      }
    }
    const personalData = personalReply && Object.keys(data).length ? data : null;
    try {
      if (job.stoppedBy) finish(job, { status: "stopped", stoppedBy: job.stoppedBy, data: personalData });
      else {
        if (job.interrupted) error = interrupted;
        else if (timeout.aborted) error = timedOut;
        else if (!error && !job.text.trim() && !proposal && !data.guardrail) error = settings.groupAi
          ? emptyReply : { ...emptyReply, message: "模型没有返回文字，请重试或检查模型设置" };
        if (error) finish(job, { status: "failed", error, data: personalData });
        else finish(job, { status: "done", data: proposal
          ? { groupAi: true, ...(isAutomatic && { automatic: true }), proposal } : personalData });
      }
    } catch {
      console.error("Hosted 无法保存 CoCraft AI 回复状态");
    } finally {
      clearTimeout(job.timer);
      active.delete(job.id);
      const roomJobs = activeByRoom.get(job.roomId);
      roomJobs.delete(job.id);
      if (!roomJobs.size) activeByRoom.delete(job.roomId);
    }
  }

  function cancelAutomatic(roomId) {
    clearTimeout(automatic.get(roomId));
    automatic.delete(roomId);
  }

  function start(room, trigger, assistant, settings, isAutomatic = false) {
    cancelAutomatic(room.id);
    events.message(assistant);
    const job = {
      id: assistant.id, roomId: room.id, text: "", reasoning: "", reasoningMs: null,
      sent: { text: 0, reasoning: 0 }, timer: null,
      purpose: assistant.purpose,
      controller: new AbortController(), stoppedBy: null, interrupted: false,
      metrics: executionMetrics(assistant.data?.execution === "harness" ? "harness" : "legacy"),
    };
    active.set(job.id, job);
    let roomJobs = activeByRoom.get(room.id);
    if (!roomJobs) {
      roomJobs = new Set();
      activeByRoom.set(room.id, roomJobs);
    }
    roomJobs.add(job.id);
    if (assistant.data?.execution === "harness") {
      job.done = runtime.run(job, room, trigger, assistant, settings).finally(() => {
        active.delete(job.id);
        roomJobs.delete(job.id);
        if (!roomJobs.size) activeByRoom.delete(job.roomId);
      });
      void job.done.catch(() => console.error("Hosted 无法保存 Runtime 回复状态"));
    } else job.done = generate(job, room, trigger, settings, isAutomatic);
  }

  function queueAutomatic(room, message) {
    cancelAutomatic(room.id);
    if (!discussionQuestion.test(message.text)) return;
    const eligible = () => {
      const { available, replyMode, cooldownSeconds } = models.roomAgent.status();
      if (!available || replyMode !== "automatic") return false;
      const last = lastPublicReply.get(room.id);
      return !last || Date.now() - Date.parse(last.created_at) >= cooldownSeconds * 1000;
    };
    if (!eligible()) return;
    automatic.set(room.id, setTimeout(() => {
      automatic.delete(room.id);
      try {
        if (!eligible()) return;
        const user = readUser.get(message.author.id);
        if (!user) return;
        const currentRoom = rooms.requireMember(room.id, user.id);
        requireWriter(currentRoom);
        if (messages.history(room.id, currentRoom.seq)[0]?.id !== message.id) return;
        const settings = verifyReply(currentRoom, user, "auto", true);
        const assistant = transaction(db, () => reserveReply(message, settings, true));
        start(currentRoom, message, assistant, settings, true);
      } catch (cause) {
        if (![403, 404, 409, 429, 503].includes(cause.status)) console.error("Hosted 无法发起 CoCraft AI 主动回复");
      }
    }, autoDelay).unref());
  }

  function reply(room, id) {
    const message = messages.get(room.id, id);
    if (message?.kind !== "ai") fail("not_found", "没有找到这条 AI 回复");
    return message;
  }

  function requireReplyPermission(room, user, message) {
    requireWriter(room);
    if (room.role !== "owner" && message.author?.id !== user.id) fail("forbidden");
  }

  function withLiveText(page) {
    return {
      ...page, messages: page.messages.map(message => {
        const job = message.status === "streaming" ? active.get(message.id) : null;
        if (message.status === "streaming" && message.data?.execution === "harness") {
          const { text, reasoning, reasoningMs } = persistedOutput(db, message);
          return { ...message, text, reasoning, reasoningMs };
        }
        return job && !job.purpose ? { ...message, ...outputOf(job) } : message;
      }),
    };
  }

  function modelSnapshot(roomId, state, anchorId = null) {
    return withLiveText({ ...messages.modelPage(roomId, state.head),
      branchRevision: state.revision, rev: state.rev, anchorId });
  }

  return {
    post(room, user, input, { purpose, sourceId, baseId, proposal } = {}) {
      requireWriter(room);
      const existing = messages.existing(room.id, user.id, input.clientId);
      const text = input.text.trim();
      const attachments = input.attachments ?? [];
      const effort = input.reasoningEffort;
      if (input.parentId !== undefined && !room.model_chat) fail("invalid_input");
      if (effort && (!room.private_chat || purpose)) fail("invalid_input", "思考强度只用于模型对话。");
      const mentioned = !purpose && !room.private_chat && mention.test(text);
      if (existing) {
        if (harnessReply.get(existing.id) && (text !== existing.text
          || (room.private_chat && input.skill !== undefined && input.skill !== existing.skill))) {
          fail("invalid_input", "这次提交编号已被使用");
        }
        if (purpose !== existing.purpose || effort !== existing.data?.reasoningEffort ||
          (input.parentId !== undefined && (input.parentId !== existing.replyTo || text !== existing.text)) ||
          (mentioned && text !== existing.text) ||
          (existing.attachments.length !== attachments.length
            || existing.attachments.some((file, i) => file.id !== attachments[i])) ||
          (purpose && (text !== existing.text ||
          sourceId !== (existing.replyTo ?? undefined) || baseId !== (existing.data?.baseId ?? undefined)))) {
          fail("invalid_input", "这次提交编号已被使用");
        }
        return { duplicate: true, message: existing, aiMessage: null };
      }
      if (Array.from(text).length > 4000) fail("invalid_input", "消息正文最多 4000 个字符");
      if (!text && !attachments.length) fail("invalid_input", "请输入消息正文或添加图片");
      if (mentioned && !text.replace(mention, "$1").trim()) fail("invalid_input", "请在 @CoCraft AI 后输入问题");
      const askAi = Boolean(purpose || room.private_chat || input.askAi || mentioned);
      const groupAi = Boolean(proposal || (!room.private_chat && !purpose));
      const skill = !askAi ? null : groupAi ? "auto" : purpose ? "none"
        : input.skill ?? preferredSkill(user, "none");
      const { message, aiMessage, settings, approved } = transaction(db, () => {
        if (proposal && messages.get(room.id, proposal.id).data.approval) return {};
        const head = room.model_chat ? messages.modelState(room.id).head : null;
        if (input.parentId !== undefined && input.parentId !== head) fail("branch_changed");
        const settings = askAi ? verifyReply(room, user, skill, groupAi, effort) : null;
        if (settings && useRuntime(room, { text, purpose })) {
          try { runtime.validateInput(text, settings); }
          catch (error) {
            if (error instanceof HarnessError && error.code === "sensitive_data") fail("invalid_input", error.userMessage);
            throw error;
          }
        }
        takePost(`${user.id}:${room.id}`);
        if (room.private_chat && room.seq === 0) {
          const name = Array.from((text || "[图片]").replace(/\s+/g, " ")).slice(0, 32).join("");
          db.prepare("UPDATE rooms SET name = ? WHERE id = ?").run(name, room.id);
        }
        const message = messages.add(room.id, {
          kind: "user", authorId: user.id, clientId: input.clientId, text, askAi, skill, purpose,
          attachmentIds: attachments,
          replyTo: room.model_chat ? head : sourceId, data: effort ? { reasoningEffort: effort } : baseId || (askAi && groupAi)
            ? { ...(baseId && { baseId }), ...(askAi && groupAi && { groupAi: true }) } : null,
        });
        const aiMessage = settings ? reserveReply(message, settings, false, useRuntime(room, message)) : null;
        if (room.model_chat && aiMessage) messages.extendModel(room.id, aiMessage.id);
        const approved = proposal && messages.updateData(room.id, proposal.id, {
          ...proposal.data, approval: { by: message.author, triggerId: message.id },
        });
        return { message, aiMessage, settings, approved };
      });
      if (!message) return { duplicate: true, aiMessage: null };
      events.message(message);
      if (aiMessage) start(room, message, aiMessage, settings);
      else if (!purpose && !room.private_chat) {
        notifyAuto(room, message);
        queueAutomatic(room, message);
      }
      if (approved) events.message(approved);
      return { duplicate: false, message, aiMessage };
    },
    async stop(room, user, id) {
      const message = reply(room, id);
      if (message.status !== "streaming") fail("not_streaming");
      requireReplyPermission(room, user, message);
      const job = active.get(id);
      if (!job || job.stoppedBy) fail("not_streaming");
      job.stoppedBy = user.id;
      job.controller.abort();
      if (job.cancel) {
        try { await job.cancel(); }
        catch (error) {
          if (error instanceof HarnessError && ["forbidden", "conflict"].includes(error.code)) fail(error.code);
          throw error;
        }
      }
    },
    retry(room, user, id, regenerate = false) {
      const message = reply(room, id);
      if (regenerate && !room.model_chat) fail("not_found");
      requireReplyPermission(room, user, message);
      if (regenerate ? message.status !== "done" : message.status !== "failed" && message.status !== "stopped") fail("cannot_retry");
      const trigger = messages.get(room.id, message.replyTo);
      if (trigger?.kind !== "user") fail("cannot_retry");
      const isAutomatic = message.data?.automatic === true;
      const { assistant, settings } = transaction(db, () => {
        const settings = verifyReply(room, user, message.skill ?? "auto",
          (!room.private_chat && !trigger.purpose) || trigger.data?.groupAi === true, trigger.data?.reasoningEffort);
        if (room.model_chat) takePost(`${user.id}:${room.id}`);
        const assistant = reserveReply(trigger, settings, isAutomatic, !isAutomatic && useRuntime(room, trigger), user.id);
        if (room.model_chat) messages.selectModel(room.id, assistant.id);
        return { assistant, settings };
      });
      const branch = room.model_chat ? modelSnapshot(room.id, messages.modelState(room.id), trigger.id) : null;
      if (branch) events.branch(room.id, branch);
      start(room, trigger, assistant, settings, isAutomatic);
      return { aiMessage: assistant, ...(branch && { branch }) };
    },
    selectBranch(room, user, id) {
      if (!room.model_chat) fail("not_found");
      const message = reply(room, id);
      requireReplyPermission(room, user, message);
      const changed = transaction(db, () => {
        if (active.has(id)) failRoomBusy(roomReplyCount(room.id));
        return messages.selectModel(room.id, messages.modelTip(room.id, id));
      });
      const branch = modelSnapshot(room.id, messages.modelState(room.id), message.replyTo);
      if (changed) events.branch(room.id, branch);
      return branch;
    },
    feedback(room, user, id, vote) {
      if (!room.model_chat) fail("not_found");
      const message = reply(room, id);
      requireReplyPermission(room, user, message);
      if (message.status !== "done" || !message.text) fail("invalid_input", "这条回复暂不能评价。");
      if ((message.data?.feedback ?? null) === vote) return message;
      const data = { ...message.data };
      if (vote) data.feedback = vote;
      else delete data.feedback;
      const updated = transaction(db, () => messages.updateData(room.id, id, data));
      events.message(updated, "chat-feedback");
      return updated;
    },
    page(room, before, limit) {
      if (!room.model_chat) return withLiveText(messages.page(room.id, before, limit));
      return withLiveText({ ...messages.modelPage(room.id, room.model_head_id, before, limit),
        branchRevision: room.model_branch_rev });
    },
    branchAfter(room, after) {
      if (room.model_chat && after < room.model_branch_rev) {
        return modelSnapshot(room.id, { head: room.model_head_id, revision: room.model_branch_rev, rev: room.seq });
      }
      return null;
    },
    snapshots(roomId) {
      const snapshots = [];
      for (const id of activeByRoom.get(roomId) ?? []) {
        const job = active.get(id);
        if (!job.purpose) {
          const record = messages.get(roomId, id);
          const saved = persistedOutput(db, record);
          snapshots.push({ id, ...(saved ? { text: saved.text, reasoning: saved.reasoning, reasoningMs: saved.reasoningMs } : outputOf(job)) });
        }
      }
      return snapshots;
    },
    recover() {
      transaction(db, () => {
        for (const message of messages.streaming()) {
          const record = messages.get(message.room_id, message.id);
          const saved = persistedOutput(db, record);
          const status = saved?.run?.status;
          const cancelledBy = status === "CANCELLED" && db.prepare(`SELECT json_extract(data,'$.payload.cancelledBy') AS actor
            FROM agent_events WHERE run_id=? AND type IN ('run.cancelling','run.cancelled')
              AND json_extract(data,'$.payload.cancelledBy') IS NOT NULL ORDER BY seq DESC LIMIT 1`).get(saved.run.id)?.actor;
          messages.finish(message.room_id, message.id, {
            status: status === "COMPLETED" ? "done" : status === "CANCELLED" ? "stopped" : "failed",
            error: ["COMPLETED", "CANCELLED"].includes(status) ? null : status === "FAILED"
              ? { code: saved.run.error.code, message: saved.run.error.userMessage } : interrupted,
            stoppedBy: cancelledBy || null,
            text: saved?.text ?? message.text, reasoning: saved?.reasoning ?? message.reasoning, reasoningMs: message.reasoning_ms,
          });
          if (saved?.text || saved?.reasoning) models.markOutput(message.id);
          models.settle(message.id, !["COMPLETED", "CANCELLED"].includes(status));
        }
      });
    },
    async close() {
      for (const roomId of automatic.keys()) cancelAutomatic(roomId);
      const jobs = [...active.values()];
      for (const job of jobs) {
        job.interrupted = true;
        job.controller.abort(new HarnessError("interrupted"));
      }
      await Promise.allSettled(jobs.map(job => job.done));
    },
  };
}
