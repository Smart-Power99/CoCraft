// Real Hosted HTTP/SSE + controlled gateway + isolated Chrome. Run after pnpm build.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hosted, createRoom } from "../server/test/hosted-helpers.mjs";
import { imageGateway } from "../server/test/image-upstream.mjs";

const output = resolve(process.argv[2] ?? join(tmpdir(), "cocraft-m53-images-ui"));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "cocraft-m53-chrome-"));
const cleanup = [];
const t = { after: callback => cleanup.push(callback) };
let browser, ws;
const report = { checks: [], exceptions: [], screenshots: [] };
try {
  const upstream = await imageGateway(t, { async: true });
  const app = await hosted(t, { ...upstream.env, COCRAFT_WEB_DIR: resolve("web/dist-hosted") });
  await app.start();
  const owner = await app.setup("图片验收");
  const roomPath = await createRoom(app, owner, "图片共创");
  const roomId = roomPath.split("/").at(-1);
  const chat = (await app.call(roomPath + "/workbench", "POST", {}, owner.cookie)).data.chat;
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
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
    if (message.method === "Runtime.exceptionThrown") report.exceptions.push(message.params.exceptionDetails.text);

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
    const state = await evaluate(`({path:location.pathname,blocks:Array.from(document.querySelectorAll(".ai-block")).map(el=>({state:el.dataset.replyState,text:el.textContent.slice(0,160)})),dialogs:Array.from(document.querySelectorAll("dialog")).map(el=>({label:el.getAttribute("aria-label"),open:el.open,text:el.textContent.slice(0,240)})),workButtons:Array.from(document.querySelectorAll('button[aria-label^="查看作品版本"]')).map(el=>({label:el.getAttribute("aria-label"),visible:Boolean(el.getClientRects().length)}))})`);
    throw new Error(`UI timeout: ${label}; ${JSON.stringify(state)}`);
  };
  const cookieAt = owner.cookie.indexOf("=");
  await send("Network.setCookie", { name: owner.cookie.slice(0, cookieAt), value: owner.cookie.slice(cookieAt + 1), url: app.address });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: app.address + `/rooms/${roomId}` });

  const click = label => evaluate(`(() => {const el=Array.from(document.querySelectorAll('button')).find(el=>el.getClientRects().length && (el.getAttribute('aria-label')===${JSON.stringify(label)} || el.textContent.trim()===${JSON.stringify(label)})); if(!el || el.disabled)throw Error('missing enabled control: '+${JSON.stringify(label)});el.scrollIntoView({block:'nearest'});el.click();})()`);
  const screenshot = async name => {
    const capture = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(output, name + ".png"), Buffer.from(capture.data, "base64"));
    report.screenshots.push(name + ".png");
  };

  const checkLayout = async label => {
    const result = await evaluate(`({width:innerWidth,doc:document.documentElement.scrollWidth,
      controls:Array.from(document.querySelectorAll('.studio-agent-thread .composer :is(textarea, select,button,summary),.studio-image__result button'))
        .filter(el=>el.getClientRects().length).map(el=>el.getBoundingClientRect().toJSON())})`);
    assert.ok(result.doc <= result.width + 1, `${label}: page overflow`);
    assert.ok(result.controls.every(box=>box.x>=-1 && box.right<=result.width+1), `${label}: image control bounds`);
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('.studio-agent-thread .composer textarea'))
      .filter(el=>el.getClientRects().length).length`), 1, `${label}: exactly one composer input`);
    assert.ok(await evaluate(`(() => {
      const root = document.querySelector('.studio-agent-thread');
      const button = root.querySelector('.composer__send');
      return button.getBoundingClientRect().bottom <= root.getBoundingClientRect().bottom + 1;
    })()`), `${label}: send action stays inside the Agent pane`);
    assert.ok(await evaluate(`document.querySelector('.studio-agent-thread .timeline-shell')?.getClientRects().length`), `${label}: thread stays visible`);
    report.checks.push({ label, ...result });
  };

  await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "room loaded");
  await evaluate('document.querySelector(".studio-enter-private").click()');
  const attachment = '.studio-agent-thread .composer-attachment-menu';
  const composer = '.studio-agent-thread .composer__textarea';
  const openAttachment = () => evaluate(`document.querySelector('${attachment} > summary').click()`);
  await until(`document.querySelector('${attachment} > summary')`, "single attachment entry enabled");
  const attachFile = () => evaluate(`(() => {
    const input = document.querySelector('.studio-agent-thread .composer input[type=file]');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jqnQAAAAASUVORK5CYII=';
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(png), byte => byte.charCodeAt(0))], 'reference.png', {type:'image/png'}));
    input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await openAttachment();
  await until(`document.querySelector('${attachment}[open]').textContent.includes('上传图片')`, "normal upload uses attachment entry");
  await attachFile();
  await until('document.querySelector(".studio-agent-thread .composer-attachments img") && !document.querySelector(".studio-agent-thread .composer-thumb__progress,.studio-agent-thread .composer-thumb__error-mask")', "normal attachment uploaded");
  await click("创作图片");
  await until(`document.querySelector('${composer}').placeholder.includes("图片")`, "image mode uses the conversation input");
  await openAttachment();
  await until(`document.querySelector('${attachment}[open]').textContent.includes('添加参考图')`, "reference upload uses the same entry");
  await attachFile();
  await until('document.querySelector(".studio-image__references li")', "reference uploaded");
  await click("移除参考图 1");
  await click("返回对话");
  await until('document.querySelector(".studio-agent-thread .composer-attachments img")', "normal attachment retained");
  await click("移除第 1 张图片");
  await openAttachment();
  await click("创作图片");
  const imagePrompt = text => evaluate(`(() => {const el=document.querySelector('${composer}');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(text)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  report.checks.push({ label: "normal upload, reference upload and creation share one entry and keep separate drafts" });
  await imagePrompt("画一幅有长长说明的森林插画".repeat(12));
  await checkLayout("desktop image form and long prompt"); await screenshot("desktop-form");
  await click("生成图片");
  await until('document.querySelector(".studio-agent-thread .timeline")?.textContent.includes("等待图片结果")', "async waiting state");
  await screenshot("desktop-waiting");
  const started = (await app.call(`/api/agent/runs?sessionId=${chat.id}`, "GET", undefined, owner.cookie)).data.runs[0];
  const sse = await app.events(`/api/agent/runs/${started.runId}/events`, owner.cookie);
  let replayed = false;
  for (let n=0;n<50;n++) { const frame=await sse.next(); if (frame?.data?.payload?.waitReason === "external") { replayed=true; break; } }
  assert.ok(replayed, "authorized SSE replays the external wait"); await sse.close();
  report.checks.push({label:"real HTTP/SSE replays suspended image Run"});
  await send("Page.reload");
  await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "reloaded room");
  if (!await evaluate('!document.querySelector("#studio-bench").hidden')) await evaluate('document.querySelector(".studio-enter-private").click()');
  await until('document.querySelector(".studio-agent-thread .timeline")?.textContent.includes("等待图片结果")', "same waiting task after reload");
  assert.equal(upstream.requests.length,1);
  upstream.complete();
  await until('document.querySelector(".studio-image__result figure img")?.naturalWidth>0', "result preview");
  await evaluate('document.querySelector(".studio-image__result").scrollIntoView({block:"center"})');
  await checkLayout("desktop generated result"); await screenshot("desktop-result");
  await click("继续修改");
  await until('document.activeElement===document.querySelector(".studio-agent-thread .composer__textarea")', 'editing focuses the shared composer');
  assert.equal(await evaluate('document.querySelectorAll(".studio-image__references li").length'),1);
  await imagePrompt("把上一张改成水彩");
  await click("修改图片");
  await until('document.querySelectorAll(".studio-image__result figure").length===2', "edited image result");
  assert.equal(upstream.requests.length,2);
  assert.match(upstream.requests[1].path,/edits$/);
  await click("分享到房间");
  await until('document.querySelector(".studio-agent-thread .timeline")?.textContent.includes("已分享到房间")', "explicit candidate sharing");
  const stage=(await app.call(roomPath+"/stage","GET",undefined,owner.cookie)).data;
  assert.equal(stage.works.length,1); assert.equal(stage.works[0].adopted,false);
  report.checks.push({label:"preview, reference edit and explicit candidate publication"});
  for (const width of [390,320]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:1,mobile:true});
    await pause(200);
    await until('document.querySelector(".studio-enter-private, #studio-bench:not([hidden])")', "mobile room");
    if (!await evaluate('!document.querySelector("#studio-bench").hidden')) await evaluate('document.querySelector(".studio-enter-private").click()');
    await until('Array.from(document.querySelectorAll("button")).some(el=>el.textContent==="与 AI 对话" && el.getClientRects().length)',"mobile workspace tabs");
    await click("与 AI 对话");
    await until('document.querySelectorAll(".studio-image__result figure").length===2', "mobile results restored");
    await evaluate('document.querySelector(".studio-image__result").scrollIntoView({block:"center"})');
    await checkLayout(`image controls at ${width}px`); await screenshot(`narrow-${width}-result`);
  }
  await evaluate('document.documentElement.style.fontSize="32px"');
  await checkLayout("320px with enlarged text"); await screenshot("narrow-320-large-text");
  await evaluate('document.documentElement.style.fontSize=""');
  await evaluate('document.querySelector(".studio-image__result figure img").dispatchEvent(new Event("error"))');
  await until('document.querySelector(".studio-agent-thread .timeline")?.textContent.includes("重新加载图片")',"image load failure");
  await click("重新加载图片");
  await until('document.querySelector(".studio-image__result figure img")?.naturalWidth>0',"resource ID refresh after image load failure");
  report.checks.push({label:"image load failure and authorized reload"});
  const base = stage.works[0].id;
  const baseResult = await app.call(roomPath + "/works/" + base, "GET", undefined, owner.cookie);
  assert.equal(baseResult.status, 200);
  const referenceId = baseResult.data.text.match(/\/api\/image-assets\/([a-f0-9-]{36})/)[1];
  const prompt = "保留构图并调整色彩";
  const next = await app.call("/api/agent/runs", "POST", {
    sessionId: chat.id, clientId: "m5r-image-compare", text: prompt, baseVersionId: base,
    image: { prompt, referenceIds: [referenceId], count: 1 },
  }, owner.cookie);
  assert.equal(next.status, 202, JSON.stringify(next.data));
  let editedImage;
  for (let attempt = 0; attempt < 80 && !editedImage; attempt++) {
    const { data } = await app.call("/api/agent/runs/" + next.data.runId, "GET", undefined, owner.cookie);
    editedImage = data.run.imageResults?.[0];
    if (!editedImage) await pause(100);
  }
  assert.ok(editedImage, "the fixed-base image edit finished");
  const published = await app.call(editedImage.url + "/publish", "POST", {
    roomId, baseId: base, clientId: "m5r-share-compare",
  }, owner.cookie);
  assert.equal(published.status, 201, JSON.stringify(published.data));
  const { data: candidate } = await app.call(roomPath + "/works/" + published.data.id, "GET", undefined, owner.cookie);
  await send("Page.reload");
  await until('document.querySelector(".studio-tabs")', "room after fixed-base publication");
  await evaluate('document.querySelector(".studio-more summary").click()');
  await click("候选方案");
  await until(`Array.from(document.querySelectorAll("dialog[open] button")).some(el=>el.textContent.trim()===${JSON.stringify(candidate.title)})`, "fixed-base candidate");
  await click(candidate.title);
  await until('document.querySelector("dialog[open] .work-versions")', "both saved versions");
  await click("对比版本");
  await until('document.querySelector(".work-comparison__previews")', "side-by-side default");
  await click("叠图比较");
  const slider = ".image-compare input[type=range]";
  await until('document.querySelectorAll(".image-compare img").length===2 && Array.from(document.querySelectorAll(".image-compare img")).every(img=>img.naturalWidth>0)', "authorized image bytes render");
  await evaluate(`document.querySelector('${slider}').focus()`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  assert.equal(await evaluate(`document.querySelector('${slider}').value`), "51");
  const touch = await evaluate(`(() => {
    const input = document.querySelector('${slider}');
    input.scrollIntoView({ block: "center" });
    const box = input.getBoundingClientRect();
    return { x: box.left + box.width * 0.75, y: box.top + box.height / 2, height: box.height };
  })()`);
  assert.ok(touch.height >= 44);
  await send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: touch.x, y: touch.y }] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await until(`Number(document.querySelector('${slider}')?.value) >= 65`, "synthetic touch adjusts the native slider");
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await screenshot("m5r-narrow-overlay-compare");
  await evaluate('document.querySelector(".image-compare img").dispatchEvent(new Event("error"))');
  await until('!document.querySelector(".image-compare") && document.querySelector(".work-comparison__previews")', "failed overlay restores side-by-side comparison");
  report.checks.push({ label: "M5R opens the optional image overlay with authorized immutable versions, keyboard and synthetic touch controls and fallback" });
  const personal = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat;
  await send("Emulation.setDeviceMetricsOverride", {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await send("Page.navigate", { url: app.address + "/chats/" + personal.id });
  await until('document.querySelector(".model-dialogue .composer-attachment-menu summary")', "personal attachment entry");
  await evaluate('document.querySelector(".model-dialogue .composer-attachment-menu summary").click()');
  await click("创作图片");
  await evaluate(`(() => {
    const input = document.querySelector('.model-dialogue .composer__textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'为个人创作画一棵树');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click("生成图片");
  await until('document.querySelector(".model-dialogue .studio-image__result img")?.naturalWidth>0', "private personal image in the same thread");
  assert.ok(!await evaluate('Array.from(document.querySelectorAll(".studio-image__result button")).some(el=>el.textContent.trim()==="分享到房间")'));
  await screenshot("m5r-narrow-personal-image");
  assert.equal(await evaluate('document.querySelectorAll(".model-dialogue .timeline .work-media").length'), 0);
  assert.ok(await evaluate(`(() => {
    const button = document.querySelector('.model-dialogue .composer__send--image');
    const text = button.firstElementChild.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return text.x >= box.x && text.right <= box.right && box.right <= innerWidth;
  })()`), "personal image send label fits its button at 390px");
  report.checks.push({ label: "personal Agent shares attachment entry and displays an authorized private image without a room publication target" });
  assert.deepEqual(report.exceptions,[]);
  await writeFile(join(output,"report.json"),JSON.stringify(report,null,2));
  console.log(`PASS: image browser flow, ${report.checks.length} checks, ${report.screenshots.length} screenshots; ${output}`);
} finally {
  ws?.close();
  if (browser && browser.exitCode === null) { const exited = once(browser,"exit"); browser.kill(); await exited; }
  for (const callback of cleanup.reverse()) await callback();
  await rm(profile,{recursive:true,force:true});
}
