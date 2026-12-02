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
  const request = JSON.parse(await readBody(req, 1024 * 1024, { destroyOnReturn: false }));
  const group = request.messages.some(message => message.role === "system" && message.content.includes("@@COCRAFT_ACTION"));
  const text = group ? answer + '\n@@COCRAFT_ACTION {"kind":"generate","text":"生成一份布展计划草稿"}' : answer;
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
  // 群聊助手的公开回复先流式输出一段思考，再给正文（含操作行），覆盖 reasoning 通路。
  if (group) for (const fragment of reasoning.split("。")) {
    if (!fragment) continue;
    await setTimeout(55, undefined, { signal: abort.signal });
    write({ reasoning_content: fragment + "。" });
  }
  for (const character of text) {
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
