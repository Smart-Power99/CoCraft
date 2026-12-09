// Real Hosted HTTP/SSE + controlled gateway + isolated Chrome. Run after pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hosted, createInvite, createRoom, register, password } from "../server/test/hosted-helpers.mjs";
import { fakeUpstream } from "../server/test/hosted-upstream.mjs";
import { validateWebDocs } from "./validate-m5-web-doc-ui.mjs";
import { validateMultiplayer } from "./validate-m5-multiplayer-ui.mjs";
import { validateVersionWorkflow } from "./validate-m5-version-ui.mjs";
import { validateM5Final } from "./validate-m5-final-ui.mjs";
import { installComposerShim } from "./composer-shim.mjs";

const output = resolve(process.argv[2] ?? join(tmpdir(), "cocraft-m1-chat-ui"));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "cocraft-m1-chrome-"));
const cleanup = [];
const t = { after: callback => cleanup.push(callback) };
let browser, ws;
const report = { checks: [], exceptions: [], screenshots: [] };
const m54Only = process.env.COCRAFT_TEST_M54_ONLY === "1";
const m55Only = process.env.COCRAFT_TEST_M55_ONLY === "1";
const m551Only = process.env.COCRAFT_TEST_M551_ONLY === "1";
const m56Only = process.env.COCRAFT_TEST_M56_ONLY === "1";
const m3 = (m56Only || process.env.COCRAFT_TEST_M3_UI === "1") && (process.env.HARNESS_ENABLED ?? "1") === "1";
const m4 = process.env.COCRAFT_TEST_M4_UI === "1" && (process.env.HARNESS_ENABLED ?? "1") === "1";
const m5 = process.env.COCRAFT_TEST_M5_UI === "1" && (process.env.HARNESS_ENABLED ?? "1") === "1";
const m5Creation = m54Only || m55Only || m551Only || m56Only || (m5 && process.env.COCRAFT_TEST_M5_CREATION_UI === "1");
try {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: process.env.HARNESS_ENABLED ?? "1", COCRAFT_AUTO_DAILY_LIMIT: "0", COCRAFT_DEFAULT_VISION: "1",
    ...(m5Creation && { COCRAFT_HARNESS_ROOM_OPERATIONS: "1" }),
    COCRAFT_WEB_DIR: resolve("web/dist-hosted") }, m3 ? resolve("server/test/m3-approval-entry.mjs") : undefined);
  await app.start();
  if (m3) await writeFile(join(app.env.COCRAFT_DATA_DIR, "fixture-resource.json"),
    JSON.stringify({ revision: 1, text: "UI_APPROVAL_PRIVATE_FIXTURE" }));
  const owner = await app.setup("聊天验收");
  const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat;
  const api = `/api/rooms/${chat.id}`;
  browser = spawn(process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run",
    "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--window-size=1440,900", "about:blank",
  ], { stdio: "ignore" });
  let port;
  for (let n = 0; n < 100 && !port; n++) {
    await pause(100);
    try { port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); } catch {}
  }
  assert.ok(port, "Chrome did not start");
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  ws = new WebSocket(version.webSocketDebuggerUrl);
  await once(ws, "open");
  let nextId = 0;
  const pending = new Map();
  let sessionId;
  let intercept;
  const eventSourceHeaders = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    if (message.method === "Runtime.exceptionThrown") report.exceptions.push(message.params.exceptionDetails.text);
    if (message.method?.startsWith("Browser.download")) (report.downloads ??= []).push(message.params);
    if (message.method === "Network.requestWillBeSentExtraInfo") {
      const cursor = Object.entries(message.params.headers).find(([key]) => key.toLowerCase() === "last-event-id")?.[1];
      if (cursor) eventSourceHeaders.set(message.params.requestId, cursor);
    }
    if (message.method === "Fetch.requestPaused") {
      void intercept?.(message.params).catch(error => report.exceptions.push(error.message));
    }
  });
  const send = (method, params = {}, session = sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10_000);
    pending.set(id, result => { clearTimeout(timer); result.error ? reject(new Error(result.error.message)) : resolve(result.result); });
    ws.send(JSON.stringify({ id, method, params, ...(session && { sessionId: session }) }));
  });
  const target = await send("Target.createTarget", { url: "about:blank" }, undefined);
  sessionId = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, undefined)).sessionId;
  await send("Runtime.enable"); await send("Page.enable"); await installComposerShim(send); await send("Network.enable");
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const until = async (expression, label) => {
    for (let n = 0; n < 100; n++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(100); }
    const state = await evaluate(`({path:location.pathname,blocks:Array.from(document.querySelectorAll(".ai-block")).map(el=>({state:el.dataset.replyState,text:el.textContent.slice(0,160)})),dialogs:Array.from(document.querySelectorAll("dialog")).map(el=>({label:el.getAttribute("aria-label"),open:el.open,text:el.textContent.slice(0,240)})),workButtons:Array.from(document.querySelectorAll('button[aria-label^="查看作品版本"]')).map(el=>({label:el.getAttribute("aria-label"),visible:Boolean(el.getClientRects().length)}))})`);
    throw new Error(`UI timeout: ${label}; ${JSON.stringify(state)}`);
  };
  const cookieAt = owner.cookie.indexOf("=");
  await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: app.address + `/chats/${chat.id}` });
  await until('document.querySelector(".composer__textarea")', "personal composer");
  const click = async label => {
    // Portal dialogs call showModal in an effect; wait for a genuinely actionable control.
    await until(`Array.from(document.querySelectorAll('button')).some(el=>el.getClientRects().length&&!el.disabled&&(el.getAttribute('aria-label')===${JSON.stringify(label)}||el.textContent.trim()===${JSON.stringify(label)}))`, label);
    await evaluate(`(() => {const el=Array.from(document.querySelectorAll('button')).find(el=>el.getClientRects().length && (el.getAttribute('aria-label')===${JSON.stringify(label)} || el.textContent.trim()===${JSON.stringify(label)})); if(!el || el.disabled)throw Error('missing enabled control: '+${JSON.stringify(label)});el.scrollIntoView({block:'nearest'});el.click();})()`);
  };
  const canRegenerate = 'Array.from(document.querySelectorAll("button")).some(el => el.getClientRects().length && el.getAttribute("aria-label")==="重新生成" && !el.disabled)';
  const input = text => evaluate(`(() => {const el=document.querySelector('.composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const state = value => `Boolean(document.querySelector('.ai-block[data-reply-state="${value}"]'))`;
  const screenshot = async name => {
    const capture = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(output, name + ".png"), Buffer.from(capture.data, "base64"));
    report.screenshots.push(name + ".png");
  };
  const fill = (selector, value) => evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)});
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
    if (field instanceof HTMLSelectElement) field.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  if (m56Only) await validateM5Final({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output,
    setIntercept: handler => { intercept = handler; } });
  else if (m551Only) await validateVersionWorkflow({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report });
  else if (m55Only) await validateMultiplayer({ app, owner, upstream, send, evaluate, until, click, screenshot, report, sessionId,
    useSession: selected => { sessionId = selected; } });
  else if (m54Only) await validateWebDocs({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output });
  else {
  const checkLayout = async label => {
    const result = await evaluate(`({width:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,
      composer:document.querySelector('.composer').getBoundingClientRect().toJSON(),
      blocks:Array.from(document.querySelectorAll('.ai-block')).map(el=>el.getBoundingClientRect().toJSON())})`);
    assert.ok(result.doc <= result.width + 1 && result.body <= result.width + 1, `${label}: page overflow`);
    assert.ok(result.composer.x >= -1 && result.composer.right <= result.width + 1, `${label}: composer bounds ${JSON.stringify(result.composer)} within ${result.width}`);
    assert.ok(result.blocks.every(b => b.x >= -1 && b.right <= result.width + 1), `${label}: reply bounds`);
    report.checks.push({ label, ...result });
  };
  await until('!document.body.textContent.includes("正在打开对话")', "empty projection loaded");
  await screenshot("desktop-empty");
  assert.match(await evaluate('document.body.textContent'), /从一个问题开始/);
  await input("验收：保留停止前已经提交的内容");
  await evaluate(`document.querySelector('.composer__textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))`);
  assert.equal(upstream.requestCount, 0, "IME composition Enter must not send");
  await evaluate(`document.querySelector('.composer__textarea').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8, text: "\r" });
  await until('document.querySelector(".composer__textarea").value.includes("\\n")', "Shift+Enter inserts a newline");
  await Promise.all([1,2].map(() => send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })));
  const first = await upstream.next();
  assert.equal(upstream.requestCount, 1, "repeated Enter creates one request");
  await until(state("generating"), "server running state");
  first.write("已提交的流式正文。");
  await until('document.querySelector(".ai-block .md-body")?.textContent.includes("已提交的流式正文")', "streamed prefix");
  first.write("\n\n" + "一起建造并保留每个人的贡献。\n\n".repeat(90));
  const bottom = '(() => {const el=document.querySelector(".timeline");return el.scrollHeight-el.scrollTop-el.clientHeight<5})()';
  await until('(() => {const el=document.querySelector(".timeline");return el.scrollHeight>el.clientHeight+600})()', "long streamed content rendered");
  await until(bottom, "follow growing content at bottom");
  const bounds = await evaluate('document.querySelector(".timeline").getBoundingClientRect().toJSON()');
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, deltaY: -350, deltaX: 0 });
  await until(`!${bottom}`, "user scrolls away from bottom");
  await pause(200);
  const heldTop = await evaluate('document.querySelector(".timeline").scrollTop');
  first.write("\n\n" + "新增内容不能抢走正在阅读的位置。\n\n".repeat(30));
  await until('document.querySelector(".new-msg-pill")', "return-to-latest control");
  await pause(180);
  assert.ok(Math.abs(await evaluate('document.querySelector(".timeline").scrollTop') - heldTop) < 3, "stream growth preserves reading position");
  await click("回到最新消息 ↓"); await until(bottom, "return to latest");
  first.write("\n\n继续跟随最新内容。"); await until(bottom, "follow resumed");
  report.checks.push({ label: "IME/Shift+Enter/repeated Enter; content growth follows only at bottom and preserves user scroll" });
  await screenshot("desktop-streaming");
  intercept = event => send("Fetch.failRequest", { requestId: event.requestId, errorReason: "Failed" });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/ai/*/stop" }] });
  await click("停止生成");
  await until('document.querySelector("[role=alert]")?.textContent.includes("连接") || document.body.textContent.includes("停止请求未确认")', "stop request error visible");
  assert.ok(await evaluate(state("generating")), "failed stop must not fabricate stopped state");
  await screenshot("desktop-stop-error");
  report.checks.push({ label: "stop HTTP failure visible; Run still generating" });
  await send("Fetch.disable"); intercept = null;
  await click("停止生成"); await until(state("stopped"), "stop acknowledged through server event");
  assert.match(await evaluate('document.querySelector(".ai-block").textContent'), /已提交的流式正文/);
  await screenshot("desktop-stopped");
  await click("重试"); const retry = await upstream.next();
  retry.write("重试完成的回答。"); retry.done();
  await until(state("completed"), "retry completed");
  await until('document.querySelector(".ai-block .md-body")?.textContent.includes("重试完成")', "retry selected branch");
  await click("复制回复");
  await until('document.body.textContent.includes("已复制") || document.querySelector(".copy-fallback")', "copy or explicit manual fallback");
  await screenshot("desktop-completed");
  await click("重新生成"); const regenerated = await upstream.next();
  const longReply = "重新生成后的完整回答。\n\n" + "共同建造时先确认目标、保留每位成员的意见。".repeat(70)
    + "\n\n| 项目 | 说明 |\n| --- | --- |\n| 展厅 | " + "很长的内容".repeat(30) + " |\n\n```text\n" + "LONG-CODE-".repeat(45) + "\n```";
  regenerated.write(longReply); regenerated.done();
  await until('document.querySelector(".ai-block .md-body")?.textContent.includes("重新生成后的完整回答")', "regeneration replaces visible branch");
  await until(state("completed"), "regeneration completes");
  await send("Page.reload");
  await until('document.querySelector(".ai-block .md-body")?.textContent.includes("重新生成后的完整回答")', "long history restored after fresh lazy projection");
  await until(bottom, "initial long history anchors at bottom");
  assert.equal(upstream.requestCount, 3, "history reload never calls the model");
  report.checks.push({ label: "initial long history and lazy projection settle at latest committed content without execution" });
  await checkLayout("1440 long markdown reply"); await screenshot("desktop-long-completed");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await until(canRegenerate, "mobile terminal reply restored after shell change");
  await checkLayout("390 long table/code reply"); await screenshot("mobile-long-completed");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await until(canRegenerate, "desktop terminal reply restored after shell change");
  await click("重新生成"); const rejected = await upstream.next(); rejected.reject(401);
  await until(state("failed"), "authentication error");
  await until('document.body.textContent.includes("检查模型设置") && document.body.textContent.includes("去设置")', "actionable recovery");
  await screenshot("desktop-failed");
  assert.equal(upstream.requestCount, 4);
  app.withDatabase(db => assert.equal(db.prepare("SELECT count(*) AS n FROM messages WHERE kind='user' AND room_id=?").get(chat.id).n, 1));
  await checkLayout("1440 desktop failed reply");
  for (const width of [1024, 768, 390, 320]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: false });
    await until(state("failed"), "terminal state after responsive shell change");
    await checkLayout(`${width} narrow failed reply`); await screenshot(`failed-${width}`);
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 720, height: 450, deviceScaleFactor: 1, mobile: false });
  await until(state("failed"), "terminal state in zoom-equivalent viewport");
  await checkLayout("desktop 200% equivalent CSS viewport");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 430, deviceScaleFactor: 1, mobile: false });
  await until(state("failed"), "narrow shortened viewport");
  await input("移动端换行"); await evaluate('document.querySelector(".composer__textarea").focus()');
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await until('document.querySelector(".composer__textarea").value.includes("\\n")', "mobile Enter inserts newline");
  await checkLayout("390x430 keyboard-sized viewport"); await screenshot("mobile-short-input");
  const inputBounds = await evaluate('document.querySelector(".composer__textarea").getBoundingClientRect().toJSON()');
  assert.ok(inputBounds.top >= 0 && inputBounds.bottom <= 430, "input remains visible in reduced viewport");
  await input("");
  // A UI reload must use history and cannot create another model call.
  await send("Page.reload"); await until(state("failed"), "failed reply restored from HTTP history");
  assert.equal(upstream.requestCount, 4);
  await click("去设置"); await until('location.pathname==="/settings"', "settings navigation");
  report.checks.push({ label: "reload preserves terminal state and prefix; settings route works; no duplicate calls" });
  const shared = (await app.call("/api/rooms", "POST", { name: "多人共创验收" }, owner.cookie)).data.room;
  await app.call(`/api/rooms/${shared.id}/workbench`, "POST", {}, owner.cookie);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: app.address + `/rooms/${shared.id}` });
  await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "shared room workbench");
  await evaluate('document.querySelector(".studio-enter-private").click()');
  await until('document.querySelector(".studio-agent-thread .composer__textarea")', "private workbench composer");
  await evaluate(`(() => {const el=document.querySelector('.studio-agent-thread .composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'仅在工作区讨论的草稿');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until('document.querySelector(".studio-agent-thread .composer__send:not(:disabled)")', "send enabled");
  await evaluate(`document.querySelector('.studio-agent-thread .composer__send').click()`);
  const bench = await upstream.next();
  bench.write("工作区的私人回复。");
  if (process.env.COCRAFT_TEST_M2_UI === "1") {
    await until('document.querySelector(".studio-agent-thread .ai-block")?.textContent.includes("工作区的私人回复。")', "workbench sees committed prefix");
    const requests = upstream.requestCount;
    await send("Page.reload");
    await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "room returns after active workbench reload");
    if (!await evaluate('!document.querySelector("#studio-bench").hidden')) await evaluate('document.querySelector(".studio-enter-private").click()');
    await until('document.querySelector("#studio-bench-content:not([hidden]) .ai-block[data-reply-state=generating]")?.textContent.includes("工作区的私人回复。")',
      "active workbench restores durable prefix");
    bench.write("刷新后的内容。");
    assert.equal(upstream.requestCount, requests);
    report.checks.push({ label: "M2 active private workbench reload restores the committed prefix and adds no gateway request" });
  }
  bench.done();
  await until('document.querySelector(".studio-agent-thread .ai-block[data-reply-state=completed]")', "workbench uses the same projection");
  if (process.env.COCRAFT_TEST_M2_UI === "1") {
    assert.match(await evaluate('document.querySelector(".studio-agent-thread .ai-block")?.textContent'), /工作区的私人回复。刷新后的内容。/);
  }
  await screenshot("desktop-private-workbench");
  report.checks.push({ label: "private workbench uses shared assistant-ui projection and original draft surface" });
  if ((process.env.HARNESS_ENABLED ?? "1") === "1") {
    const ownerSession = sessionId;
    const roomPath = `/api/rooms/${shared.id}`;
    const editor = await register(app, await createInvite(app, roomPath, owner), "共创乙");
    const otherRoom = await createRoom(app, owner, "其他成员的房间");
    const outsider = await register(app, await createInvite(app, otherRoom, owner), "无权丙");
    const contexts = new Map();
    const openActor = async (actor, path = `/rooms/${shared.id}`) => {
      const context = await send("Target.createBrowserContext", {}, null);
      const target = await send("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId }, null);
      sessionId = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
      contexts.set(sessionId, context.browserContextId);
      await send("Runtime.enable"); await send("Page.enable"); await installComposerShim(send); await send("Network.enable");
      const cookieAt = actor.cookie.indexOf("=");
      await send("Network.setCookie", { name: actor.cookie.slice(0,cookieAt), value: actor.cookie.slice(cookieAt+1), url: app.address });
      await send("Page.navigate", { url: app.address + path });
      return sessionId;
    };
    const lineageRoom = await createRoom(app, owner, "版本接续验收");
    const writer = await register(app, await createInvite(app, lineageRoom, owner), "接续成员");
    assert.equal((await app.call(lineageRoom + "/workbench", "POST", {}, owner.cookie)).status, 200);
    const postWork = async (clientId, text, baseId) => {
      const result = await app.call(lineageRoom + "/works", "POST", { clientId, text, baseId }, owner.cookie);
      assert.equal(result.status, 201);
      return result.data.id;
    };
    const firstVersion = await postWork("lineage-first", "# 初稿\n第一版正文");
    const secondVersion = await postWork("lineage-second", "# 修订稿\n第二版正文", firstVersion);
    await openActor(writer, lineageRoom.slice(4));
    await until(`document.querySelector('[aria-label="查看作品版本 修订稿"]')`, "latest work visible");
    const firstCard = 'Array.from(document.querySelectorAll(".candidate-card")).find(card => card.querySelector("strong")?.textContent === "初稿")';
    await until(firstCard, "candidate card for v1");
    await evaluate(`${firstCard}.querySelectorAll("button")[1].click()`);
    await until('document.activeElement?.matches("#studio-chat .composer__textarea")', "discussion focuses public composer");
    await input("保留初稿的开场。"); await click("发送");
    await until('document.querySelector(".candidate-reference")?.textContent === "引用《初稿》"', "discussion includes fixed version");
    assert.equal((await app.call(lineageRoom + "/confirmations", "POST", { messageId: secondVersion, expectedHeadVersionId: null, replaceStale: true, clientId: "chrome-adopt-lineage" }, owner.cookie)).status, 204);
    await send("Page.reload");
    await until('document.querySelector(".candidate-reference")', "discussion restored from history");
    await click("引用《初稿》");
    await until('document.querySelector("dialog[open] .md-body")?.textContent.includes("第一版正文")', "chat reference opens v1 after v2 adoption");
    await click("关闭"); await screenshot("r2-chat-version-reference");
    report.checks.push({label: "R2 candidate discussion points to original version after shared head changes and reload"});
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
    await click("候选方案");
    await until('document.querySelector(".candidate-list")?.textContent.includes("已采用")', "candidate review list");
    await screenshot("r2-candidates-desktop"); await click("关闭");
    await click("查看作品版本 修订稿");
    await until('document.querySelectorAll(".work-version-btn").length === 2', "two fixed versions");
    await evaluate('document.querySelectorAll(".work-version-btn")[1].click()');
    await until('document.querySelector(".work-version-btn.is-current")?.textContent.startsWith("v1")', "history opens first version");
    await click("从这版私下继续");
    const editorField = 'document.querySelector("textarea[aria-label=编辑私人草稿]")';
    await until(`${editorField}?.value.includes("第一版正文")`, "draft seeded from history");
    const select = 'document.querySelector("select[aria-label=选择对照版本]")';
    await evaluate(`${select}.value=${JSON.stringify(secondVersion)}; ${select}.dispatchEvent(new Event("change",{bubbles:true}))`);
    await until('document.querySelector(".studio-draft__sheet")?.textContent.includes("第二版正文")', "different comparison content");
    await click("保存草稿");
    await until('document.querySelector(".studio-draft-actions")?.textContent.includes("草稿已保存")', "fixed base saved");
    const stored = await app.call(lineageRoom + "/workbench", "GET", undefined, writer.cookie);
    assert.equal(stored.data.draft.baseId, firstVersion);
    assert.match(stored.data.draft.text, /第一版正文/);
    const assertCandidate = async expectedBase => {
      const ops = await app.call(lineageRoom + "/operations", "GET", undefined, owner.cookie);
      const latest = ops.data.operations.find(op => op.kind === "submit");
      const version = await app.call(lineageRoom + "/works/" + latest.resultId, "GET", undefined, owner.cookie);
      assert.equal(version.data.baseId, expectedBase);
      if (expectedBase) {
        assert.equal(version.data.attachments.length, 1);
        const image = await fetch(app.address + version.data.attachments[0].url, { headers: { Cookie: owner.cookie } });
        assert.equal(image.status, 200);
      } else assert.equal(version.data.attachments, undefined);
      return version.data.text;
    };
    const published = 'document.querySelector(".studio-draft__footer")?.textContent.includes("已分享")';
    const picture = await readFile(new URL("../server/test/fixtures/hosted-images/picture.png", import.meta.url));
    await evaluate(`(() => { const picker = document.querySelector('.studio-agent-thread input[type="file"]');
      const files = new DataTransfer(); files.items.add(new File([Uint8Array.from(atob(${JSON.stringify(picture.toString("base64"))}), c => c.charCodeAt(0))],"配图.png",{type:"image/png"}));
      picker.files = files.files; picker.dispatchEvent(new Event("change",{bubbles:true})); })()`);
    await until('document.querySelector(".studio-agent-thread .composer-thumb:not(.is-busy):not(.is-error)")', "private photo uploaded");
    await until('document.querySelector(".studio-agent-thread .composer__send:not(:disabled)")', "send enabled");
    await evaluate('document.querySelector(".studio-agent-thread .composer__send").click()');
    const imageReply = await upstream.next(); imageReply.write("收到配图。"); imageReply.done();
    await click("分享为候选");
    await until('document.querySelector("dialog[open] input[type=checkbox]")', "share confirmation offers private photo");
    assert.equal(await evaluate('document.querySelector("dialog input").checked'), false);
    await click("返回编辑");
    const beforeShare = await app.call(lineageRoom + "/operations", "GET", undefined, owner.cookie);
    assert.equal(beforeShare.data.operations.filter(op => op.kind === "submit").length, 2);
    await click("分享为候选"); await evaluate('document.querySelector("dialog input").click()');
    await screenshot("r2-share-with-photo");
    await click("确认分享"); await until(published, "candidate published from v1");
    assert.match(await assertCandidate(firstVersion), /第一版正文/);
    await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: false });
    await until('document.querySelector("nav[aria-label=房间分区], nav[aria-label=私人工作区分区]")', "mobile room");
    if (await evaluate('document.querySelector("#studio-bench").hidden')) await evaluate('document.querySelector(".studio-enter-private").click()');
    await click("我的草稿");
    await until('Array.from(document.querySelectorAll("button")).some(el => el.textContent === "从空白开始" && el.getClientRects().length)', "mobile saved draft restored");
    // A native confirmation protects the existing draft. Accept this specific dialog.
    const confirmBlank = event => {
      const frame = JSON.parse(event.data);
      if (frame.method === "Page.javascriptDialogOpening" && frame.sessionId === sessionId) {
        void send("Page.handleJavaScriptDialog", { accept: true });
      }
    };
    ws.addEventListener("message", confirmBlank);
    try { await click("从空白开始"); } finally { ws.removeEventListener("message", confirmBlank); }
    await until(`${editorField}?.value === ""`, "blank editor");
    await evaluate(`Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(${editorField},"独立作品"); ${editorField}.dispatchEvent(new Event("input",{bubbles:true}))`);
    await click("分享为候选");
    assert.ok(await evaluate('document.querySelector("dialog[open]").scrollWidth <= document.querySelector("dialog[open]").clientWidth + 1'));
    await screenshot("r2-share-320");
    await click("确认分享"); await until(published, "new independent work published");
    assert.equal(await assertCandidate(null), "独立作品");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".studio-draft-actions button")].every(el => el.getBoundingClientRect().right <= innerWidth + 1)'));
    report.checks.push({ label: "R2 fixed history base survives comparison, save and share; blank draft publishes a separate work at 320px" });
    await send("Page.reload"); await until('document.querySelector("nav[aria-label=房间分区]")', "mobile room tabs");
    await click("房间聊天"); await click("引用《初稿》");
    await until('document.querySelector("dialog[open] .md-body")?.textContent.includes("第一版正文")', "mobile fixed-version preview");
    await click("关闭"); await screenshot("r2-chat-version-320");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".candidate-card")].every(el => el.getBoundingClientRect().right <= innerWidth + 1)'));
    await click("作品"); await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
    await click("候选方案");
    await until('document.querySelector(".candidate-list")?.textContent.includes("撤回候选")', "submitter can withdraw at 320px");
    assert.equal(await evaluate('document.querySelector(".candidate-list").textContent.includes("标为未采用")'), false);
    ws.addEventListener("message", confirmBlank);
    try { await click("撤回候选"); } finally { ws.removeEventListener("message", confirmBlank); }
    await until('document.querySelector(".candidate-list").textContent.includes("已撤回")', "withdrawn status persisted");
    assert.equal((await app.call(lineageRoom + "/candidates/" + firstVersion, "PATCH", { status: "declined" }, owner.cookie)).status, 204);
    await until('document.querySelector(".candidate-list").textContent.includes("未采用")', "owner decision updates open member list via SSE");
    await screenshot("r2-candidates-320");
    assert.ok(await evaluate('document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth + 1'));
    report.checks.push({label: "R2 candidate statuses, writer withdrawal and live owner review at 320px"});
    const reviewed = await postWork("chrome-reviewed-candidate", "# 待审版本\n候选正文", secondVersion);
    const rival = await postWork("chrome-rival-candidate", "# 先采用的版本\n已采用正文", secondVersion);
    await openActor(owner, lineageRoom.slice(4));
    await until('document.querySelector(".studio-stage-actions")', "owner review room loaded");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
    await click("候选方案");
    await until('document.querySelector(".candidate-list")?.textContent.includes("待审版本")', "owner sees review queue");
    await click("待审版本");
    await until('Array.from(document.querySelectorAll("dialog button")).some(el => el.textContent === "用这个版本")', "owner sees adoption action");
    let pausedAdoption;
    intercept = async event => { pausedAdoption = event; };
    await send("Fetch.enable", { patterns: [{ urlPattern: `*${lineageRoom}/confirmations` }] });
    await click("用这个版本");
    for (let i = 0; i < 80 && !pausedAdoption; i++) await pause(50);
    assert.equal(JSON.parse(pausedAdoption.request.postData).expectedHeadVersionId, secondVersion);
    const ownerLogin = await app.call("/api/session", "POST", { nickname: "聊天验收", password });
    assert.equal(ownerLogin.status, 200);
    assert.equal((await app.call(lineageRoom + "/confirmations", "POST", {
      messageId: rival, expectedHeadVersionId: secondVersion, clientId: "chrome-rival-adopt",
    }, ownerLogin.cookie)).status, 204);
    await send("Fetch.continueRequest", { requestId: pausedAdoption.requestId });
    await until('document.querySelector("dialog [role=alert]")?.textContent.includes("共同版本刚刚更新")', "stale adoption conflict shown");
    await screenshot("r2-adoption-conflict");
    await send("Fetch.disable"); intercept = null;
    await click("查看当前采用版本");
    await until('document.querySelector("dialog h3")?.textContent === "先采用的版本"', "current adopted version opens");
    await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: false });
    await until('document.querySelector("nav[aria-label=房间分区]") && document.querySelector(".studio-stage-actions")', "mobile owner room");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
    await click("候选方案");
    await until('document.querySelector(".candidate-list")?.textContent.includes("待审版本")', "mobile review queue");
    await click("待审版本");
    await until('Array.from(document.querySelectorAll("dialog button")).some(el => el.textContent === "替换为这个版本")', "mobile stale replacement action");
    await screenshot("r2-adoption-mobile");
    await click("替换为这个版本");
    await click("确认替换");
    await until('document.querySelector("dialog .work-dialog-meta__badge--adopted")', "explicit replacement is adopted");
    const workAfter = (await app.call(lineageRoom + "/works/" + reviewed, "GET", undefined, owner.cookie)).data;
    assert.equal(workAfter.headId, reviewed);
    report.checks.push({ label: "R2 adoption pins the reviewed head, displays real 409, and confirms stale replacement at 320px" });
    sessionId = ownerSession;
    await send("Page.navigate", { url: app.address + `/rooms/${shared.id}` });
    await until('document.querySelector(".composer__textarea")', "owner public composer");
    const editorSession = await openActor(editor);
    await until('document.querySelector(".composer__textarea")', "independent editor public composer");
    const before = upstream.requestCount;
    sessionId = ownerSession;
    await input("@CoCraft AI 甲想一起建造展厅"); await click("发送");
    const ownerRequest = await upstream.next();
    sessionId = editorSession;
    await input("@CoCraft AI 乙想一起布置展厅"); await click("发送");
    const editorRequest = await upstream.next();
    for (const [request, text] of [[ownerRequest,"甲的公共建议"], [editorRequest,"乙的公共建议"]]) {
      assert.doesNotMatch(JSON.stringify(request.body), /仅在工作区讨论的草稿|工作区的私人回复/);
      request.chunk({ reasoning_content: "PRIVATE-RAW-REASONING" });
      request.write(text);
    }
    for (const current of [ownerSession, editorSession]) {
      sessionId = current;
      await until('document.querySelectorAll(".ai-block:not(.ai-block--personal)[data-reply-state=generating]").length===2', "both concurrent Runs visible");
      const text = await evaluate('document.querySelector(".timeline").textContent');
      assert.match(text, /由 聊天验收 发起/); assert.match(text, /由 共创乙 发起/);
      assert.doesNotMatch(text, /PRIVATE-RAW-REASONING|仅在工作区讨论的草稿|工作区的私人回复/);
    }
    if (process.env.COCRAFT_TEST_M2_ROOM === "1") {
      sessionId = editorSession;
      await until('document.querySelector(".timeline")?.textContent.includes("甲的公共建议") && document.querySelector(".timeline")?.textContent.includes("乙的公共建议")',
        "both committed Run outputs are visible before finishing");
      // Reconnecting closes the current source. Hold its real replacement request at the network layer.
      let heldRoomRequest;
      intercept = async event => {
        const url = new URL(event.request.url);
        if (url.pathname === roomPath + "/events" && url.searchParams.get("cursor") === "room") {
          heldRoomRequest = event.requestId;
          return;
        }
        return send("Fetch.continueRequest", { requestId: event.requestId });
      };
      await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/rooms/*/events*" }] });
      await evaluate('window.dispatchEvent(new Event("online"))');
      for (let i = 0; !heldRoomRequest && i < 80; i++) await pause(50);
      assert.ok(heldRoomRequest, "member B's Room SSE was disconnected and pending reconnection");
      const chat = await app.call(roomPath + "/messages", "POST", { clientId: "chrome-offline-contribution", text: "乙断线期间甲补充的公共消息" }, owner.cookie);
      assert.equal(chat.status, 201);
      const version = await app.call(roomPath + "/works", "POST", { clientId: "chrome-offline-adopted", text: "# 展厅恢复验收\n\n断线后双方采用一致。" }, owner.cookie);
      assert.equal(version.status, 201, JSON.stringify(version.data));
      assert.equal((await app.call(roomPath + "/confirmations", "POST", { messageId: version.data.id, expectedHeadVersionId: null, clientId: "chrome-adopt-offline" }, owner.cookie)).status, 204);
      sessionId = ownerSession;
      await until('document.querySelector(".timeline")?.textContent.includes("乙断线期间甲补充的公共消息") && document.querySelector("#studio-stage")?.textContent.includes("断线后双方采用一致。")',
        "connected member sees contribution and adopted stage");
      sessionId = editorSession;
      assert.doesNotMatch(await evaluate('document.querySelector(".timeline").textContent'), /乙断线期间甲补充的公共消息/);
      await send("Fetch.continueRequest", { requestId: heldRoomRequest });
      await send("Fetch.disable"); intercept = null;
      await until('document.querySelector(".timeline")?.textContent.includes("乙断线期间甲补充的公共消息") && document.querySelector("#studio-stage")?.textContent.includes("断线后双方采用一致。")',
        "reconnected member replays contribution and adopted stage");
      const roomSnapshot = (await app.call(roomPath, "GET", undefined, editor.cookie)).data;
      assert.deepEqual(roomSnapshot.adoptedVersions, [{ rootId: version.data.id, versionId: version.data.id }]);
      assert.deepEqual(new Set(roomSnapshot.activeRuns.map(run => run.actorId)), new Set([owner.data.me.id, editor.data.me.id]));
      assert.equal((await evaluate('document.querySelector(".timeline").textContent')).split("乙断线期间甲补充的公共消息").length, 2);
      report.checks.push({ label: "M2 Room two active Runs survive B going offline, and both rooms converge on A's new contribution and adopted work" });

      // The next connection receives one repeated room ID and then a gap.
      let injectedRoomGap = false;
      const snapshotReads = `performance.getEntriesByType("resource").filter(e=>new URL(e.name).pathname===${JSON.stringify(roomPath)} && e.initiatorType==="fetch").length`;
      const beforeGap = await evaluate(snapshotReads);
      intercept = async event => {
        const url = new URL(event.request.url);
        if (injectedRoomGap || url.searchParams.get("cursor") !== "room") return send("Fetch.continueRequest", { requestId: event.requestId });
        const cursor = Number(url.searchParams.get("after"));
        const marker = { ...chat.data.message, text: "JOURNAL FRAME MUST NOT RENDER", rev: chat.data.message.rev + 1000 };
        const makeFrame = seq => `id: ${seq}\nevent: room-event\ndata: ${JSON.stringify({ seq, roomId: shared.id, message: marker })}\n\n`;
        injectedRoomGap = true;
        return send("Fetch.fulfillRequest", { requestId: event.requestId, responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/event-stream" }],
          body: Buffer.from(makeFrame(cursor) + makeFrame(cursor + 2)).toString("base64") });
      };
      await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/rooms/*/events*" }] });
      await evaluate('window.dispatchEvent(new Event("online"))');
      await until(`${snapshotReads}>${beforeGap}`,
        "room stream gap prompts full Room snapshot");
      assert.ok(injectedRoomGap, "Chrome subscribed with the independent Room cursor");
      await send("Fetch.disable"); intercept = null;
      await until('document.querySelector("#studio-stage")?.textContent.includes("断线后双方采用一致。")', "stage is restored after full sync");
      assert.doesNotMatch(await evaluate('document.querySelector(".timeline").textContent'), /JOURNAL FRAME MUST NOT RENDER/);
      report.checks.push({ label: "M2 Room duplicate and gap frames are ignored and a fresh authorized snapshot restores the stage" });
    }
    ownerRequest.done("stop", { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 });
    editorRequest.done("stop", { prompt_tokens: 11, completion_tokens: 8, total_tokens: 19 });
    await pause(500);
    const publicFinals = (await app.call(roomPath, "GET", undefined, owner.cookie)).data.messages.filter(m => m.kind === "ai");
    assert.ok(publicFinals.every(m => m.status === "done"), JSON.stringify(publicFinals.map(m=>({status:m.status,error:m.error}))));
    for (const [current,label] of [[ownerSession,"owner"],[editorSession,"editor"]]) {
      sessionId = current;
      await until('document.querySelectorAll(".ai-block:not(.ai-block--personal)[data-reply-state=completed]").length===2', "both members receive both terminal replies");
      const text = await evaluate('document.querySelector(".timeline").textContent');
      assert.match(text, /甲的公共建议/); assert.match(text, /乙的公共建议/);
      assert.doesNotMatch(text, /PRIVATE-RAW-REASONING|仅在工作区讨论的草稿|工作区的私人回复/);
      await screenshot(`shared-${label}-two-completed`);
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: false });
    await until('document.querySelectorAll(".ai-block:not(.ai-block--personal)[data-reply-state=completed]").length===2', "shared replies after narrow shell change");
    await until(`document.querySelector('.studio-tabs button[aria-controls="studio-chat"]')?.getClientRects().length`, "mobile room tabs mounted");
    await click("房间聊天");
    await until('document.querySelector("#studio-chat:not([hidden]) .composer__textarea")', "narrow public chat tab is visible");
    await checkLayout("320 public attribution and reply state"); await screenshot("shared-narrow-attribution");
    sessionId = await openActor(outsider);
    await until('document.readyState==="complete"', "outsider page loaded");
    const denied = await evaluate(`Promise.all([${JSON.stringify(roomPath)},${JSON.stringify(roomPath+"/events?after=0")}].map(async path=>{const response=await fetch(path);return {status:response.status,body:await response.text()}}))`);
    assert.ok(denied.every(response => response.status === 403), "outsider HTTP and SSE are forbidden");
    assert.doesNotMatch(JSON.stringify(denied), /甲的公共建议|乙的公共建议|私人回复/);
    await pause(250);
    assert.equal(upstream.requestCount, before + 2, "AI replies never trigger another execution");
    app.withDatabase(db => {
      const runs = db.prepare("SELECT data FROM agent_runs WHERE json_extract(data,'$.input.scope.roomId')=? ORDER BY created_at").all(shared.id).map(row => JSON.parse(row.data));
      assert.equal(runs.length,2);
      assert.deepEqual(new Set(runs.map(run=>run.actorId)),new Set([owner.data.me.id,editor.data.me.id]));
      for (const run of runs) {
        assert.equal(run.input.scope.sessionId,shared.id);
        assert.equal(run.input.scope.visibility,"room");
        assert.ok(Number.isInteger(run.input.scope.roomContextRevision) && run.input.scope.roomContextRevision>0);
      }
    });
    report.checks.push({ label: "two isolated logged-in Chrome contexts concurrently initiate, stream and receive correctly attributed public Runs; third account denied HTTP/SSE; private workspace and raw reasoning absent; exactly two model calls" });
    if (process.env.COCRAFT_TEST_M2_UI === "1") {
      const m2Chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
      const chatUrl = `/chats/${m2Chat}`;
      sessionId = ownerSession;
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await send("Page.navigate", { url: app.address + chatUrl });
      await until('document.querySelector(".composer__textarea")', "M2 personal composer");
      const priorRequests = upstream.requestCount;
      await input("原始问题"); await click("发送");
      const active = await upstream.next();
      active.write("持久前缀。");
      await until('document.querySelector(".timeline")?.textContent.includes("持久前缀。")', "stored prefix");
      await input("排队问题"); await click("发送");
      await until('document.querySelector(".run-tasks > summary")?.textContent.includes("2")', "two active tasks");
      await evaluate('document.querySelector(".run-tasks summary").click()');
      await until('document.querySelector(".run-tasks")?.textContent.includes("排队中")', "queued task status rendered");
      await checkLayout("M2 1440 queued generation"); await screenshot("m2-desktop-queued");
      assert.equal(upstream.requestCount, priorRequests + 1, "queued message cannot enter the current model request");
      assert.doesNotMatch(JSON.stringify(active.body), /排队问题/);

      let injected = false;
      let runPath;
      let disconnectedAt;
      let replayRequest;
      let replayHeader;
      intercept = async event => {
        const url = new URL(event.request.url);
        const after = Number(url.searchParams.get("after"));
        const runId = url.pathname.split("/").at(-2);
        runPath = `/api/agent/runs/${runId}`;
        let frame;
        if (!injected) {
          injected = true;
          frame = { runId, seq: after + 2, type: "message.delta", payload: { text: "GAP MUST NOT RENDER" } };
        } else if (!disconnectedAt) {
          // Forward one real frame and close the response so native EventSource must reconnect.
          const live = await app.events(url.pathname + url.search, owner.cookie);
          await live.next();
          active.write("重连前帧。");
          try { frame = (await live.next()).data; }
          finally { await live.close(); }
          assert.equal(frame.seq, after + 1);
          disconnectedAt = frame.seq;
        } else {
          replayRequest = event.networkId;
          replayHeader = Object.entries(event.request.headers)
            .find(([key]) => key.toLowerCase() === "last-event-id")?.[1];
          return send("Fetch.continueRequest", { requestId: event.requestId });
        }
        return send("Fetch.fulfillRequest", { requestId: event.requestId, responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/event-stream" }],
          body: Buffer.from(`retry: 1000\n\nid: ${frame.seq}\nevent: run-event\ndata: ${JSON.stringify(frame)}\n\n`).toString("base64") });
      };
      await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/agent/runs/*/events*" }] });
      await send("Page.reload");
      await until('document.querySelector(".timeline")?.textContent.includes("持久前缀。")', "active text restored after reload");
      for (let i = 0; !injected && i < 70; i++) await pause(50);
      assert.ok(injected, "browser subscribes to the Run stream after refresh");
      await until(`performance.getEntriesByType("resource").some(e=>new URL(e.name).pathname===${JSON.stringify(runPath)}&&e.initiatorType==="fetch")`,
        "gap triggers authenticated Run snapshot");
      await until('document.querySelector(".timeline")?.textContent.includes("重连前帧。")', "real frame reached the browser before reconnect");
      for (let i = 0; !replayHeader && i < 120; i++) {
        await pause(50);
        replayHeader = eventSourceHeaders.get(replayRequest);
      }
      assert.ok(disconnectedAt, "test disconnected immediately after a real committed frame");
      assert.ok(replayRequest, "native EventSource starts a new request after the stream ends");
      assert.equal(replayHeader, String(disconnectedAt), "native EventSource reconnects with last committed event ID");
      await send("Fetch.disable"); intercept = null;
      assert.doesNotMatch(await evaluate('document.querySelector(".timeline").textContent'), /GAP MUST NOT RENDER/);
      const device = await app.call("/api/session", "POST", { nickname: "聊天验收", password });
      assert.equal(device.status, 200);
      assert.notEqual(device.cookie, owner.cookie);
      const deviceSession = await openActor(device, chatUrl);
      await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: false });
      await until('document.querySelector(".timeline")?.textContent.includes("持久前缀。") && document.querySelector(".run-tasks > summary")?.textContent.includes("2")',
        "separate session restores both saved text and queue");
      await evaluate('document.querySelector(".run-tasks summary").click()');
      await checkLayout("M2 320 queued generation"); await screenshot("m2-narrow-queued");
      await click("取消排队 2");
      await until(state("stopped"), "second session sees cancellation projection");
      sessionId = ownerSession;
      await until(state("stopped"), "original session sees cancellation");
      active.write("继续一段。"); active.done();
      for (const current of [ownerSession, deviceSession]) {
        sessionId = current;
        await until('document.querySelector(".ai-block[data-reply-state=completed]")?.textContent.includes("继续一段。")', "both browsers see replay continue");
        const timeline = await evaluate('document.querySelector(".timeline").textContent');
        for (const text of ["持久前缀。", "重连前帧。", "继续一段。", "原始问题", "排队问题"]) assert.equal(timeline.split(text).length, 2, text);
      }
      assert.equal(upstream.requestCount, priorRequests + 1, "reload, gap recovery, cross-session restore and cancellation add zero model calls");
      report.checks.push({ label: "M2 active reload, native Last-Event-ID reconnect, client gap re-sync, cross-session restoration and queued cancellation without duplicate bubbles or model execution" });

      sessionId = ownerSession;
      await click("修改问题");
      await evaluate(`(() => {const el=document.querySelector('.question-actions textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'修改后的问题');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await click("保存并重新生成");
      const edited = await upstream.next();
      assert.doesNotMatch(JSON.stringify(edited.body), /原始问题|持久前缀|排队问题/);
      edited.write("新分支回答。"); edited.done();
      await until('document.querySelector(".ai-block[data-reply-state=completed]")?.textContent.includes("新分支回答。")', "edited branch completes");
      await until('Array.from(document.querySelectorAll("button")).some(el=>el.getAttribute("aria-label")==="上一个问题版本" && !el.disabled)', "question branch picker");
      assert.doesNotMatch(await evaluate('document.querySelector(".timeline").textContent'), /原始问题|排队问题/);
      await checkLayout("M2 1440 question branch"); await screenshot("m2-desktop-question-branch");
      await click("上一个问题版本");
      await until('document.querySelector(".timeline")?.textContent.includes("原始问题") && document.querySelector(".timeline")?.textContent.includes("排队问题")',
        "original question and all continuation restored");
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 700, deviceScaleFactor: 1, mobile: false });
      await until(`document.querySelector('button[aria-label="下一个问题版本"]:not(:disabled)')`, "question branches remain after responsive shell change");
      await click("下一个问题版本");
      await until('document.querySelector(".timeline")?.textContent.includes("新分支回答。")', "edited question restored on mobile");
      await checkLayout("M2 390 question branch"); await screenshot("m2-narrow-question-branch");
      assert.equal(upstream.requestCount, priorRequests + 2, "selecting branches adds zero model calls");
      report.checks.push({ label: "M2 editing creates a separate question branch; both histories restore without a new gateway call" });
    }
    if (process.env.COCRAFT_TEST_M2_ROOM === "1") {
      const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
      const chatUrl = `/chats/${chat}`;
      const firstClient = await openActor(owner, chatUrl);
      await until('document.querySelector(".composer__textarea")', "isolated G2 browser context");
      const beforeClose = upstream.requestCount;
      await input("关闭浏览器仍可继续"); await click("发送");
      const inFlight = await upstream.next();
      inFlight.write("关闭前。");
      await until('document.querySelector(".timeline")?.textContent.includes("关闭前。")', "committed before the browser closes");
      await send("Target.disposeBrowserContext", { browserContextId: contexts.get(firstClient) }, null);
      inFlight.write("关闭后完成。"); inFlight.done();
      sessionId = await openActor(owner, chatUrl);
      await until('document.querySelector(".ai-block[data-reply-state=completed]")?.textContent.includes("关闭前。关闭后完成。")',
        "fresh browser context restores the completed Run");
      assert.equal(upstream.requestCount, beforeClose + 1);
      report.checks.push({ label: "G2 isolated browser context closes completely during generation, and reopening restores the completed reply without executing again" });

      sessionId = ownerSession;
      assert.equal((await app.call(roomPath + "/members/" + editor.data.me.id, "DELETE", {}, owner.cookie)).status, 204);
      sessionId = editorSession;
      await until('document.body.textContent.includes("移出")', "removed browser is sent a revocation");
      assert.doesNotMatch(await evaluate('document.body.textContent'), /甲的公共建议|断线后双方采用一致。/);
      const rejectedRead = await evaluate(`fetch(${JSON.stringify(roomPath)}).then(r=>r.status)`);
      assert.equal(rejectedRead, 403);
      report.checks.push({ label: "M2 browser clears previously displayed Room content after membership revocation, and subsequent reads are denied" });
    }
    if (m3) {
      const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
      sessionId = await openActor(owner, `/chats/${chat}`);
      const resize = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await resize(1440, 900);
      await until('document.querySelector(".composer__textarea")', "M3 personal composer");
      for (const [button, value] of [["拒绝", "approval_denied"], ["批准读取", "UI_APPROVAL_PRIVATE_FIXTURE"]]) {
        await input(`请读取受控资料，准备${button}`); await click("发送");
        const first = await upstream.next();
        first.tools(["review_private_material", { purpose: "提供资料摘要" }]);
        await until('document.querySelector(".run-wait button")', "approval request");
        const requests = upstream.requestCount;
        await send("Page.reload");
        await until('document.querySelector(".run-wait button")', "approval restored after reload");
        if (button === "批准读取") {
          const otherChat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
          await send("Page.navigate", { url: app.address + "/chats/" + otherChat });
          await until(`location.pathname.endsWith(${JSON.stringify(otherChat)}) && document.querySelector(".composer__textarea")`, "other Agent thread");
          assert.equal(await evaluate('document.querySelector(".run-wait") === null'), true);
          await send("Page.navigate", { url: app.address + "/chats/" + chat });
          await until('document.querySelector(".run-wait button")', "original approval restored after leaving the thread");
        }
        assert.equal(upstream.requestCount, requests);
        assert.equal(await evaluate('document.querySelector(".run-wait details").open'), false);
        assert.match(await evaluate('document.querySelector(".run-wait").textContent'), /费用|计费/);
        if (button === "批准读取") {
          await checkLayout("M3 1440 approval"); await screenshot("m3-desktop-approval");
          await resize(320, 720);
          await until('innerWidth === 320 && document.querySelector(".run-wait")?.getBoundingClientRect().right <= 320',
            "M3 narrow viewport and card layout");
          await screenshot("m3-narrow-approval"); await checkLayout("M3 320 approval");
        }
        await click(button);
        const resumed = await upstream.next();
        assert.ok(resumed.body.messages.find(item => item.role === "tool").content.includes(value));
        resumed.write(`已处理${button}。`); resumed.done();
        await until(`!document.querySelector(".run-wait") && document.querySelector(".timeline")?.textContent.includes(${JSON.stringify(`已处理${button}。`)})`,
          "approval handled on the original Run");
      }
      report.checks.push({ label: "M3 approval survives refresh and reopening its own thread, then resumes the original Run" });
      await input("请整理纪要"); await click("发送");
      const first = await upstream.next();
      first.tools(["request_input", { question: "请确认纪要的用途", fields: [
        { key: "audience", label: "读者", type: "choice", options: ["团队", "公开"] },
        { key: "title", label: "标题", type: "text" },
        { key: "citations", label: "包含引用", type: "boolean" },
      ] }]);
      await until('document.querySelector(".run-wait form")', "structured request");
      await send("Page.reload");
      await until('document.querySelector(".run-wait form")', "structured request restored after reload");
      assert.equal(await evaluate('document.querySelector(".run-wait form").checkValidity()'), false);
      await checkLayout("M3 320 input"); await screenshot("m3-narrow-input");
      await evaluate('document.querySelector(".run-wait summary, .run-wait select").focus()');
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      assert.equal(await evaluate('document.activeElement.name'), "title");
      await evaluate(`(() => { const form = document.querySelector(".run-wait form"); form.elements.audience.value = "团队";
        form.elements.title.value = "纪要"; form.elements.citations.value = "false"; })()`);
      await click("提交并继续");
      const answered = await upstream.next();
      assert.deepEqual(JSON.parse(answered.body.messages.find(item => item.role === "tool").content),
        { audience: "团队", title: "纪要", citations: false });
      answered.write("纪要已完成。"); answered.done();
      await until('!document.querySelector(".run-wait") && document.querySelector(".timeline")?.textContent.includes("纪要已完成。")',
        "structured response finishes the original Run");
      report.checks.push({ label: "M3 structured form survives refresh, supports keyboard movement, and submits typed fields" });

      await send("Page.navigate", { url: app.address + "/settings" });
      await until('document.querySelector("#choose-mcp")', "Hosted 1 settings tabs");
      await click("技能");
      await until('document.querySelector("#settings-skills input[type=file]")', "skill package form");
      const skillFile = join(output, "m3-browser-SKILL.md");
      await writeFile(skillFile, "---\nname: browser-skill\ndescription: 用于验收的文档技能\nmetadata:\n  display-name: 浏览器技能\n  version: '1.0'\n---\n只总结已验证的验收结果。\n");
      const { root } = await send("DOM.getDocument");
      const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "input[name=document]" });
      await send("DOM.setFileInputFiles", { nodeId, files: [skillFile] });
      await click("安装技能");
      await until('document.querySelector("button") && Array.from(document.querySelectorAll("#settings-skills .settings-list strong")).some(el => el.textContent === "浏览器技能")',
        "skill package installed in browser");
      const settingsFit = 'document.querySelector(".settings-inner").getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth';
      await until(settingsFit, "M3 Skill management 320 layout");
      await screenshot("m3-narrow-skill-settings");
      await click("停用");
      await until('Array.from(document.querySelectorAll("#settings-skills button")).some(button => button.textContent === "启用")',
        "managed package disabled");
      await click("启用");
      await until('Array.from(document.querySelectorAll("#settings-skills button")).some(button => button.textContent === "停用")',
        "managed package enabled again");
      await click("卸载"); await click("确认卸载");
      await until('!Array.from(document.querySelectorAll("#settings-skills .settings-list strong")).some(el => el.textContent === "浏览器技能")',
        "managed skill uninstalled");
      report.checks.push({ label: "M3 skill settings imports a local document, disables, enables and uninstalls it at 320px" });

      await click("全部设置"); await until('document.querySelector("#choose-mcp")', "settings directory"); await click("外部工具连接");
      await until('document.querySelector("#settings-mcp input[name=endpoint]")', "MCP settings form");
      const enterEndpoint = 'document.querySelector("#settings-mcp input[name=endpoint]").value = "https://localhost/mcp"';
      await evaluate(enterEndpoint);
      await click("保存连接");
      await until('document.querySelector("#settings-mcp [role=alert]")?.textContent.includes("未获部署允许")',
        "MCP settings shows a blocked destination");
      await until(settingsFit, "M3 MCP settings 320 layout");
      await screenshot("m3-narrow-mcp-settings");
      await resize(1440, 900);
      await until(`innerWidth === 1440 && (${settingsFit})`, "M3 MCP settings desktop layout");
      await screenshot("m3-desktop-mcp-settings");
      report.checks.push({ label: "M3 MCP settings reports rejection of an unapproved path and fits desktop and 320px" });
    }
  }
  if (m4) {
    const changeViewport = (width, height) => send("Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: 1, mobile: false });
    const setTextarea = (selector, value) => evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
    await changeViewport(320, 720);
    await send("Page.navigate", { url: app.address + "/settings" });
    await until('document.querySelector("#choose-agents")', "M4 Agent settings nav");
    await click("个人助手");
    await until('document.querySelector("#settings-agents textarea")', "M4 Agent settings form");
    await setTextarea("#settings-agents textarea", "测试范围内按固定指令回答");
    await click("保存");
    await until('document.querySelector("#settings-agents [role=status]")?.textContent === "已保存"', "M4 settings persisted");
    const fit = 'document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth';
    await until(fit, "M4 Agent 320px");
    await screenshot("m4-narrow-agent-settings");
    await changeViewport(1440, 900);
    await until(`innerWidth === 1440 && (${fit})`, "M4 Agent desktop");
    await pause(150);
    await until('document.querySelector("#settings-agents textarea")?.value.includes("测试范围内按固定指令回答")',
      "M4 Agent settings persisted across desktop remount");
    await screenshot("m4-desktop-agent-settings");
    report.checks.push({ label: "M4 Agent settings save and fit desktop and 320px" });

    await click("全部设置"); await until('document.querySelector("#choose-room-agent")', "settings directory"); await click("房间 AI");
    await until('document.querySelector("#settings-room-agent details summary")', "M4 Room Agent advanced settings");
    await evaluate('document.querySelector("#settings-room-agent details summary").click()');
    await until('document.querySelector("#agent-context-window").getClientRects().length', "M4 Room capability controls");
    await changeViewport(320, 720);
    await until(`innerWidth === 320 && (${fit})`, "M4 Room Agent settings 320px");
    await pause(150);
    await until('document.querySelector("#settings-room-agent details summary").getClientRects().length', "M4 Room settings after resize");
    await evaluate(`(() => {
      const summary = document.querySelector("#settings-room-agent details summary");
      if (!summary.parentElement.open) summary.click();
    })()`);
    const roomWindow = 'document.querySelector("#agent-context-window")';
    await until(`${roomWindow}.getClientRects().length && ${roomWindow}.getBoundingClientRect().right <= innerWidth`,
      "M4 Room context window remains visible and inside viewport");
    await screenshot("m4-narrow-room-agent-settings");
    report.checks.push({ label: "M4 Room Agent context window and capability settings fit 320px" });

    await send("Page.navigate", { url: app.address + `/chats/${chat.id}` });
    const taskMemory = 'Array.from(document.querySelectorAll("summary")).find(el => el.textContent === "任务记忆")';
    await until(taskMemory, "M4 task memory control");
    await evaluate(`${taskMemory}.click()`);
    await until('document.querySelector("details[open] textarea")', "M4 task memory loads");
    await setTextarea("details[open] textarea", "固定原目标。".repeat(100));
    await evaluate('document.querySelector("details[open] input[type=checkbox]").click()');
    await click("保存");
    await until('document.querySelector("details[open] [role=status]")?.textContent === "已保存"', "M4 task memory saved");
    await changeViewport(320, 720);
    await until(`innerWidth === 320 && (${fit})`, "M4 long task memory 320px");
    await until(taskMemory, "M4 task memory narrow viewport");
    await evaluate(`(() => { const summary = ${taskMemory}; if (!summary.parentElement.open) summary.click(); })()`);
    await until('document.querySelector("details[open] textarea")?.value.includes("固定原目标")' +
      ' && Array.from(document.querySelectorAll("details[open] button")).some(button => button.textContent === "清空" && !button.disabled)',
      "M4 long memory loads after viewport change");
    await screenshot("m4-narrow-task-memory");
    await click("清空");
    await until('document.querySelector("details[open] [role=status]")?.textContent === "已清空"', "M4 task memory cleared");
    report.checks.push({ label: "M4 task memory save and clear, long text fits 320px" });

    await send("Page.navigate", { url: app.address + `/rooms/${shared.id}` });
    await until('document.querySelector(".studio-more summary")', "M4 Room progress action");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("大家做了什么");
    await until('document.querySelector("dialog[aria-label=房间进展]") && !document.querySelector("dialog[aria-label=房间进展] .loading-line")',
      "M4 Room progress loads");
    assert.ok(await evaluate('document.querySelector("dialog[aria-label=房间进展]").getBoundingClientRect().right <= innerWidth + 1'));
    await screenshot("m4-narrow-room-progress");
    report.checks.push({ label: "M4 authorized Room progress dialog fits 320px" });
  }
  if (m5) {
    const resize = (width, height) => send("Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: 1, mobile: false });
    await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
    await resize(1440, 900);
    await send("Page.navigate", { url: app.address + "/" });
    await until('Array.from(document.querySelectorAll(".home button")).some(el => el.textContent === "创建造物间")', "M5 create room entry");
    await click("创建造物间");
    await until('document.querySelector(".home-dialog__form textarea")', "M5 optional goal");
    await fill(".home-dialog__form input", "城市导览验收");
    await fill(".home-dialog__form textarea", "制作一份能在手机上浏览的城市导览");
    await click("创建");
    await until('location.pathname.startsWith("/rooms/") && document.querySelector(".studio-goal .room-goal-text")?.textContent.includes("城市导览")',
      "M5 goal appears on room entry");
    const roomPath = "/api" + await evaluate("location.pathname");
    assert.equal((await app.call(roomPath + "/workbench", "POST", {}, owner.cookie)).status, 200);
    const work = await app.call(roomPath + "/works", "POST", { clientId: "ui-m5-guide-work", text: "# 导览初版\n\n从老城入口出发。" }, owner.cookie);
    assert.equal(work.status, 201);
    assert.equal((await app.call(roomPath + "/confirmations", "POST", { messageId: work.data.id, expectedHeadVersionId: null, clientId: "chrome-m5-adopt-root" }, owner.cookie)).status, 204);
    await until('document.querySelector("#studio-stage")?.textContent.includes("导览初版")', "M5 adopted work in the same room");
    await screenshot("m5-desktop-room-goal");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("编辑共同目标");
    const goalField = 'dialog[aria-label="共同目标"] textarea';
    await until(`document.querySelector(${JSON.stringify(goalField)})?.value.includes("城市导览")`, "M5 editor loads saved goal");
    const longGoal = "保留旧城入口与路线说明。".repeat(29);
    await fill(goalField, longGoal);
    const oldGoal = (await app.call(roomPath + "/goal", "GET", undefined, owner.cookie)).data.goal;
    assert.equal((await app.call(roomPath + "/goal", "PATCH", { text: "补上步行路线", expectedRevision: oldGoal.revision }, owner.cookie)).status, 200);
    await click("保存目标");
    await until('document.querySelector("dialog[aria-label=共同目标] [role=alert]")?.textContent.includes("共同目标已更新")',
      "M5 concurrent save reports conflict in the editor");
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(goalField)}).value`), longGoal);
    await click("看过了，保留我的修改");
    await click("保存目标");
    await until('document.querySelector("dialog[aria-label=共同目标] [role=status]")?.textContent === "已保存"', "M5 explicit conflict resolution");
    await click("关闭");
    await until('!document.querySelector("dialog[aria-label=共同目标]") && document.querySelector(".studio-goal .room-goal-text")?.textContent.includes("保留旧城入口")',
      "M5 long goal updates stage");

    const candidate = text => app.call(roomPath + "/works", "POST", { clientId: "ui-m5-" + Buffer.from(text).toString("hex").slice(0, 24),
      text: "# 导览初版\n\n" + text, baseId: work.data.id }, owner.cookie);
    const parallel = await candidate("加入夜间路线。");
    assert.equal((await candidate("加入亲子路线。")).status, 201);
    await until('document.querySelector("[aria-label=\'看看待采用版本 导览初版\']")', "M5 pending candidate on stage");
    await evaluate('document.querySelector("[aria-label=\'看看待采用版本 导览初版\']").click()');
    await until('document.querySelector("dialog[aria-label=作品版本]")?.textContent.includes("亲子路线")', "M5 candidate dialog");
    assert.equal((await app.call(roomPath + "/confirmations", "POST", { messageId: parallel.data.id, expectedHeadVersionId: work.data.id, clientId: "chrome-m5-adopt-parallel" },
      owner.cookie)).status, 204);
    await click("用这个版本");
    await until('document.querySelector("dialog[aria-label=作品版本] [role=alert]")?.textContent.includes("共同版本刚刚更新")',
      "M5 concurrent adoption reported in dialog");
    await until('Array.from(document.querySelectorAll("dialog[aria-label=作品版本] button")).some(el => el.textContent === "替换为这个版本")',
      "M5 dialog offers explicit replacement after head moved");
    await click("替换为这个版本");
    await until('document.querySelector("[aria-label=确认替换共同版本]")', "M5 replacement confirmation");
    await screenshot("m5-desktop-replace-confirm");
    await click("确认替换");
    await until('document.querySelector("dialog[aria-label=作品版本] .work-dialog-meta__badge--adopted")', "M5 replaced head adopted");
    await click("关闭");
    await until('document.querySelector("#studio-stage")?.textContent.includes("亲子路线")', "M5 stage shows replaced head");
    report.checks.push({ label: "M5 concurrent adoption keeps the candidate and requires explicit replacement" });

    await resize(320, 720);
    await until('innerWidth === 320 && document.querySelector(".studio-goal .room-goal-text")?.getClientRects().length', "M5 narrow stage");
    await pause(150);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot("m5-narrow-room-goal");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("编辑共同目标");
    await until('document.querySelector("dialog[aria-label=共同目标] summary")', "M5 history available in narrow goal editor");
    await evaluate('document.querySelector("dialog[aria-label=共同目标] summary").click()');
    await until('document.querySelector(".room-goal-history")?.textContent.includes("补上步行路线")', "M5 prior revisions visible");
    assert.ok(await evaluate('document.querySelector("dialog[aria-label=共同目标]").getBoundingClientRect().right <= innerWidth + 1'));
    await screenshot("m5-narrow-goal-history");
    report.checks.push({ label: "M5 room creation, goal conflict and saved revision history on desktop and 320px" });

    await click("关闭");
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("协作任务");
    const taskForm = 'dialog[aria-label="任务"] .room-task-form';
    await until(`document.querySelector(${JSON.stringify(taskForm)})`, "M5 task form");
    const taskTitle = "确认导览开放时间";
    await fill(taskForm + " input[type=text], " + taskForm + " input:not([type])", taskTitle);
    await click("创建任务");
    await until(`document.querySelector(".room-task__title")?.textContent === ${JSON.stringify(taskTitle)}`, "M5 task created");
    await click("我来做");
    await until('document.querySelector(".room-task .work-dialog-meta")?.textContent.includes("进行中")', "M5 claim task");
    await click("请大家看看");
    await until('document.querySelector(".room-task .work-dialog-meta")?.textContent.includes("待反馈")', "M5 task awaits feedback");
    assert.ok(await evaluate('document.querySelector("dialog[aria-label=任务]").getBoundingClientRect().right <= innerWidth + 1'));
    await screenshot("m5-narrow-open-task");
    await click("关闭");
    await evaluate('document.querySelector("button[aria-label=\'查看作品版本 导览初版\']").click()');
    await until('document.querySelector("dialog[aria-label=作品版本]")?.textContent.includes("亲子路线")', "M5 continue from adopted version");
    await click("试一个新方案");
    const creationForm = 'dialog[aria-label="发起共创"]';
    await until(`document.querySelector(${JSON.stringify(creationForm + " select")})?.selectedOptions[0]?.textContent.includes("导览初版")`,
      "M5 version is preselected");
    await fill(creationForm + " label:nth-child(2) select", "manual");
    await fill(creationForm + " textarea", "# 导览初版\n\n亲子路线和夜间开放时间。");
    await click("贡献到房间");
    await until('document.querySelector("dialog[aria-label=作品版本]")?.textContent.includes("夜间开放时间。")',
      "M5 explicit manual publication");
    await fill('section[aria-label="版本反馈"] textarea', "周末还需要验证一次。");
    await click("发送反馈");
    await until('document.querySelector("section[aria-label=版本反馈]")?.textContent.includes("周末还需要验证一次。")',
      "M5 feedback attached to exact version");
    const workflowSansOverflow = 'document.documentElement.scrollWidth <= innerWidth && document.querySelector("dialog[aria-label=作品版本]").getBoundingClientRect().right <= innerWidth + 1';
    assert.ok(await evaluate(workflowSansOverflow));
    await screenshot("m5-narrow-version-feedback");
    await click("对比版本");
    await until('document.querySelector("section[aria-label=\'作品版本对比\'] [role=status]")?.textContent.includes("变更")',
      "M5 text versions compare");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await click("返回预览");
    await click("收藏候选");
    await until('Array.from(document.querySelectorAll("dialog[aria-label=作品版本] button")).some(el => el.textContent.trim() === "取消收藏")',
      "M5 candidate favorite saved in this account and Room");
    report.checks.push({ label: "M5 text diff and account-scoped candidate favorite work in the narrow version view" });
    await click("在聊天里请 AI 看这版");
    await until('document.querySelector("#studio-chat .composer__notice")?.textContent.includes("请 CoCraft AI 参考")', "M5 selected version in Composer");
    await fill("#studio-chat .composer__textarea", "核对夜间开放时间");
    await evaluate(`(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      canvas.getContext("2d").fillRect(0, 0, 64, 64);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], "route.png", { type: "image/png" }));
      const upload = document.querySelector("#studio-chat input[type=file]");
      upload.files = transfer.files;
      upload.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await until('document.querySelector("#studio-chat .composer-thumb:not(.is-busy):not(.is-error)")', "M5 attached image uploaded");
    await screenshot("m5-narrow-reference-composer");
    await until('document.querySelector("#studio-chat .composer__send:not(:disabled)")', "send enabled");
    await evaluate('document.querySelector("#studio-chat .composer__send").click()');
    const review = await upstream.next();
    assert.match(JSON.stringify(review.body.messages), /亲子路线和夜间开放时间/);
    assert.match(JSON.stringify(review.body.messages), /data:image\//);
    if (m5Creation) {
      assert.ok(review.body.tools.some(tool => tool.function.name === "suggest_room_operation"));
      review.tools(["suggest_room_operation", { kind: "generate", text: "起草换季开放时段表" }]);
      const reply = await upstream.next();
      reply.write("可以另做一份时段表。"); reply.done();
      await until('document.querySelector("#studio-chat .ai-proposal")?.textContent.includes("起草换季开放时段表")',
        "M5 structured proposal appears before any work is generated");
      await screenshot("m5-narrow-structured-room-proposal");
      const beforeApproval = await app.call(roomPath + "/operations", "GET", undefined, owner.cookie);
      assert.ok(!beforeApproval.data.operations.some(item => item.text === "起草换季开放时段表"));
      await click("确认执行");
      const creation = await upstream.next();
      assert.match(JSON.stringify(creation.body.messages), /起草换季开放时段表/);
      creation.write("# 换季开放时段表\n\n早班九点开放。"); creation.done();
      await until('document.querySelector("#studio-chat .ai-proposal")?.textContent.includes("已由")',
        "M5 existing proposal card records the member’s approval");
      const result = await app.call(roomPath + "/operations", "GET", undefined, owner.cookie);
      assert.ok(result.data.operations.some(item => item.text === "起草换季开放时段表"));
    } else {
      review.write("建议补充换季时段。"); review.done();
    }
    await until('document.querySelector("#studio-chat")?.textContent.includes("查看引用的作品版本")',
      "M5 sent chat message links to the exact version");
    report.checks.push({ label: "M5 Composer uploads a reference image and sends an explicit Room Run using the chosen version" });
    await resize(1440, 900);
    await until('document.querySelector(".shell-desktop .studio-goal button")?.getClientRects().length', "M5 desktop stage restored");
    if (m5Creation) {
      await until('document.querySelector("#studio-stage")?.textContent.includes("换季开放时段表")',
        "M5 approved creation arrives as a candidate");
      assert.ok(await evaluate('document.querySelector(".studio-work__stamp")?.textContent.includes("当前采用")'));
      await screenshot("m5-desktop-structured-room-candidate");
      report.checks.push({ label: "M5 structured Room suggestion waits for confirmation and publishes only a candidate" });
    }
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("大家做了什么");
    await until('document.querySelector("dialog[aria-label=房间进展]")?.textContent.includes("周末还需要验证一次。")',
      "M5 recent activity in room progress");
    assert.ok(await evaluate(`document.querySelector("dialog[aria-label=房间进展]").textContent.includes(${JSON.stringify(taskTitle)})`));
    await screenshot("m5-desktop-contributions");
    await click("关闭");
    report.checks.push({ label: "M5 task claim and feedback status, fixed-version manual contribution, version feedback and room progress at desktop and 320px" });

    await resize(1440, 900);

    await send("Page.navigate", { url: app.address + "/" });
    await until('document.querySelector(".home a[href*=\'task=\']")', "M5 home lists the member's task");
    await screenshot("m5-desktop-home");
    await evaluate('document.querySelector(".home a[href*=\'task=\']").click()');
    await until(`document.querySelector(".room-task__title")?.textContent === ${JSON.stringify(taskTitle)}`, "M5 home deep link opens task");
    await send("Page.navigate", { url: app.address + "/" });
    await resize(320, 720);
    await until('document.querySelector(".mobile-rooms-page .home a[href*=\'task=\']")', "M5 mobile home");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot("m5-narrow-home");
    await click("加入房间");
    const joinInvite = await createInvite(app, roomPath, owner);
    await fill(".home-dialog__form input", joinInvite.path);
    await click("打开邀请");
    await until('location.pathname.startsWith("/invite/")', "M5 existing invitation flow opens");
    report.checks.push({ label: "M5 home shows participating tasks, opens their details and opens a real invitation on desktop and 320px" });

    await send("Page.navigate", { url: app.address + "/" });
    await click("创建造物间");
    await click("一起做网站");
    await until('document.querySelector(".home-dialog__form textarea")?.value.includes("活动网站")', "M5 selected room example fills in the goal");
    assert.equal(await evaluate('document.querySelector(".home-dialog__form input").value'), "一起做网站");
    await click("取消");
    const callsBeforeStarter = upstream.requestCount;
    await click("起草一份文档");
    await until('document.querySelector("#home-idea")?.value.includes("Markdown 活动方案")', "M5 personal starter fills Composer");
    assert.equal(upstream.requestCount, callsBeforeStarter, "Opening a starter does not submit the prompt");
    report.checks.push({ label: "M5 a room example pre-fills its goal and a personal starter opens an editable prompt" });

    const viewer = await register(app, await createInvite(app, roomPath, owner, "viewer"), "共同目标访客");
    const cookieOffset = viewer.cookie.indexOf("=");
    await send("Network.setCookie", { name: viewer.cookie.slice(0, cookieOffset), value: viewer.cookie.slice(cookieOffset + 1), url: app.address });
    await send("Page.navigate", { url: app.address + roomPath.slice(4) });
    await until('Array.from(document.querySelectorAll(".studio-more [role=menuitem]")).some(el => el.textContent === "目标记录")', "M5 viewer goal history");
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".studio-more [role=menuitem]")).some(el => el.textContent === "编辑共同目标")'), false);
    await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("目标记录");
    await until('document.querySelector("dialog[aria-label=共同目标] .room-goal-text")?.textContent.includes("保留旧城入口")', "M5 viewer can read goal");
    assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(goalField)}))`), false);
    report.checks.push({ label: "M5 invited viewer reads shared goal with no editor affordance" });
    await evaluate('document.querySelector("dialog[aria-label=共同目标] button[aria-label=关闭]").click()');
    const sent = await app.call(roomPath + "/messages", "POST", { clientId: "ui-m5-guide-active",
      text: "@CoCraft AI 核对导览" }, owner.cookie);
    assert.equal(sent.status, 201, JSON.stringify(sent.data));
    const running = await upstream.next();
    await until('document.querySelector(".studio-stage-activity")?.textContent.includes("核对导览")',
      "M5 publicly active AI request in the stage");
    running.write("导览可用。"); running.done();
    await until('!document.querySelector(".studio-stage-activity")?.textContent.includes("核对导览")', "M5 completed request leaves active area");
    report.checks.push({ label: "M5 stage retains the adopted work and shows only active public AI requests" });

    await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
    await send("Page.navigate", { url: app.address + roomPath.slice(4) });
    await until('document.querySelector("#studio-stage")', "M5 owner returns to the shared Room");
    const unsafeHtml = `# HTML 安全预览\n\n\`\`\`html\n<h1>隔离预览</h1><script>parent.document.body.dataset.pwned = "yes"</script><a href="https://example.invalid">外链</a><img src="https://example.invalid/image.png">\n\`\`\``;
    const htmlWork = await app.call(roomPath + "/works", "POST", { clientId: "ui-m5-html-preview", text: unsafeHtml }, owner.cookie);
    assert.equal(htmlWork.status, 201, JSON.stringify(htmlWork.data));
    assert.equal((await app.call(roomPath + "/confirmations", "POST", { messageId: htmlWork.data.id,
      expectedHeadVersionId: null, clientId: "chrome-m5-adopt-html" }, owner.cookie)).status, 204);
    await send("Page.navigate", { url: app.address + roomPath.slice(4) });
    await until(`Array.from(document.querySelectorAll('button[aria-label^="查看作品版本"]')).some(el => el.getAttribute("aria-label").includes("HTML 安全预览"))`,
      "M5 HTML artifact adopted in the Room");
    await evaluate(`Array.from(document.querySelectorAll('button[aria-label^="查看作品版本"]')).find(el => el.getAttribute("aria-label").includes("HTML 安全预览")).click()`);
    await until(`document.querySelector('iframe[title="HTML 页面预览"]')`, "M5 isolated HTML preview renders");
    const htmlPreview = await evaluate(`({sandbox:document.querySelector('iframe[title="HTML 页面预览"]').getAttribute("sandbox"),source:document.querySelector('iframe[title="HTML 页面预览"]').srcdoc})`);
    assert.equal(htmlPreview.sandbox, "");
    assert.doesNotMatch(htmlPreview.source, /<script/i);
    assert.doesNotMatch(htmlPreview.source, /href="https:/i);
    assert.match(htmlPreview.source, /default-src 'none'/);
    assert.match(htmlPreview.source, /img-src data:/);
    assert.equal(await evaluate('document.body.dataset.pwned ?? ""'), "");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot("m5-narrow-isolated-html-preview");
    report.checks.push({ label: "M5 HTML artifact preview strips active code and network links inside a sandboxed frame with restrictive CSP" });
    await evaluate('Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copiedArtifact = text; }, readText: async () => window.__copiedArtifact ?? "" } })');
    await click("复制内容");
    await until('document.querySelector(".toast-stack")?.textContent.includes("已复制作品内容")',
      "M5 Artifact content copied");
    assert.equal(await evaluate("navigator.clipboard.readText()"), unsafeHtml);
    await click("创建公开链接");
    await until('document.querySelector("dialog[aria-label=作品版本] a[href*=\'/api/shared/artifacts/\']")', "M5 public Artifact link created");
    const shareUrl = await evaluate('document.querySelector("dialog[aria-label=作品版本] a[href*=\'/api/shared/artifacts/\']").href');
    const publicRead = await evaluate(`fetch(${JSON.stringify(shareUrl)}, { credentials: "omit" }).then(async response => ({status:response.status, body:await response.text(), disposition:response.headers.get("content-disposition")}))`);
    assert.equal(publicRead.status, 200);
    assert.equal(publicRead.body, unsafeHtml.split("```html\n")[1].split("\n```")[0]);
    assert.match(publicRead.disposition, /\.html/);
    assert.match(publicRead.disposition, /^attachment;/);
    await click("撤销公开链接");
    await until('Array.from(document.querySelectorAll("dialog[aria-label=作品版本] button")).some(el => el.textContent.trim() === "创建公开链接")',
      "M5 public Artifact link revoked");
    assert.equal(await evaluate(`fetch(${JSON.stringify(shareUrl)}, { credentials: "omit" }).then(response => response.status)`), 404);
    report.checks.push({ label: "M5 Artifact copy uses the exact source text and anonymous public links can be revoked immediately" });
    await click("重命名");
    await fill('dialog[aria-label="作品版本"] input[id^="work-title-"]', "安全网页作品");
    await click("保存名称");
    await until('document.querySelector("dialog[aria-label=作品版本]")?.textContent.includes("安全网页作品")', "M5 HTML artifact title renamed at 320px");
    await click("关闭");
    await until('document.querySelector("#studio-stage")?.textContent.includes("安全网页作品")', "M5 renamed Artifact title appears on stage");
    report.checks.push({ label: "M5 rename updates the shared Artifact title from its narrow-screen detail dialog" });
    const imageVersion = await app.call(roomPath + "/works", "POST", { clientId: "ui-m5-image-compare",
      baseId: htmlWork.data.id, text: "# 安全网页作品\n\n![封面](https://example.invalid/image.png)" }, owner.cookie);
    assert.equal(imageVersion.status, 201, JSON.stringify(imageVersion.data));
    await send("Page.navigate", { url: app.address + roomPath.slice(4) });
    await until(`Array.from(document.querySelectorAll('button[aria-label^="看看待采用版本"]')).some(el => el.getClientRects().length)`,
      "M5 image Artifact candidate is available for comparison");
    await evaluate(`Array.from(document.querySelectorAll('button[aria-label^="看看待采用版本"]')).find(el => el.getClientRects().length).click()`);
    await until('document.querySelector("dialog[aria-label=作品版本] .work-media button")?.textContent.includes("加载图片")',
      "M5 image candidate details open");
    await click("对比版本");
    await until('document.querySelector("section[aria-label=作品版本对比] section[aria-label=基准版预览]") && document.querySelector("section[aria-label=作品版本对比] section[aria-label=目标版预览]")',
      "M5 HTML and image previews compare side by side");
    assert.ok(await evaluate('document.querySelector("section[aria-label=基准版预览] iframe[title=\'HTML 页面预览\']")?.getAttribute("sandbox") === ""'));
    assert.ok(await evaluate('document.querySelector("section[aria-label=目标版预览]")?.textContent.includes("加载图片")'));
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot("m5-narrow-html-image-version-comparison");
    report.checks.push({ label: "M5 version comparison shows isolated HTML and an explicitly loaded image side by side" });

    await click("返回预览");
    await click("关闭");
    await click("私下修改 安全网页作品");
    const draftField = 'textarea[aria-label="编辑私人草稿"]';
    await until(`document.querySelector(${JSON.stringify(draftField)})?.value.includes("隔离预览")`, "R1 opens a private copy of the adopted HTML version");
    const privateText = "# 私人修改\n\n保存后再贡献的新内容。";
    await fill(draftField, privateText);
    await click("保存草稿");
    await until('document.querySelector(".studio-draft [role=status]")?.textContent === "私人草稿已保存" || Array.from(document.querySelectorAll(".studio-draft button")).some(el => el.textContent === "草稿已保存")',
      "R1 saves the private draft");
    const beforeContribution = await app.call(roomPath + "/stage", "GET", undefined, owner.cookie);
    await send("Page.reload");
    await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "R1 room reloads after saving");
    if (!await evaluate('!document.querySelector("#studio-bench").hidden')) await evaluate('document.querySelector(".studio-enter-private").click()');
    await until('document.querySelector(".studio-draft")?.textContent.includes("保存后再贡献的新内容。")', "R1 restores the saved private draft");
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
    await screenshot("m5-narrow-restored-private-draft");
    await until('Array.from(document.querySelectorAll(".studio-draft button")).some(el => el.textContent === "分享为候选" && !el.disabled)',
      "M5 contribution becomes available after the fixed baseline loads");
    await click("分享为候选");
    await click("确认分享");
    await until('document.querySelector(".studio-draft__footer")?.textContent.includes("已分享，等待采用")', "M5 candidate was explicitly contributed");
    const afterContribution = await app.call(roomPath + "/stage", "GET", undefined, owner.cookie);
    const knownVersions = new Set(beforeContribution.data.works.map(work => work.id));
    const candidates = afterContribution.data.works.filter(work => !knownVersions.has(work.id));
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].adopted, false);
    const contribution = await app.call(roomPath + `/works/${candidates[0].id}`, "GET", undefined, owner.cookie);
    assert.equal(contribution.data.baseVersionId, htmlWork.data.id);
    assert.equal(contribution.data.text, privateText);
    assert.ok(afterContribution.data.works.some(work => work.id === htmlWork.data.id && work.adopted));
    report.checks.push({ label: "R1 private draft survives reload and M5 contributes it as a candidate on its saved baseline at 320px" });
    if (m5Creation && process.env.COCRAFT_TEST_M54_UI === "1") await validateWebDocs({
      app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output,
    });
    if (m5Creation && process.env.COCRAFT_TEST_M55_UI === "1") await validateMultiplayer({
      app, owner, upstream, send, evaluate, until, click, screenshot, report, sessionId,
      useSession: selected => { sessionId = selected; },
    });
    if (m5Creation && process.env.COCRAFT_TEST_M551_UI === "1") await validateVersionWorkflow({
      app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output,
    });
    if (m5Creation && process.env.COCRAFT_TEST_M56_UI === "1") await validateM5Final({
      app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output,
      setIntercept: handler => { intercept = handler; },
    });
  }
  }
  assert.deepEqual(report.exceptions, [], "browser runtime exceptions");
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(`PASS: real Hosted browser flow, ${report.checks.length} checks, ${report.screenshots.length} screenshots; ${output}`);
} finally {
  ws?.close();
  if (browser && browser.exitCode === null) { const exited = once(browser, "exit"); browser.kill(); await exited; }
  for (const callback of cleanup.reverse()) await callback();
  await rm(profile, { recursive: true, force: true });
}
