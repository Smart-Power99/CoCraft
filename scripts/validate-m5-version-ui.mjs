// Real HTTP, immutable artifacts and Chrome. Reuses the existing browser harness.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { adopt, createRoom } from "../server/test/hosted-helpers.mjs";

export async function validateVersionWorkflow({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report }) {
  const initialRequests = upstream.requestCount;
  const room = await createRoom(app, owner, "版本协作验收");
  const call = (path, method = "GET", body) => app.call(path, method, body, owner.cookie);
  const publish = async (clientId, text, baseId) => {
    const result = await call(room + "/works", "POST", { direct: true, clientId, text, baseId });
    assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data.id;
  };
  const resize = width => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const navigate = async () => {
    await send("Page.navigate", { url: app.address + room.slice(4) });
    await until('document.querySelector("#studio-stage")', "version workflow room");
  };
  const layout = async label => {
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1 && Array.from(document.querySelectorAll('dialog[open] input,dialog[open] select,dialog[open] textarea,dialog[open] button')).filter(el=>el.getClientRects().length).every(el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1})`), label);
    report.checks.push({ label });
  };
  const ref = await publish("ui-version-reference", "# 引用规范与长标题" + "共同参考资料".repeat(12) + "\n\nFIXED_REFERENCE_TEXT");
  assert.equal((await adopt(app, room, owner, ref)).status, 204);
  await resize(1440); await navigate(); await click("发起共创");
  const form = 'dialog[aria-label="发起共创"]';
  await fill(form + ' label:nth-child(2) select', "manual");
  await fill(form + ' textarea', "# 引用方案\n\n正文采用固定参考资料。");
  await evaluate(`document.querySelector(${JSON.stringify(form + ' input[type=checkbox]')}).click()`);
  assert.ok(await evaluate(`document.querySelector(${JSON.stringify(form + ' input[type=checkbox]')}).checked`));
  await layout("M5.5.1 desktop creation pins an explicitly selected reference version with long title");
  await screenshot("m551-desktop-reference-form");
  await click("贡献到房间");
  await until('document.querySelector("dialog .work-references")', "fixed reference provenance shown");
  const main = (await call(room + "/stage")).data.works.find(work => work.title === "引用方案").id;
  assert.deepEqual((await call(`${room}/works/${main}`)).data.referenceVersions.map(item => item.id), [ref]);
  const newerRef = await publish("ui-version-new-reference", "# 引用规范更新\n\nSHOULD_NOT_DRIFT", ref);
  assert.equal((await adopt(app, room, owner, newerRef)).status, 204);
  await navigate(); await click("看看待采用版本 引用方案");
  await until('document.querySelector("dialog .work-references")', "reopened fixed-reference candidate");
  await click("试一个新方案");
  await until(`document.querySelector(${JSON.stringify(form + ' input[type=checkbox]')})?.checked`, "old reference remains checked on continuation");
  await resize(320); await pause(200);
  if (!await evaluate(`Boolean(document.querySelector(${JSON.stringify(form)}))`)) {
    await click("看看待采用版本 引用方案"); await click("试一个新方案");
    await until(`document.querySelector(${JSON.stringify(form + ' input[type=checkbox]')})?.checked`, "restored fixed reference");
  }
  await layout("M5.5.1 320px continuation preserves old reference after another work adopts a newer version");
  await screenshot("m551-320-reference-form");
  await click("关闭");

  const base = await publish("ui-version-merge-base", "# 合并文章\n\n原文");
  assert.equal((await adopt(app, room, owner, base)).status, 204);
  const candidate = await publish("ui-version-merge-candidate", "# 合并文章\n\n候选文", base);
  const head = await publish("ui-version-merge-head", "# 合并文章\n\n共同文", base);
  assert.equal((await adopt(app, room, owner, head)).status, 204);
  await resize(1440); await navigate();
  await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`); await click("大家做了什么");
  await until('document.querySelector("dialog[aria-label=房间进展]")', "ordinary language contribution entry");
  await screenshot("m551-desktop-contributions"); await click("关闭");
  // Open the exact old candidate through the shared work's immutable version history.
  await click("查看作品版本 合并文章");
  const openVersion = id => evaluate(`document.querySelectorAll('.work-version-btn')[${JSON.stringify(id)}]?.click()`);
  const openCandidate = async () => {
    const versions = (await call(`${room}/works/${head}`)).data.versions;
    await openVersion(versions.findIndex(item => item.id === candidate));
    await until('document.querySelector("dialog")?.textContent.includes("从旧版本继续")', "historical candidate branch affordance");
  };
  await openCandidate(); await click("对比版本");
  await until('document.querySelector(".work-comparison__changes")', "candidate comparison differences");
  await layout("M5.5.1 desktop historical candidate has summaries, author history and side-by-side text differences");
  await screenshot("m551-desktop-comparison");
  await click("返回预览"); await click("整理与共同版的合并建议");
  await until('document.querySelector("#merge-review-text")', "merge review text");
  assert.match(await evaluate('document.querySelector("#merge-review-text").value'), /<<<<<<< 当前采用版/);
  await layout("M5.5.1 desktop merge proposal exposes conflict and requires human confirmation");
  await screenshot("m551-desktop-conflict-review");
  await resize(320); await pause(200);
  if (!await evaluate('Boolean(document.querySelector("#merge-review-text"))')) {
    await click("查看作品版本 合并文章"); await openCandidate(); await click("整理与共同版的合并建议");
    await until('document.querySelector("#merge-review-text")', "narrow merge review");
  }
  const box = 'form[aria-label="审阅合并建议"] input[type=checkbox]';
  await evaluate(`document.querySelector(${JSON.stringify(box)}).click()`); await click("保存合并候选");
  await until('document.querySelector(".work-merge [role=alert]")', "unresolved conflict rejected");
  assert.match(await evaluate('document.querySelector("#merge-review-text").value'), /<<<<<<< 当前采用版/, "failed save keeps edits");
  await layout("M5.5.1 320px unresolved conflict is explicit and retains editable content");
  await screenshot("m551-320-conflict-error");
  const resolved = "# 合并文章\n\n人工合并共同文与候选文。\n\n<script>parent.document.body.dataset.pwned='yes'</script>";
  await fill("#merge-review-text", resolved);
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(box)}).checked`), false, "editing revokes prior human confirmation");
  await evaluate(`document.querySelector(${JSON.stringify(box)}).click()`);
  // Simulate another member adopting a version during this review; preserve local work on CAS failure.
  assert.equal((await adopt(app, room, owner, base, { replaceStale: true })).status, 204);
  await click("保存合并候选");
  await until('document.querySelector(".work-merge [role=alert]")?.textContent.includes("共同版本刚刚更新")', "review CAS conflict");
  assert.equal(await evaluate('document.querySelector("#merge-review-text").value'), resolved);
  report.checks.push({ label: "M5.5.1 real HTTP merge CAS rejects a moved adopted head without losing browser edits" });
  // Restore the exact reviewed head, then save the already reviewed candidate.
  assert.equal((await adopt(app, room, owner, head)).status, 204);
  await click("保存合并候选");
  await until('document.querySelector("[aria-label=合并来源]")', "merge saved as candidate with source links");
  assert.equal(await evaluate('document.querySelectorAll("dialog [aria-label=版本反馈]").length'), 1, "switching versions keeps exactly one current feedback form");
  assert.equal(await evaluate('document.body.dataset.pwned'), undefined);
  assert.equal(await evaluate('document.querySelectorAll("dialog .md-body script").length'), 0);
  const stage = (await call(room + "/stage")).data;
  assert.ok(stage.works.some(item => item.id === head && item.adopted));
  const mergedId = stage.works.find(item => item.id !== head && item.rootId === base && item.preview.includes("人工合并")).id;
  const merged = (await call(`${room}/works/${mergedId}`)).data;
  assert.equal(merged.adopted, false); assert.equal((await call(merged.artifact.downloadUrl)).data, resolved);
  await layout("M5.5.1 320px saved merge retains provenance, safe preview and downloadable file without adopting");
  await screenshot("m551-320-saved-merge");
  await evaluate(`document.querySelector('[aria-label="合并来源"]').scrollIntoView({block:'center',behavior:'instant'})`);
  await screenshot("m551-320-merge-sources");
  await evaluate(`document.querySelectorAll('.work-references button,.work-merge button,.work-merge label').forEach(el=>el.style.fontSize=(parseFloat(getComputedStyle(el).fontSize)*2)+'px')`);
  await layout("M5.5.1 320px merge provenance and review actions fit enlarged text");
  await screenshot("m551-320-large-text");
  assert.equal(upstream.requestCount, initialRequests, "manual contribution and merge never call a model");
  await click("关闭");
  const previous = app.env.COCRAFT_HARNESS_ROOM_OPERATIONS;
  try {
    await app.stop(); app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0"; await app.start();
    await navigate(); await click("查看作品版本 合并文章");
    await until('document.querySelector("dialog[open] .work-versions")', "Runtime-off work remains readable");
    const versions = (await call(`${room}/works/${head}`)).data.versions;
    await openVersion(versions.findIndex(item => item.id === mergedId));
    await until('document.querySelector("dialog[open] [aria-label=合并来源]")', "Runtime-off merge provenance remains readable");
    assert.equal(await evaluate('document.querySelectorAll(".work-merge").length'), 0);
    assert.equal((await call(merged.artifact.downloadUrl)).data, resolved);
    await click("试一个新方案");
    await until(`document.querySelector(${JSON.stringify(form + ' textarea')})`, "Runtime-off old form available");
    assert.equal(await evaluate('document.querySelectorAll(".work-reference-picker").length'), 0);
    await layout("M5.5.1 Runtime-off hides reference and merge creation while preserving old files and provenance");
    await screenshot("m551-320-runtime-off");
    await click("关闭");
  } finally {
    await app.stop(); app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = previous; await app.start();
  }
}
