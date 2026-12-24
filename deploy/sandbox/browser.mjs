import { setTimeout, clearTimeout } from "node:timers";
import { chromium } from "playwright-core";
import { createServer } from "node:net";
import { rmSync } from "node:fs";

const path = "/socket/browser.sock";
rmSync(path, { force: true });
let busy = false;
createServer((socket) => {
  socket.on("error", () => socket.destroy());
  socket.setTimeout(21000, () => socket.destroy());
  if (busy) {
    socket.end("{}");
    return;
  }
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", async (chunk) => {
    buffer += chunk;
    if (buffer.length > 13000000) {
      socket.destroy();
      return;
    }
    if (!buffer.includes("\n")) return;
    socket.pause();
    if (busy) {
      socket.end("{}");
      return;
    }
    busy = true;
    // A stuck renderer must be discarded with its entire container.
    const watchdog = setTimeout(() => process.exit(1), 18000);
    try {
      const request = JSON.parse(buffer);
      if (
        typeof request.html !== "string" ||
        !Array.isArray(request.steps) ||
        request.steps.length > 10
      )
        throw Error();
      socket.end(await review(request));
    } catch {
      socket.end("{}");
    } finally {
      clearTimeout(watchdog);
      busy = false;
    }
  });
}).listen(path);

async function review({ html, steps, vision, images }) {
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--disable-dev-shm-usage"],
  });
  const errors = [];
  const shots = [];
  const views = [];
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  try {
    for (const width of [1280, 390]) {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        offline: true,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
      await context.route("**/*", (route) => route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(1400);
      const fail = (msg) => {
        if (errors.length < 6) errors.push(width + "px " + msg.slice(0, 250));
      };
      page.on("pageerror", (err) => fail(err.message));
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("img-src")) fail(msg.text());
      });
      try {
        await page.setContent(
          '<iframe sandbox="allow-scripts" style="position:fixed;inset:0;width:100%;height:100%;border:none"></iframe>',
        );
        const frame = page.frames()[1];
        // Resolve only explicitly supplied images in an inert document before scripts run.
        const source =
          images && Object.keys(images).length
            ? await page.evaluate(
                ({ html, images }) => {
                  const doc = globalThis.document.implementation.createHTMLDocument("");
                  doc.documentElement.innerHTML = html;
                  for (const img of doc.querySelectorAll("img[src]")) {
                    const ref = img.getAttribute("src").split(/[?#]/)[0];
                    if (!ref || ref.startsWith("/") || ref.includes(":")) continue;
                    let name;
                    try {
                      name = decodeURIComponent(ref).split("/").at(-1);
                    } catch {
                      continue;
                    }
                    if (!Object.hasOwn(images, name)) continue;
                    img.removeAttribute("srcset");
                    img.removeAttribute("loading");
                    img.src = images[name];
                  }
                  return doc.documentElement.outerHTML;
                },
                { html, images },
              )
            : html;
        await page.locator("iframe").evaluate(
          (el, src) =>
            new Promise((resolve) => {
              el.onload = () => resolve(true);
              el.srcdoc = src;
            }),
          '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
            policy +
            '">' +
            source,
        );
        const inspect = async () => {
          await page.waitForTimeout(140);
          if (!(await frame.evaluate(() => globalThis.location.href.startsWith("about:srcdoc"))))
            throw Error("页面意外跳转");
          const state = await frame.evaluate(() => {
            const root = globalThis.document.documentElement;
            return {
              height: root.scrollHeight,
              scrollY: globalThis.scrollY,
              missingImages: Array.from(globalThis.document.images).filter(
                (img) => !img.naturalWidth,
              ).length,
              overflow: root.scrollWidth - root.clientWidth,
              text: globalThis.document.body.innerText.slice(0, 350),
            };
          });
          if (state.overflow > 1) fail("横向溢出 " + state.overflow + "px");
          views.push({ width, ...state });
        };
        await inspect();
        for (const [i, step] of steps.entries()) {
          try {
            const el = frame.locator("css=" + step.selector);
            if (step.action === "click") await el.click();
            else if (step.action === "fill") await el.fill(step.value);
            else if (step.action === "press") await el.press(step.value);
            else if (step.action === "select") await el.selectOption({ value: step.value });
            else if (step.action === "reveal") await el.scrollIntoViewIfNeeded();
            else if (step.action === "visible" || step.action === "hidden")
              await el.waitFor({ state: step.action });
            else if (step.action === "expect" && step.value?.trim()) {
              await el.waitFor({ state: "visible" });
              await frame.waitForFunction(
                ({ selector, value }) =>
                  globalThis.document.querySelector(selector)?.innerText?.includes(value),
                step,
              );
            } else throw Error("缺少预期文字");
          } catch (e) {
            fail("步骤 " + (i + 1) + " " + step.selector + " " + e.message.split("\n")[0]);
            break;
          }
        }
        if (steps.length) await inspect();
        if (vision)
          shots.push(
            (
              await page.screenshot({
                type: "jpeg",
                quality: 55,
                animations: "disabled",
                timeout: 1800,
              })
            ).toString("base64"),
          );
      } catch (e) {
        fail(e.message);
      } finally {
        await context.close();
      }
    }
    return JSON.stringify({
      exitCode: errors.length ? 1 : 0,
      stdout: JSON.stringify({ views, shots }),
      stderr: errors.join("\n"),
    });
  } finally {
    await browser.close();
  }
}
