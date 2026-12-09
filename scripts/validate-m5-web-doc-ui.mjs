// Invoked by validate-m1-chat-ui.mjs with COCRAFT_TEST_M54_UI=1; shares its real Chrome session.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { adopt, createRoom } from "../server/test/hosted-helpers.mjs";

export async function validateWebDocs({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, output }) {
  const room = await createRoom(app, owner, "网页文稿验收");
  const call = (path, method = "GET", body) => app.call(path, method, body, owner.cookie);
  const from = (await call(room + "/messages", "POST", { clientId: "ui-web-from", text: "主题：周末共创" })).data.message;
  const through = (await call(room + "/messages", "POST", { clientId: "ui-web-through", text: "地点：南门，周六上午集合" })).data.message;
  const resize = width => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const form = 'dialog[aria-label="发起共创"]';
  const select = (label, value) => evaluate(`(() => { const field=Array.from(document.querySelectorAll(${JSON.stringify(form + " label")})).find(el=>el.textContent.startsWith(${JSON.stringify(label)})).querySelector('select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,${JSON.stringify(value)}); field.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  const layout = async label => {
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1 && Array.from(document.querySelectorAll('dialog[open] input,dialog[open] select,dialog[open] textarea,dialog[open] button')).filter(el=>el.getClientRects().length).every(el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1})`), label);
    report.checks.push({ label });
  };
  const navigate = async () => {
    await send("Page.navigate", { url: app.address + room.slice(4) });
    await until('document.querySelector("#studio-stage")', "M5.4 room loaded");
  };
  await resize(1440); await navigate();
  await until(`document.querySelector('#message-${from.id} .msg-bubble-trigger')`, "M5.4 source discussion");
  await evaluate(`document.querySelector('#message-${from.id} .msg-bubble-trigger').click()`);
  await click("发起操作");
  await until(`document.querySelector(${JSON.stringify(form)})`, "M5.4 discussion creation form");
  await select("文件格式", "html"); await select("讨论范围", "range");
  await fill(form + " textarea", "把这段讨论做成周末网页，保留".repeat(90));
  await layout("M5.4 desktop discussion range, format and long instruction fit the inherited form");
  await screenshot("m54-desktop-discussion-form");
  await call(room + "/messages", "POST", { clientId: "ui-web-later", text: "窗口打开后新增的讨论不能带入" });
  await click("发起生成");
  const request = await upstream.next();
  const payload = JSON.parse(request.body.messages.at(-1).content);
  assert.deepEqual(payload.discussion.map(item => item.id), [from.id, through.id]);
  assert.doesNotMatch(JSON.stringify(request.body), /窗口打开后新增/);
  const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>周末共创</title><style>body{margin:0;padding:24px;background:#fffaf0;color:#23382c;font:18px/1.6 sans-serif}h1{font-size:32px}p{overflow-wrap:anywhere}</style></head><body><h1>周末共创</h1><p>周六上午，南门集合。</p><details><summary>携带什么</summary><p>水与地图</p></details><script>parent.document.body.dataset.pwned="yes"</script><a href="javascript:alert(1)">测试链接</a><img src="https://example.invalid/tracker.png" onerror="parent.document.body.dataset.pwned=1"><form action="https://example.invalid"><button>提交</button></form></body></html>';
  const source = '# 周末网页\n\n```html\n' + html + '\n```';
  request.write(source); request.done();
  let work;
  for (let n = 0; n < 120 && !work; n++) {
    const operations = (await call(room + "/operations")).data.operations;
    const result = operations.find(item => item.text.startsWith("把这段讨论") && item.status === "done");
    if (result) work = (await call(`${room}/works/${result.resultId}`)).data;
    else await pause(50);
  }
  assert.ok(work); assert.equal(work.artifact.mimeType, "text/html; charset=utf-8");
  assert.equal((await adopt(app, room, owner, work.id)).status, 204);
  await navigate(); await click("查看作品版本 周末网页");
  await until('document.querySelector("dialog[open] iframe[title=\'HTML 页面预览\']")', "M5.4 real generated HTML preview");
  const frame = await evaluate(`(() => { const frame=document.querySelector('dialog[open] iframe'); return {sandbox:frame.getAttribute('sandbox'),src:frame.srcdoc,pwned:document.body.dataset.pwned}; })()`);
  assert.equal(frame.sandbox, ""); assert.equal(frame.pwned, undefined);
  assert.doesNotMatch(frame.src, /<script|onerror|<form|href="javascript:|src="https:/i);
  assert.match(frame.src, /default-src 'none'/);
  await evaluate('document.querySelector(".work-quality summary").click()');
  await until('document.querySelector(".work-quality")?.textContent.includes("未联网核验")', "M5.4 quality warnings visible");
  report.checks.push({ label: "M5.4 fixed authorized discussion generates an HTML Artifact with isolated preview and visible quality findings" });
  const { targetInfo } = await send("Target.getTargetInfo");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: output, eventsEnabled: true,
    ...(targetInfo.browserContextId && { browserContextId: targetInfo.browserContextId }) }, null);
  const download = async (version, ext, expected) => {
    await evaluate(`Array.from(document.querySelectorAll('button')).find(el=>el.textContent.trim()==='下载作品'&&el.getClientRects().length).scrollIntoView({block:'center',behavior:'instant'})`);
    await pause(100);
    const box = await evaluate(`Array.from(document.querySelectorAll('button')).find(el=>el.textContent.trim()==='下载作品'&&el.getClientRects().length).getBoundingClientRect().toJSON()`);
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", {
      type, x: box.x + box.width / 2, y: box.y + box.height / 2, button: "left", clickCount: 1,
    });
    let file;
    for (let n = 0; n < 100 && file === undefined; n++) { try { file = await readFile(join(output, `cocraft-${version}.${ext}`), "utf8"); } catch { await pause(50); } }
    if (file === undefined) {
      await screenshot("m54-download-failure");
      assert.fail(`Chrome .${ext} download missing; ${JSON.stringify(report.downloads)}`);
    }
    assert.equal(file, expected, `Chrome downloads the actual .${ext} file`);
  };
  await download(work.id, "html", html);
  report.checks.push({ label: "M5.4 Chrome downloads the exact HTML file using the correct extension" });
  for (const width of [1440, 390, 320]) {
    await resize(width);
    await pause(200);
    if (!await evaluate('Boolean(document.querySelector("dialog[open]"))')) await click("查看作品版本 周末网页");
    await until('document.querySelector("dialog[open] iframe")', "M5.4 responsive HTML modal remains available");
    await layout(`M5.4 generated HTML details and quality findings fit ${width}px`);
    await screenshot(`m54-html-${width}`);
  }
  await evaluate(`(() => {document.querySelector('.work-quality').open=true; for(const element of document.querySelectorAll('.work-quality,.room-content-dialog__actions .btn')) element.style.fontSize=(parseFloat(getComputedStyle(element).fontSize)*2)+'px';})()`);
  await layout("M5.4 320px HTML actions and quality findings fit enlarged text");
  await screenshot("m54-html-320-large-text");
  await evaluate('Array.from(document.querySelectorAll(".room-content-dialog__actions")).at(-1).scrollIntoView({block:"end",behavior:"instant"})');
  await screenshot("m54-html-320-large-actions");
  await evaluate(`document.querySelectorAll('.work-quality,.room-content-dialog__actions .btn').forEach(element=>element.style.fontSize='')`);
  await click("试一个新方案");
  assert.equal(await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(form + " label")})).find(el=>el.textContent.startsWith('作品版本')).querySelector('select').value`), work.id);
  await fill(form + " textarea", "改成更简洁的网页");
  await layout("M5.4 320px modification form pins the selected work version");
  await screenshot("m54-fixed-version-320");
  await click("关闭");
  await click("发起共创");
  await select("文件格式", "markdown"); await fill(form + " textarea", "生成一份讨论纪要"); await click("发起生成");
  const doc = await upstream.next();
  const markdown = '# 讨论纪要\n\n|事项|时间|\n|---|---|\n|共创|周六|\n\n```unknown-widget\n<script>alert(1)</script>\n```\n\n```mermaid\ngraph TD; A-->B\n```\n\n[危险链接](javascript:alert(1))';
  doc.write(markdown); doc.done();
  let document;
  for (let n = 0; n < 120 && !document; n++) {
    const op = (await call(room + "/operations")).data.operations.find(item => item.text === "生成一份讨论纪要" && item.status === "done");
    if (op) document = (await call(`${room}/works/${op.resultId}`)).data; else await pause(50);
  }
  assert.ok(document);
  assert.equal((await adopt(app, room, owner, document.id)).status, 204);
  await navigate(); await click("查看作品版本 讨论纪要");
  await until('document.querySelector("dialog .md-table-wrap table")', "M5.4 Markdown table preview");
  assert.equal(await evaluate('document.querySelectorAll("dialog .md-body script,dialog .md-body iframe,dialog .md-body a[href^=\'javascript:\']").length'), 0);
  assert.ok(await evaluate('document.querySelector("dialog .md-body code.language-unknown-widget")?.textContent.includes("<script>")'));
  assert.ok(await evaluate('document.querySelector("dialog .md-body code.language-mermaid")?.textContent.includes("graph TD")'));
  await download(document.id, "md", markdown);
  await layout("M5.4 Markdown tables, unknown code and Mermaid source degrade safely at 320px");
  await screenshot("m54-markdown-320");
  await click("关闭");
  await call(room + "/workbench", "POST", {});
  await call(room + "/workbench/draft", "PUT", { text: "```html\n<h1>未完成<script>alert(1)", baseId: null, revision: 0 });
  await navigate(); await evaluate('document.querySelector(".studio-enter-private").click()');
  await until('document.querySelector(".studio-draft")?.textContent.includes("内容尚未完成")', "M5.4 incomplete HTML source fallback");
  assert.equal(await evaluate('document.querySelectorAll(".studio-draft iframe").length'), 0);
  await layout("M5.4 incomplete HTML stays escaped source inside the 320px private workspace");
  await screenshot("m54-incomplete-private-320");
  const personal = (await call("/api/me/chats", "POST", {})).data.chat;
  assert.ok(personal?.id);
  const chatUrl = app.address + "/chats/" + personal.id;
  await resize(1440);
  await send("Page.navigate", { url: chatUrl });
  await until('document.querySelector(".model-dialogue .composer__textarea")', "M5R personal composer");
  const reply = async (question, result) => {
    await fill(".composer__textarea", question);
    await until('document.querySelector(".composer__send:not(:disabled)")', "M5R shared send");
    await evaluate('document.querySelector(".composer__send").click()');
    const upstreamRequest = await upstream.next();
    upstreamRequest.write(result); upstreamRequest.done();
  };
  await reply("做一个周末集合网页", source);
  await until('document.querySelector(".timeline iframe.work-frame")', "M5R isolated HTML within personal thread");
  assert.ok(await evaluate(`(() => {
    const frame = document.querySelector('.timeline iframe');
    return frame.getAttribute('sandbox') === '' && !/<script|onerror|<form|src="https:/i.test(frame.srcdoc);
  })()`));
  await reply("写一份 Markdown 集合纪要", markdown);
  await until('document.querySelector(".timeline .md-table-wrap table")', "M5R Markdown within the same personal thread");
  assert.ok(await evaluate('document.querySelector(".timeline code.language-unknown-widget")?.textContent.includes("<script>")'));
  await send("Page.reload");
  await until('document.querySelector(".timeline iframe") && document.querySelector(".timeline .md-table-wrap table")', "M5R both Artifact types reloaded");
  await screenshot("m5r-personal-web-and-markdown");
  report.checks.push({ label: "M5R personal thread renders and restores HTML and Markdown from the same hosted composer" });
}
