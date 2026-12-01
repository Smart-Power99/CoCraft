import { APICallError, isStepCount, streamText, tool } from "ai";
import { buffer } from "node:stream/consumers";
import { z } from "zod";
import { transaction } from "./db.mjs";
import { createChatModel } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { rateLimit } from "./limits.mjs";
import { requireWriter, roleName } from "./rooms.mjs";

const deltaInterval = 80;
const replyTimeout = 180_000;
const historyLimit = 24_000;
const imageHistoryLimit = 3;
const imageLimit = 4;
const reasoningLimit = 32_000;
const inlineSkillLimit = 6000;
const interrupted = { code: "interrupted", message: "服务重启，回复中断" };
const emptyReply = { code: "empty_reply", message: "模型没有返回文字，请重试或检查模型设置" };
const timedOut = { code: "timeout", message: "模型回复超时，请稍后重试" };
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

async function imagePart(storage, file, signal) {
  const { stream, size } = await storage.get(file.storage_key, { signal });
  try {
    if (size !== file.size) throw new Error("存储对象大小与记录不一致");
    const bytes = await buffer(stream);
    signal.throwIfAborted();
    if (bytes.length !== size) throw new Error("存储对象读取不完整");
    return { type: "image", image: bytes, mediaType: file.media_type };
  } finally {
    stream.destroy();
  }
}

async function contextHistory(messages, trigger, storage, vision, signal) {
  const newestFirst = [];
  let remaining = historyLimit;
  let imagesLeft = vision ? imageLimit : 0;
  for (const row of messages.history(trigger.roomId, trigger.seq)) {
    const actor = row.id === trigger.id ? `${row.author_name}（点名问 AI）` : row.author_name;
    const count = row.attachments.length;
    const body = count ? `[发了 ${count} 张图片]${row.text ? " " + row.text : ""}` : row.text;
    const text = row.kind === "user" ? `${actor}：${body}` : body;
    remaining -= Array.from(text).length;
    if (remaining < 0) break;
    let content = text;
    if (count && imagesLeft && newestFirst.length < imageHistoryLimit) {
      const files = row.attachments.slice(0, imagesLeft);
      content = [{ type: "text", text }];
      for (const file of files) content.push(await imagePart(storage, file, signal));
      imagesLeft -= files.length;
    }
    newestFirst.push({ role: row.kind === "ai" ? "assistant" : "user", content });
  }
  return newestFirst.reverse();
}

function outputOf({ text, reasoning, reasoningMs }) {
  return { text, reasoning, reasoningMs };
}

function automaticSkillOptions(skills) {
  if (!skills.size) return {};
  const entries = [...skills.values()];
  const bodyLength = entries.reduce((total, { body }) => total + Array.from(body).length, 0);
  if (bodyLength <= inlineSkillLimit) {
    return {
      additionalSystem: [
        "按需求选用以下最合适的一项，普通讨论直接回答。不要提到「技能」这个说法。",
        ...entries.map(({ name, description, body }) => `## ${name}\n${description}\n\n${body}`),
      ].join("\n\n"),
    };
  }

  const catalog = entries.map(({ slug, description }) => `${slug} — ${description}`);
  return {
    additionalSystem: ["有符合需求的技能时，先用 load_skill 读取对应说明。普通讨论直接回答。", ...catalog].join("\n"),
    tools: {
      load_skill: tool({
        description: "读取本轮技能目录中的一份创作指令",
        inputSchema: z.object({ slug: z.enum([...skills.keys()]) }),
        execute: ({ slug }) => {
          const { name, body } = skills.get(slug);
          return { name, instructions: body };
        },
      }),
    },
    stopWhen: isStepCount(2),
    prepareStep: ({ stepNumber, messages }) => {
      if (stepNumber === 0) return;
      return {
        activeTools: [],
        messages: messages.map(message => message.role === "assistant" && Array.isArray(message.content)
          ? { ...message, content: message.content.filter(part => part.type !== "reasoning") }
          : message),
      };
    },
  };
}

function skillInstructions(skills) {
  const automatic = automaticSkillOptions(skills);
  return slug => {
    if (slug === "auto") return automatic;
    const { name, body } = skills.get(slug);
    return { additionalSystem: `本轮选用技能「${name}」。\n${body}` };
  };
}

export const postInput = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  text: z.string().default(""),
  attachments: z.array(z.uuid()).max(9).default([]),
  askAi: z.boolean().default(false),
  skill: z.string().optional(),
});

