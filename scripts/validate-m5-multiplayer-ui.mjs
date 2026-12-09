// Invoked from validate-m1-chat-ui.mjs; real accounts, isolated Chrome contexts and Hosted SSE.
import assert from "node:assert/strict";
import { adopt, createInvite, createRoom, register } from "../server/test/hosted-helpers.mjs";
import { installComposerShim } from "./composer-shim.mjs";

export async function validateMultiplayer({ app, owner, upstream, send, evaluate, until, click, screenshot, report, sessionId, useSession }) {
  const original = sessionId;
  const initialRequests = upstream.requestCount;
  const contexts = [];
  const room = await createRoom(app, owner, "多人创作状态验收");
  const editor = await register(app, await createInvite(app, room, owner), "创作者乙");
  const call = (path, method = "GET", body, actor = owner) => app.call(path, method, body, actor.cookie);
  const base = await call(room + "/works", "POST", { direct: true, clientId: "ui-m55-base", text: "# 共同底稿\n\n原来的采用正文。" });
  assert.equal(base.status, 201); assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  const privateChat = (await call(room + "/workbench", "POST", {}, editor)).data.chat.id;
  assert.equal((await call(room + "/workbench/draft", "PUT", { text: "PRIVATE_BROWSER_DRAFT", baseId: base.data.id, revision: 0 }, editor)).status, 200);
  const open = async (actor, width) => {
    const { browserContextId } = await send("Target.createBrowserContext", {}, null);
    contexts.push(browserContextId);
    const target = await send("Target.createTarget", { url: "about:blank", browserContextId }, null);
    const session = (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, null)).sessionId;
    useSession(session);
    await send("Runtime.enable"); await send("Page.enable"); await installComposerShim(send); await send("Network.enable");
    const cookieAt = actor.cookie.indexOf("=");
    await send("Network.setCookie", { name: actor.cookie.slice(0, cookieAt), value: actor.cookie.slice(cookieAt + 1), url: app.address });
    await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: app.address + room.slice(4) });
    await until('document.querySelector("#studio-stage")', "M5.5 real room loaded");
    return session;
  };
  const activity = count => until(`document.querySelectorAll('.studio-stage-activity > span').length===${count}`, `M5.5 ${count} public active tasks`);
  const layout = async label => {
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1 && Array.from(document.querySelectorAll('.studio-stage-activity > span')).every(el=>{const box=el.getBoundingClientRect();return box.left>=-1&&box.right<=innerWidth+1})`), label);
    report.checks.push({ label });
  };
  try {
    const ownerSession = await open(owner, 1440);
    const editorSession = await open(editor, 390);
    const firstText = "甲的公开文稿任务";
    const secondText = "乙的公开文稿任务，" + "保留原来采用的内容。".repeat(80);
    for (const [actor, clientId, text] of [[owner, "ui-m55-owner", firstText], [editor, "ui-m55-editor", secondText]]) {
      const result = await call(room + "/operations", "POST", { clientId, text, baseId: base.data.id, format: "markdown" }, actor);
      assert.equal(result.status, 202, JSON.stringify(result.data));
    }
    const first = await upstream.next(), second = await upstream.next();
    for (const request of [first, second]) assert.doesNotMatch(JSON.stringify(request.body.messages), /PRIVATE_BROWSER_DRAFT/);
    for (const session of [ownerSession, editorSession]) {
      useSession(session); await activity(2);
      assert.ok(await evaluate('document.querySelector(".studio-stage-activity").textContent.includes("AI 正在创作")'));
      assert.ok(!await evaluate('document.querySelector("#studio-stage").textContent.includes("PRIVATE_BROWSER_DRAFT")'));
    }
    useSession(ownerSession);
    await layout("M5.5 desktop shows two real creation tasks once each, without private drafts");
    await screenshot("m55-desktop-parallel-creation");
    useSession(editorSession);
    await send("Page.reload"); await activity(2);
    await layout("M5.5 390px refresh restores both public creation tasks and wraps long requests");
    await screenshot("m55-390-restored-creation");
    first.write("# 甲的方案\n\n甲保留的候选。"); first.done();
    for (const session of [ownerSession, editorSession]) { useSession(session); await activity(1); }
    const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "新加入只读成员");
    const viewerSession = await open(viewer, 320);
    assert.ok(!await evaluate('document.body.textContent.includes("PRIVATE_BROWSER_DRAFT")'));
    await activity(1);
    assert.ok(await evaluate('document.querySelector(".studio-stage-activity").textContent.includes("乙的公开文稿任务")'));
    assert.ok(await evaluate('document.querySelector("#studio-stage").textContent.includes("原来的采用正文")'));
    await layout("M5.5 new read-only member at 320px sees the adopted work and current task");
    await screenshot("m55-320-new-member-active");
    second.write("# 乙的方案\n\n乙保留的候选。"); second.done();
    for (const session of [ownerSession, editorSession, viewerSession]) { useSession(session); await activity(0); }
    report.checks.push({ label: "M5.5 SSE removes completed tasks in all three sessions without reloading or changing adoption" });
    useSession(editorSession);
    await click("看看待采用版本 乙的方案");
    await until('document.querySelector("dialog[aria-label=作品版本]")', "M5.5 editor opens candidate");
    assert.ok(!await evaluate(`Array.from(document.querySelectorAll('dialog button')).some(button=>button.textContent==='用这个版本')`));
    await screenshot("m55-390-editor-candidate");
    await click("关闭");
    useSession(ownerSession);
    await click("看看待采用版本 乙的方案");
    await until('document.querySelector("dialog[aria-label=作品版本]")', "M5.5 owner reviews candidate");
    await click("用这个版本");
    await until('document.querySelector("dialog[aria-label=作品版本]")?.textContent.includes("取消采用")', "M5.5 authorized owner adoption");
    await click("关闭");
    useSession(viewerSession);
    await until(`Array.from(document.querySelectorAll('button')).some(button=>button.getAttribute('aria-label')==='查看作品版本 乙的方案')`, "M5.5 adopted pointer updates for viewer");
    await layout("M5.5 only owner adopts; the read-only mobile client follows the shared head");
    await screenshot("m55-320-adopted-version");
    const snapshot = (await call(room, "GET", undefined, viewer)).data;
    assert.equal(snapshot.activeRuns.length, 0);
    assert.equal(snapshot.adoptedVersions.length, 1);
    assert.doesNotMatch(JSON.stringify(snapshot), new RegExp(privateChat));
    assert.equal(upstream.requestCount - initialRequests, 2);
  } finally {
    useSession(original);
    for (const browserContextId of contexts.reverse()) await send("Target.disposeBrowserContext", { browserContextId }, null);
  }
}
