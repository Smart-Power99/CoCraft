import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { json, readBody } from "../src/shared/http.mjs";

export const fakeKey = "cocraft-development-key";
export const fakeModel = "studio-chat";
const reasoning = "先梳理展览要解决的几个问题。主题还没有确定，可以让大家先提出点子，再根据选定的主题安排布展和分工。";
const editReasoning = ["先读这一轮的聊天。", "和当前方案核对安排。", "确认哪些信息可以写入。", "整理成一组改动。"];
const answer = [
  "先定下展览主题，再分工准备材料。",
  "",
  "| 环节 | 产出 |",
  "| --- | --- |",
  "| 收集点子 | 一张主题清单 |",
  "| 确定方案 | 一份布展草图 |",
  "| 分工执行 | 三项可认领任务 |",
  "",
  "今天可以先收集每个人的一个点子，下次碰面时一起决定主题。",
].join("\n");

function context(messages, label) {
  const prefix = `${label}（JSON）\n`;
  const content = messages.find(({ role, content }) =>
    role === "user" && typeof content === "string" && content.startsWith(prefix))?.content;
  return content ? JSON.parse(content.slice(prefix.length)) : null;
}

function demoEdit({ tools = [], messages = [] }) {
  if (!tools.some(tool => tool.function?.name === "submit")) return null;
  const text = context(messages, "新消息")?.at(-1)?.text ?? "";
  const keyword = text.match(/预算|负责|去|点|号/u)?.[0];
  if (!keyword) return ["submit", { no_change: "这轮没有可以记入方案的信息" }];

  const summary = Array.from(text.trim().replace(/\s+/g, " ")).slice(0, 60).join("");
  const doc = context(messages, "当前方案");
  const blocks = doc?.blocks ?? [];
  const existing = blocks.findLast(block => block.type === "paragraph" && block.text.includes(keyword));
  if (existing) return ["submit", { ops: [{ op: "replace", id: existing.id, text }], summary }];
  return ["submit", {
    ...(doc ? {} : { title: "行程方案" }),
    ops: [{ op: "insert", after: blocks.at(-1)?.id ?? null, type: "paragraph", text }], summary,
  }];
}

async function route(req, res) {
  if (req.headers.authorization !== "Bearer " + fakeKey) {
    return json(res, 401, { error: { message: "开发网关密钥不正确" } });
  }
  if (req.method === "GET" && req.url === "/v1/models") {
    return json(res, 200, { data: [{ id: fakeModel, object: "model" }] });
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    return json(res, 404, { error: { message: "开发网关没有这个入口" } });
  }
  const bytes = await readBody(req, 1024 * 1024, { destroyOnReturn: false });
  const edit = demoEdit(JSON.parse(bytes.toString("utf8")));
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  const id = "chatcmpl-dev-" + randomUUID();
  const created = Math.floor(Date.now() / 1000);
  const write = (delta, finishReason = null) => res.write("data: " + JSON.stringify({
    id, object: "chat.completion.chunk", created, model: fakeModel,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }) + "\n\n");
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
  write({ role: "assistant" });
  if (edit) {
    const [name, args] = edit;
    const { signal } = abort;
    await setTimeout(120, undefined, { signal });
    for (const fragment of editReasoning) {
      write({ reasoning_content: fragment });
      await setTimeout(250, undefined, { signal });
    }
    const characters = Array.from(JSON.stringify(args));
    for (let offset = 0; offset < characters.length; offset += 6) {
      await setTimeout(40, undefined, { signal });
      const first = offset === 0;
      write({ tool_calls: [{
        index: 0,
        ...(first ? { id: `call-${randomUUID()}`, type: "function" } : {}),
        function: { name: first ? name : undefined, arguments: characters.slice(offset, offset + 6).join("") },
      }] });
    }
    write({}, "tool_calls");
    return res.end("data: [DONE]\n\n");
  }
  for (const character of reasoning) {
    await setTimeout(55, undefined, { signal: abort.signal });
    write({ reasoning: character });
  }
  for (const character of answer) {
    await setTimeout(34, undefined, { signal: abort.signal });
    write({ content: character });
  }
  write({}, "stop");
  res.end("data: [DONE]\n\n");
}

export async function startFakeLiteLLM(port = 0) {
  const server = createServer((req, res) => {
    route(req, res).catch(error => {
      if (error.name === "AbortError" || res.destroyed) return;
      if (res.headersSent) res.destroy();
      else json(res, 400, { error: { message: "开发网关请求无效" } });
    });
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    stop: () => new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const gateway = await startFakeLiteLLM(Number(process.env.PORT ?? 4000));
  console.log(`开发 LiteLLM 假网关已启动 ${gateway.baseURL}`);
  process.once("SIGINT", gateway.stop);
  process.once("SIGTERM", gateway.stop);
}
