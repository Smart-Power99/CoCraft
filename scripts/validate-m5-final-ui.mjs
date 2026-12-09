import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createRoom } from "../server/test/hosted-helpers.mjs";

export async function validateM5Final({ app, owner, upstream, send, evaluate, until, click, fill, screenshot, report, setIntercept, output }) {
  const initialRequests = upstream.requestCount;
  const call = (path, method = "GET", input) => app.call(path, method, input, owner.cookie);
  const faults = new Map();
  const resize = width => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const go = async path => { await send("Page.navigate", { url: app.address + path }); };
  const network = offline => send("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const layout = async label => {
    assert.ok(await evaluate(`document.documentElement.scrollWidth<=innerWidth+1 && Array.from(document.querySelectorAll('dialog[open] input,dialog[open] select,dialog[open] textarea,dialog[open] button,.request-error button')).filter(el=>el.getClientRects().length).every(el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.right<=innerWidth+1})`), label);
    report.checks.push({ label });
  };
  const key = async value => {
    const virtual = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40 }[value];
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", {
      type, key: value, code: value, windowsVirtualKeyCode: virtual,
      ...(value === "Enter" && type === "keyDown" && { text: "\r" }),
    });
  };
  setIntercept(async request => {
    const path = new URL(request.request.url).pathname;
    if (request.request.method === "GET" && faults.get(path)) {
      faults.set(path, faults.get(path) - 1);
      await send("Fetch.failRequest", { requestId: request.requestId, errorReason: "InternetDisconnected" });
    } else await send("Fetch.continueRequest", { requestId: request.requestId });
  });
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/*", requestStage: "Request" }] });
  try {
    await resize(1440);
    await createRoom(app, owner, "已有房间应保留");
    faults.set("/api/setup", 1); await go("/");
    await until('document.querySelector(".request-error")', "boot network failure is visible");
    assert.equal(await evaluate('location.pathname'), "/");
    assert.ok(!await evaluate('Boolean(document.querySelector("input[type=password]"))'));
    await layout("M5.6 boot failure shows a real retry without pretending the session expired");
    await screenshot("m56-desktop-boot-failure");
    await resize(320);
    await layout("M5.6 320px boot failure keeps the title, explanation and recovery inside the paper surface");
    await screenshot("m56-320-boot-failure");
    await click("重试"); await until('document.querySelector(".home")', "boot retry reaches home");
    faults.set("/api/rooms", 1); await go("/");
    await until('document.querySelector(".home .request-error")', "room list failure visible");
    assert.ok(!await evaluate('document.querySelector(".home").textContent.includes("还没有造物间。创建一个")'));
    await resize(320); await pause(200);
    await layout("M5.6 320px room list failure keeps recovery and never becomes a false empty state");
    await screenshot("m56-320-list-failure"); await click("重新读取房间列表");
    await until('Array.from(document.querySelectorAll(".home-room__name")).some(el=>el.textContent.includes("已有房间应保留"))', "room list retry recovers real records");

    // G5-1: use the ordinary home example, create a room and deliver its first actual file.
    await resize(1440); await pause(150);
    await click("创建造物间"); await click("一起做网站");
    await fill(".home-dialog__form input", "首件网页验收"); await click("创建");
    await until('document.querySelector(".studio-stage-head")', "room created from home");
    const room = await evaluate('location.pathname.replace(/^\\/rooms\\//,"/api/rooms/")');
    await click("发起共创");
    const form = 'dialog[aria-label="发起共创"]';
    await until(`document.querySelector(${JSON.stringify(form + " select")})`, "creation form");
    await evaluate(`(() => {const field=Array.from(document.querySelectorAll(${JSON.stringify(form + " label")})).find(el=>el.textContent.startsWith('文件格式')).querySelector('select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,'html');field.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await fill(form + " textarea", "做一份手机可读的活动网页，写明周六上午、南门集合和带一本书参加。");
    await click("发起生成"); const request = await upstream.next();
    assert.match(request.system, /完整 HTML 文件/);
    const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>首件网页</title></head><body><h1>社区书交换</h1><p>周六上午，南门集合，带一本书参加。</p></body></html>';
    request.write("# 首件网页\n\n```html\n" + html + "\n```"); request.done();
    await click("查看作品版本 首件网页");
    await until('document.querySelector("dialog[open] iframe")', "first artifact preview");
    const work = (await call(room + "/stage")).data.works.find(item => item.title === "首件网页");
    const details = (await call(`${room}/works/${work.id}`)).data;
    assert.equal((await call(details.artifact.downloadUrl)).data, html);
    if (output) {
      const { targetInfo } = await send("Target.getTargetInfo");
      await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: output,
        ...(targetInfo.browserContextId && { browserContextId: targetInfo.browserContextId }) }, null);
      await evaluate(`Array.from(document.querySelectorAll('dialog button')).find(el=>el.textContent==='下载作品').scrollIntoView({block:'center',behavior:'instant'})`);
      await pause(100);
      const box = await evaluate(`Array.from(document.querySelectorAll('dialog button')).find(el=>el.textContent==='下载作品').getBoundingClientRect().toJSON()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: box.x+box.width/2, y: box.y+box.height/2, button: "left", clickCount: 1 });
      let saved;
      for (let n = 0; n < 100 && saved === undefined; n++) { try { saved = await readFile(join(output, `cocraft-${work.id}.html`), "utf8"); } catch { await pause(50); } }
      assert.equal(saved, html);
    }
    await click("用这个版本");
    await until('document.querySelector("dialog[open]")?.textContent.includes("取消采用")', "first artifact adopted");
    await screenshot("m56-desktop-first-artifact"); await click("关闭");
    report.checks.push({ label: "G5-1 home example reaches a real HTML preview, saved file, download and explicit adoption without tool configuration" });

    // M5R-20: home, room and private creation across the required widths.
    const roomUrl = await evaluate("location.pathname");
    for (const width of [360, 390, 768, 1024, 1440]) {
      await resize(width); await pause(200);
      const fits = `document.documentElement.scrollWidth<=innerWidth+1`;
      await go("/"); await until('document.querySelector(".home-composer .composer__textarea")', `home renders at ${width}px`);
      assert.ok(await evaluate(fits), `home overflows at ${width}px`);
      await screenshot(`m5r20-home-${width}`);
      await go(roomUrl); await until('document.querySelector(".studio-enter-private, .studio-tabs")', `room renders at ${width}px`);
      assert.ok(await evaluate(fits), `room overflows at ${width}px`);
      await screenshot(`m5r20-room-${width}`);
      await evaluate('document.querySelector(".studio-enter-private")?.click()');
      await until('!document.querySelector("#studio-bench").hidden', `private creation opens at ${width}px`);
      assert.ok(await evaluate(fits), `private creation overflows at ${width}px`);
      await screenshot(`m5r20-private-${width}`);
      await click("返回房间");
      await until('document.querySelector("#studio-bench").hidden', `private creation exits at ${width}px`);
    }
    report.checks.push({ label: "M5R-20 home, room and private creation fit 360/390/768/1024/1440px and exit back to the room" });

    for (const width of [1440, 320]) {
      await resize(width); await pause(200);
      await send("Page.bringToFront");
      await evaluate(`(() => { const s = document.querySelector(".studio-more summary"); if (s && !s.parentElement.open) s.click(); })()`);
      await until('Array.from(document.querySelectorAll("button")).some(el=>el.getClientRects().length&&el.textContent==="发起共创")', "keyboard trigger");
      await evaluate(`Array.from(document.querySelectorAll('button')).find(el=>el.getClientRects().length&&el.textContent==='发起共创').focus()`);
      await key("Enter"); await until('document.querySelector("dialog[open]")?.contains(document.activeElement)', "native dialog owns focus");
      for (let n = 0; n < 12; n++) {
        await key("Tab");
        const focus = await evaluate('({inside:document.querySelector("dialog[open]").contains(document.activeElement),windowFocus:document.hasFocus(),target:document.activeElement?.tagName,modal:document.querySelector("dialog[open]").matches(":modal")})');
        // Native dialog may hand focus to browser chrome (reported as BODY in headless Chrome).
        assert.ok(focus.modal && (focus.inside || focus.target === "BODY" || !focus.windowFocus), JSON.stringify(focus));
      }
      assert.ok(await evaluate(`(() => {document.querySelector('.studio-stage-head button').focus();return document.activeElement!==document.querySelector('.studio-stage-head button')})()`), "native dialog blocks background control focus");
      await evaluate(`document.querySelector('dialog[open] button').focus()`);
      await layout(`M5.6 ${width}px native dialog opens by keyboard and blocks background control focus`);
      await screenshot(`m56-keyboard-${width}`); await key("Escape");
      await until('!document.querySelector("dialog[open]") && document.activeElement?.matches(".studio-more summary")', "Escape restores the real opener");
    }
    await network(true);
    await until('document.querySelector(".studio-live[data-connected=false]")', "real network loss marked");
    await layout("M5.6 320px real offline state retains the adopted artifact"); await screenshot("m56-320-offline");
    assert.ok(await evaluate('document.querySelector("#studio-stage").textContent.includes("首件网页")'));
    await network(false); await until('document.querySelector(".studio-live[data-connected=true]")', "real SSE reconnect");
    report.checks.push({ label: "M5.6 actual offline/online transitions reattach the persistent Room stream and preserve adoption" });
    faults.set("/api/image-config", 1); await go(room.slice(4));
    await until('document.querySelector(".studio-stage-head")', "room reopens before image capability check");
    await evaluate('document.querySelector(".studio-enter-private").click()');
    faults.set("/api/skills", 1);
    await click("开始创作");
    await click("与 AI 对话");
    await click("重新读取房间技能");
    await click("重试图片创作");
    await until('!Array.from(document.querySelectorAll("button")).some(el=>el.textContent==="重试图片创作")', "image configuration failure is recoverable even when disabled");
    assert.equal(await evaluate('document.querySelectorAll(".studio-image").length'), 0, "unconfigured image support never becomes a fake action");
    report.checks.push({ label: "M5.6 image configuration request failure stays visible and retries the actual capability endpoint" });
    await go("/rooms/" + randomUUID());
    await until('document.querySelector(".interception [role=alert]")', "unavailable Room has explicit access recovery");
    await layout("M5.6 320px unavailable or unauthorized Room offers return to the room list");
    await screenshot("m56-320-permission"); await click("回到房间列表");

    // The fixture supplies a real approval-bound tool; only its status whitelist reaches the transcript.
    const chat = (await call("/api/me/chats", "POST", {})).data.chat;
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await go(`/chats/${chat.id}`); await until('document.querySelector(".composer__textarea")', "private creation dialogue");
    for (const decision of ["denied", "approved"]) {
      await fill(".composer__textarea", "请读取本次受控创作资料"); await click("发送");
      const model = await upstream.next();
      assert.ok(model.body.tools.some(tool => tool.function.name === "review_private_material"));
      model.chunk({ reasoning_content: "PRIVATE_RAW_REASONING_M56" });
      model.tools(["review_private_material", { purpose: "PRIVATE_TOOL_ARGUMENT_M56" }]);
      await until('document.querySelector(".run-wait__actions")', "approval is visible outside progress disclosure");
      await evaluate(`document.querySelector('.run-tasks').open=true`);
      await until('document.querySelector(".run-tool-progress summary")?.textContent.includes("0/1")', "durable pending tool progress");
      assert.ok(!await evaluate('document.body.textContent.includes("PRIVATE_RAW_REASONING_M56")'));
      assert.ok(!await evaluate('document.body.textContent.includes("PRIVATE_TOOL_ARGUMENT_M56")'));
      await screenshot(`m56-320-${decision}-approval`);
      await click(decision === "approved" ? "批准读取" : "拒绝");
      const continuation = await upstream.next();
      if (decision === "denied") {
        await until('document.querySelector(".composer-wrap > [role=alert]")?.textContent.includes("部分工具未完成")', "tool denial highlighted outside collapsed task list");
      } else {
        await until('document.querySelector(".run-tool-progress summary")?.textContent.includes("1/1")', "real tool completion received through Run SSE");
        assert.match(JSON.stringify(continuation.body.messages), /UI_APPROVAL_PRIVATE_FIXTURE/);
        assert.ok(!await evaluate('document.body.textContent.includes("UI_APPROVAL_PRIVATE_FIXTURE")'));
      }
      await layout(`M5.6 320px ${decision} tool progress follows real events without displaying private arguments or results`);
      await screenshot(`m56-320-${decision}-progress`);
      continuation.write(decision === "approved" ? "已完成可见的创作摘要。" : "这次没有读取资料，可继续说明想法。"); continuation.done();
      await until('!document.querySelector(".run-tasks")', "terminal task removed");
    }
    assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'));
    report.checks.push({ label: "M5.6 reduced motion retains real pending, denied, completed and terminal task feedback" });
    faults.set("/api/skill-packages/personal", 1); await go("/settings?section=skills");
    await click("重试");
    await until('document.querySelector("#settings-skills")?.textContent.includes("此范围还没有安装技能")', "skill load failure retries into a genuine empty state");
    await layout("M5.6 320px skill loading errors recover without masquerading as an empty catalog");
    await screenshot("m56-320-skills-recovered");
    faults.set("/api/mcp/servers", 1); await go("/settings?section=mcp");
    await until('document.querySelector("#settings-mcp .request-error")', "integration load failure visible");
    assert.ok(await evaluate(`Array.from(document.querySelectorAll('#settings-mcp button')).find(el=>el.textContent.includes('添加连接')).disabled`));
    await screenshot("m56-320-connections-error"); await click("重试");
    await until('document.querySelector("#settings-mcp")?.textContent.includes("此范围还没有连接")', "integration retry reaches real empty state");
    await layout("M5.6 320px external connection loading errors recover and guard stale edits");
    const { nodes } = await send("Accessibility.getFullAXTree");
    const controls = nodes.filter(node => !node.ignored && ["button", "textbox", "combobox"].includes(node.role?.value));
    assert.ok(controls.length > 0);
    assert.deepEqual(controls.filter(node => !node.name?.value?.trim()).map(node => node.role.value), []);
    report.checks.push({ label: "M5.6 Chrome accessibility tree exposes names for visible settings controls", controls: controls.length });
    const systemScheme = value => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    const themed = value => until(`document.documentElement.dataset.scheme === ${JSON.stringify(value)}`, `theme ${value}`);
    const themeControl = "#settings-theme";
    const chooseTheme = async label => {
      await evaluate(`document.querySelector("${themeControl}").focus()`);
      await key("ArrowDown");
      const popup = 'document.querySelector(".settings-select-popup[data-open]")';
      await until(`${popup} && getComputedStyle(${popup}).transform === "none"`, "theme menu opens from the keyboard");
      const point = await evaluate(`(() => {
        const option = [...${popup}.querySelectorAll('[role="option"]')].find(item => item.textContent.trim() === ${JSON.stringify(label)});
        const rect = option.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
      await until(`document.querySelector("${themeControl}")?.textContent.trim() === ${JSON.stringify(label)}`, "theme selection applied");
    };
    const contrast = () => evaluate(`(() => {
      const style = getComputedStyle(document.documentElement);
      const luminance = name => style.getPropertyValue(name).trim().slice(1).match(/../g)
        .map(hex => parseInt(hex, 16) / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((total, v, i) => total + v * [0.2126, 0.7152, 0.0722][i], 0);
      const pairs = ['--foreground','--muted-foreground','--link','--danger-text','--warning-text','--success-text']
        .flatMap(text => ['--background','--surface','--surface-raised'].map(surface => [text, surface, 4.5]));
      pairs.push(['--primary-foreground', '--primary', 4.5], ['--control-border','--background',3], ['--control-border','--surface',3]);
      return pairs.map(([text, surface, minimum]) => {
        const a = luminance(text), b = luminance(surface);
        return { text, surface, minimum, ratio: (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05) };
      });
    })()`);
    await systemScheme("light");
    await go("/settings?section=appearance");
    await until(`document.querySelector("${themeControl}")?.textContent.trim() === "跟随系统"`, "appearance settings");
    await themed("light");
    const light = await contrast();
    await resize(1440);
    await until('document.querySelector(".settings-navigation")?.getBoundingClientRect().width >= 192', "desktop navigation settles");
    await screenshot("m5r-light-appearance-1440");
    await systemScheme("dark");
    await themed("dark");
    const dark = await contrast();
    assert.ok([...light, ...dark].every(item => item.ratio >= item.minimum), JSON.stringify({ light, dark }));
    await chooseTheme("浅色"); await themed("light");
    await send("Page.reload");
    await until(`document.querySelector("${themeControl}")?.textContent.trim() === "浅色"`, "light choice survives refresh");
    await themed("light");
    await chooseTheme("深色"); await themed("dark");
    await resize(390);
    await screenshot("m5r-dark-appearance-390");
    await go(room.slice(4));
    await until('document.querySelector(".studio-stage .work-frame")', "dark room with adopted HTML");
    await themed("dark");
    for (const width of [360, 390, 768, 1024, 1440]) {
      await resize(width);
      await until(`innerWidth === ${width}`, "viewport resized");
      await pause(250);
      assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), `Room overflow at ${width}px`);
      if (width === 390 || width === 1440) await screenshot(`m5r-dark-room-${width}`);
    }
    await go("/settings?section=appearance");
    await until(`document.querySelector("${themeControl}")?.textContent.trim() === "深色"`, "dark preference persisted across navigation");
    await systemScheme("light"); await themed("dark");
    await chooseTheme("跟随系统"); await themed("light");
    report.checks.push({ label: "M5R appearance switches, persists, follows system and meets text/control contrast", light, dark });
    assert.equal(upstream.requestCount - initialRequests, 5, "one artifact and two human-in-the-loop requests, with exactly one continuation each");
  } finally {
    await network(false); await send("Emulation.setEmulatedMedia", { features: [] }); await send("Fetch.disable"); setIntercept(undefined);
  }
}