export function createAi({ db, locks, rooms, messages, models, events, skills, storage }) {
  const active = new Map();
  const skillOptions = skillInstructions(skills);
  const takePost = rateLimit(20, 60_000);

  function verifyReply(room, user, skill) {
    if (locks.has(room.id) || messages.isStreaming(room.id)) fail("ai_busy");
    if (locks.full) fail("ai_capacity");
    const settings = models.selectForReply(user);
    if (skill !== "auto" && !skills.has(skill)) fail("invalid_input", "没有找到这个技能");
    return settings;
  }

  function reserveReply(trigger, settings) {
    const assistant = messages.add(trigger.roomId, {
      kind: "ai", authorId: trigger.author.id, skill: trigger.skill, replyTo: trigger.id, status: "streaming",
    });
    models.reserve(assistant.id, settings);
    return assistant;
  }

  function flush(job) {
    clearTimeout(job.timer);
    job.timer = null;
    for (const field of ["reasoning", "text"]) {
      const sent = job.sent[field];
      if (sent === job[field].length) continue;
      events.delta(job.roomId, job.id, field, job[field].slice(sent), sent);
      job.sent[field] = job[field].length;
    }
  }

  function finish(job, result) {
    const final = transaction(db, () => {
      const message = messages.finish(job.roomId, job.id, { ...result, ...outputOf(job) });
      models.settle(job.id, result.status === "failed");
      return message;
    });
    flush(job);
    events.message(final);
  }

  async function prompt(room, trigger, vision, signal) {
    const members = rooms.members(room.id).map(member => `${member.name}（${roleName[member.role]}）`);
    const base = [
      `你是 CoCraft 房间「${room.name}」里的 AI 成员。成员有：${members.join("、")}。`,
      "只在有人点名时回答。回答点名的那个人，把房间里的讨论当作背景。不要把一个人的意见说成大家的共识。",
      "直接给内容，不打招呼，不做自我介绍，不说「作为 AI」或「希望对你有帮助」，不用 emoji。",
      "需要结构时用 Markdown 列表或表格。简单的问题简短回答，用提问人使用的语言回复。",
      "思考过程也使用提问人使用的语言。",
    ].join("\n");
    const { additionalSystem, ...options } = skillOptions(trigger.skill ?? "auto");
    return {
      ...options, system: additionalSystem ? base + "\n\n" + additionalSystem : base,
      messages: await contextHistory(messages, trigger, storage, vision, signal),
    };
  }

  async function generate(job, room, trigger, settings) {
    const timeout = AbortSignal.timeout(replyTimeout);
    const signal = AbortSignal.any([job.controller.signal, timeout]);
    let error = null;
    let pendingUsage = Boolean(settings.usage);
    let reasoningStartedAt = null;
    let reasoningRemaining = reasoningLimit;
    const append = (field, text) => {
      job[field] += text;
      job.timer ??= setTimeout(() => flush(job), deltaInterval);
    };
    const appendText = (text, receivedAt) => {
      if (!job.text && reasoningStartedAt !== null && receivedAt >= reasoningStartedAt) {
        job.reasoningMs = Math.round(receivedAt - reasoningStartedAt);
      }
      append("text", text);
    };
    try {
      const request = await prompt(room, trigger, settings.vision, signal);
      // 自动技能的第一步里，模型常在调用 load_skill 前先说一句"我先读取技能"之类的话。
      // 这段话不该出现在房间里：第一步的文本先暂存，出现工具调用就丢弃；
      // 超过 80 个字符、遇到换行或该步结束仍无工具调用，才当作正文放行。
      const guardFirstStep = Boolean(request.tools);
      let step = -1, held = "", heldAt, holding = false, dropping = false;
      const release = () => {
        holding = false;
        if (held) appendText(held, heldAt);
        held = "";
      };
      const result = streamText({
        model: createChatModel(settings),
        ...request, abortSignal: signal, maxRetries: 0,
        // SDK errors may carry the request body and headers.
        onError: () => {}, telemetry: { isEnabled: false },
      });
      for await (const part of result.fullStream) {
        // Drain the SDK stream after abort. Cancelling one branch of its
        // internally teed stream can wait for the other branch indefinitely.
        if (signal.aborted) continue;
        if (part.type === "error" || part.type === "tool-error") {
          error = generationError(part.error);
          job.controller.abort();
          continue;
        }
        if (part.type === "finish" && part.finishReason === "error") error = modelError;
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
          if (holding) release();
          continue;
        }
        if ((part.type !== "text-delta" && part.type !== "reasoning-delta") || !part.text) continue;
        const receivedAt = performance.now();
        if (pendingUsage) {
          try {
            models.markOutput(job.id);
            pendingUsage = false;
          } catch {
            error = modelError;
            job.controller.abort();
            continue;
          }
        }
        if (part.type === "reasoning-delta") {
          if (reasoningRemaining > 0) {
            reasoningStartedAt ??= receivedAt;
            const characters = Array.from(part.text).slice(0, reasoningRemaining);
            reasoningRemaining -= characters.length;
            append("reasoning", characters.join(""));
          }
          continue;
        }
        if (dropping) continue;
        if (holding) {
          if (!held) heldAt = receivedAt;
          held += part.text;
          if (Array.from(held).length >= 80 || held.includes("\n")) release();
          continue;
        }
        appendText(part.text, receivedAt);
      }
      if (holding && !error && !signal.aborted) release();
    } catch (cause) {
      error ??= generationError(cause);
    }

    try {
      if (job.stoppedBy) finish(job, { status: "stopped", stoppedBy: job.stoppedBy });
      else {
        if (job.interrupted) error = interrupted;
        else if (timeout.aborted) error = timedOut;
        else if (!error && !job.text) error = emptyReply;
        finish(job, error ? { status: "failed", error } : { status: "done" });
      }
    } catch {
      console.error("Hosted 无法保存模型回复状态");
    } finally {
      clearTimeout(job.timer);
      active.delete(room.id);
      job.release();
    }
  }

  function start(room, trigger, assistant, settings) {
    events.message(assistant);
    // Verification, reservation and start run without yielding to another task.
    const release = locks.acquire(room.id);
    const job = {
      id: assistant.id, roomId: room.id, text: "", reasoning: "", reasoningMs: null,
      sent: { text: 0, reasoning: 0 }, timer: null,
      controller: new AbortController(), stoppedBy: null, interrupted: false, release,
    };
    active.set(room.id, job);
    job.done = generate(job, room, trigger, settings);
  }

  function reply(room, id) {
    const message = messages.get(room.id, id);
    if (message?.kind !== "ai") fail("not_found", "没有找到这条 AI 回复");
    return message;
  }

  function requireReplyPermission(room, user, message) {
    requireWriter(room);
    if (room.role !== "owner" && message.author.id !== user.id) fail("forbidden");
  }

  return {
    post(room, user, input) {
      requireWriter(room);
      const { duplicate, message, aiMessage, settings } = transaction(db, () => {
        const existing = messages.existing(room.id, user.id, input.clientId);
        if (existing) return { duplicate: true, message: existing, aiMessage: null };
        const text = input.text.trim();
        if (Array.from(text).length > 4000) fail("invalid_input", "消息正文最多 4000 个字符");
        if (!text && !input.attachments.length) fail("invalid_input", "请输入消息正文或添加图片");
        const skill = input.askAi ? input.skill ?? "auto" : null;
        const settings = input.askAi ? verifyReply(room, user, skill) : null;
        const message = messages.add(room.id, {
          kind: "user", authorId: user.id, clientId: input.clientId, text, askAi: input.askAi, skill,
          attachmentIds: input.attachments,
        });
        takePost(`${user.id}:${room.id}`);
        return { duplicate: false, message, aiMessage: settings ? reserveReply(message, settings) : null, settings };
      });
      if (!duplicate) {
        events.message(message);
        if (aiMessage) start(room, message, aiMessage, settings);
      }
      return { duplicate, message, aiMessage };
    },
    stop(room, user, id) {
      const message = reply(room, id);
      if (message.status !== "streaming") fail("not_streaming");
      requireReplyPermission(room, user, message);
      const job = active.get(room.id);
      if (job?.id !== id || job.stoppedBy) fail("not_streaming");
      job.stoppedBy = user.id;
      job.controller.abort();
    },
    retry(room, user, id) {
      const message = reply(room, id);
      requireReplyPermission(room, user, message);
      if (message.status !== "failed" && message.status !== "stopped") fail("cannot_retry");
      const trigger = messages.get(room.id, message.replyTo);
      const { assistant, settings } = transaction(db, () => {
        const settings = verifyReply(room, user, trigger.skill ?? "auto");
        return { assistant: reserveReply(trigger, settings), settings };
      });
      start(room, trigger, assistant, settings);
      return assistant;
    },
    page(page) {
      return {
        ...page, messages: page.messages.map(message => {
          const job = message.status === "streaming" ? active.get(message.roomId) : null;
          return job?.id === message.id ? { ...message, ...outputOf(job) } : message;
        }),
      };
    },
    snapshots(roomId) {
      const job = active.get(roomId);
      return job ? [{ id: job.id, ...outputOf(job) }] : [];
    },
    recover() {
      transaction(db, () => {
        for (const message of messages.streaming()) {
          messages.finish(message.room_id, message.id, {
            status: "failed", error: interrupted,
            text: message.text, reasoning: message.reasoning, reasoningMs: message.reasoning_ms,
          });
          models.settle(message.id, true);
        }
      });
    },
    async close() {
      const jobs = [...active.values()];
      for (const job of jobs) {
        job.interrupted = true;
        job.controller.abort();
      }
      await Promise.allSettled(jobs.map(job => job.done));
    },
  };
}
