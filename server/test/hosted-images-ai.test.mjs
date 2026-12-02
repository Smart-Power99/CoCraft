import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { bounded, createRoom, hosted } from "./hosted-helpers.mjs";

const sample = {
  png: ["picture.png", "image/png"],
  jpg: ["photo.jpg", "image/jpeg"],
  webp: ["lossy.webp", "image/webp"],
  gif: ["frame.gif", "image/gif"],
};

async function fakeGateway(t) {
  const requests = new EventEmitter();
  const server = createServer(async (req, res) => {
    requests.emit("request", JSON.parse(await text(req)));
    const chunk = { id: "demo-reply", model: "studio-chat", object: "chat.completion.chunk", created: 1 };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ content: "好的。" }, null], [{}, "stop"]]) {
      res.write(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    requests,
    env: {
      COCRAFT_DEFAULT_GATEWAY_URL: `http://127.0.0.1:${server.address().port}/v1`,
      COCRAFT_DEFAULT_GATEWAY_KEY: "fixture-key", COCRAFT_DEFAULT_CHAT_MODEL: "studio-chat",
    },
  };
}

async function post(app, room, owner, clientId, message, formats, gateway) {
  const attachments = [];
  for (const format of formats) {
    const [name, type] = sample[format];
    const body = await readFile(new URL(`./fixtures/hosted-images/${name}`, import.meta.url));
    const uploaded = await fetch(app.address + room + "/uploads", {
      method: "POST", headers: { Origin: app.address, Cookie: owner.cookie, "Content-Type": type },
      body, signal: AbortSignal.timeout(5000),
    });
    assert.equal(uploaded.status, 201);
    attachments.push((await uploaded.json()).file.id);
  }
  const captured = gateway ? bounded(once(gateway.requests, "request"), "等待假网关请求超时") : null;
  const [sent, request] = await Promise.all([
    app.call(room + "/messages", "POST", { clientId, text: message, attachments, askAi: Boolean(gateway) }, owner.cookie),
    captured,
  ]);
  assert.equal(sent.status, 201);
  return request ? request[0].messages : null;
}

// 群聊助手的上下文打包成一段 JSON 提示；图片作为附在末尾的 image part。
const promptOf = messages => {
  const content = messages.at(-1).content;
  return typeof content === "string" ? JSON.parse(content)
    : JSON.parse(content.find(part => part.type === "text").text.split("\n\n附图来自")[0]);
};
const imageUrls = messages => {
  const content = messages.at(-1).content;
  return (Array.isArray(content) ? content : []).filter(part => part.type === "image_url")
    .map(part => part.image_url.url);
};

test("默认模型的视觉开关关闭时，上下文只有文本和图片占位", { timeout: 12_000 }, async t => {
  const gateway = await fakeGateway(t);
  const app = await hosted(t, gateway.env);
  await app.start();
  const owner = await app.setup("小林");
  assert.equal(owner.data.me.model.vision, false);
  const room = await createRoom(app, owner);
  await post(app, room, owner, "picture-history", "这是场地", ["png", "gif"]);
  const history = await post(app, room, owner, "picture-question", "", ["jpg"], gateway);
  assert.deepEqual(promptOf(history).messages.map(({ role, content }) => ({ role, content })), [
    { role: "user", content: "小林：[发了 2 张图片] 这是场地" },
    { role: "user", content: "小林（向 CoCraft AI 提问）：[发了 1 张图片]" },
  ]);
  assert.deepEqual(imageUrls(history), []);
});

test("视觉模型只接收最近三条消息中最多四张图片，以图片 part 传输", { timeout: 12_000 }, async t => {
  const gateway = await fakeGateway(t);
  const app = await hosted(t, { ...gateway.env, COCRAFT_DEFAULT_VISION: "1" });
  await app.start();
  const owner = await app.setup("小林");
  assert.equal(owner.data.me.model.vision, true);
  const room = await createRoom(app, owner);
  await post(app, room, owner, "old-picture", "旧图", ["jpg"]);
  await post(app, room, owner, "recent-picture", "", ["gif"]);
  await post(app, room, owner, "recent-text", "这是中间一条消息", []);
  const recent = await post(app, room, owner, "ask-new-picture", "请看这个", ["png"], gateway);
  assert.match(recent.at(-1).content[0].text, /附图来自讨论里最近带图的消息/);
  assert.deepEqual(promptOf(recent).messages.map(({ role, content }) => ({ role, content })), [
    { role: "user", content: "小林：[发了 1 张图片] 旧图" },
    { role: "user", content: "小林：[发了 1 张图片]" },
    { role: "user", content: "小林：这是中间一条消息" },
    { role: "user", content: "小林（向 CoCraft AI 提问）：[发了 1 张图片] 请看这个" },
  ]);
  const expected = async formats => Promise.all(formats.map(async format => {
    const [name, type] = sample[format];
    const bytes = await readFile(new URL(`./fixtures/hosted-images/${name}`, import.meta.url));
    return `data:${type};base64,${bytes.toString("base64")}`;
  }));
  assert.deepEqual(imageUrls(recent), await expected(["gif", "png"]));

  const second = await createRoom(app, owner, "图片数量测试");
  await post(app, second, owner, "image-history", "三张历史图", ["png", "jpg", "gif"]);
  const limited = await post(app, second, owner, "ask-many-pictures", "", ["webp", "gif"], gateway);
  assert.equal(promptOf(limited).messages[0].content, "小林：[发了 3 张图片] 三张历史图");
  assert.deepEqual(imageUrls(limited), await expected(["png", "jpg", "webp", "gif"]));
});

test("个人视觉设置持久化，并在切换网关模型时重新按默认关闭处理", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const { cookie } = await app.setup();
  const settings = { source: "own", baseURL: "https://gateway.example.test/v1", chatModel: "chat" };
  const set = async input => {
    const result = await app.call("/api/me/model", "PUT", input, cookie);
    assert.equal(result.status, 200);
    return result.data.me.model;
  };
  assert.equal((await set(settings)).vision, false);
  const optedIn = await set({ ...settings, vision: true });
  assert.equal(optedIn.vision, true);
  assert.equal(optedIn.own.vision, true);
  await app.stop();
  await app.start();
  assert.equal((await app.call("/api/me", "GET", undefined, cookie)).data.me.model.own.vision, true);
  assert.equal((await set(settings)).vision, true);
  const switched = await set({ source: "default" });
  assert.equal(switched.vision, false);
  assert.equal(switched.own.vision, true);
  assert.equal((await set({ ...settings, chatModel: "new-chat" })).vision, false);
  assert.equal((await set({ ...settings, vision: false })).own.vision, false);
});
