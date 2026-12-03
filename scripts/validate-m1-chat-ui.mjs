// Real Hosted HTTP/SSE + controlled gateway + isolated Chrome. Run after pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hosted, createInvite, createRoom, register } from "../server/test/hosted-helpers.mjs";
import { fakeUpstream } from "../server/test/hosted-upstream.mjs";

const output = resolve(process.argv[2] ?? join(tmpdir(), "cocraft-m1-chat-ui"));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "cocraft-m1-chrome-"));
const cleanup = [];
const t = { after: callback => cleanup.push(callback) };
let browser, ws;
const report = { checks: [], exceptions: [], screenshots: [] };
try {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: process.env.HARNESS_ENABLED ?? "1", COCRAFT_AUTO_DAILY_LIMIT: "0",
    COCRAFT_WEB_DIR: resolve("web/dist-hosted") });
  await app.start();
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
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    if (message.method === "Runtime.exceptionThrown") report.exceptions.push(message.params.exceptionDetails.text);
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
  await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable");
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const until = async (expression, label) => {
    for (let n = 0; n < 100; n++) { if (await evaluate(`Boolean(${expression})`)) return; await pause(100); }
    const state = await evaluate('({path:location.pathname,blocks:Array.from(document.querySelectorAll(".ai-block")).map(el=>({state:el.dataset.replyState,text:el.textContent.slice(0,160)}))})');
    throw new Error(`UI timeout: ${label}; ${JSON.stringify(state)}`);
  };
  const cookieAt = owner.cookie.indexOf("=");
  await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: app.address + `/chats/${chat.id}` });
  await until('document.querySelector(".composer__textarea")', "personal composer");
  const click = label => evaluate(`(() => {const el=Array.from(document.querySelectorAll('button')).find(el=>el.getClientRects().length && (el.getAttribute('aria-label')===${JSON.stringify(label)} || el.textContent.trim()===${JSON.stringify(label)})); if(!el || el.disabled)throw Error('missing enabled control: '+${JSON.stringify(label)});el.scrollIntoView({block:'nearest'});el.click();})()`);
  const canRegenerate = 'Array.from(document.querySelectorAll("button")).some(el => el.getClientRects().length && el.getAttribute("aria-label")==="重新生成" && !el.disabled)';
  const input = text => evaluate(`(() => {const el=document.querySelector('.composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  const state = value => `Boolean(document.querySelector('.ai-block[data-reply-state="${value}"]'))`;
  const screenshot = async name => {
    const capture = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(output, name + ".png"), Buffer.from(capture.data, "base64"));
    report.screenshots.push(name + ".png");
  };
  const checkLayout = async label => {
    const result = await evaluate(`({width:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,
      composer:document.querySelector('.composer').getBoundingClientRect().toJSON(),
      blocks:Array.from(document.querySelectorAll('.ai-block')).map(el=>el.getBoundingClientRect().toJSON())})`);
    assert.ok(result.doc <= result.width + 1 && result.body <= result.width + 1, `${label}: page overflow`);
    assert.ok(result.composer.x >= -1 && result.composer.right <= result.width + 1, `${label}: composer bounds`);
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
  await until('document.querySelector(".studio-bench-toggle")', "shared room workbench");
  await click("我的工作区");
  await until('document.querySelector(".studio-agent-thread .composer__textarea")', "private workbench composer");
  await evaluate(`(() => {const el=document.querySelector('.studio-agent-thread .composer__textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'仅在工作区讨论的草稿');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await evaluate(`document.querySelector('.studio-agent-thread .composer__send').click()`);
  const bench = await upstream.next(); bench.write("工作区的私人回复。"); bench.done();
  await until('document.querySelector(".studio-agent-thread .ai-block[data-reply-state=completed]")', "workbench uses the same projection");
  await click("全屏");
  await screenshot("desktop-private-workbench");
  report.checks.push({ label: "private workbench uses shared assistant-ui projection and original draft surface" });
  if ((process.env.HARNESS_ENABLED ?? "1") === "1") {
    const ownerSession = sessionId;
    const roomPath = `/api/rooms/${shared.id}`;
    const editor = await register(app, await createInvite(app, roomPath, owner), "共创乙");
    const otherRoom = await createRoom(app, owner, "其他成员的房间");
    const outsider = await register(app, await createInvite(app, otherRoom, owner), "无权丙");
    const openActor = async actor => {
      const context = await send("Target.createBrowserContext", {}, null);
      const target = await send("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId }, null);
      sessionId = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
      await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable");
      const cookieAt = actor.cookie.indexOf("=");
      await send("Network.setCookie", { name: actor.cookie.slice(0,cookieAt), value: actor.cookie.slice(cookieAt+1), url: app.address });
      await send("Page.navigate", { url: app.address + `/rooms/${shared.id}` });
      return sessionId;
    };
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
