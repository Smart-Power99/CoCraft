import { it, expect } from "vitest";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { SessionFile } from "@cocraft/protocol";
import { PDFDocument } from "pdf-lib";
import { setup } from "./helpers.ts";
import { readPdfPage } from "../src/attachment-readers.ts";
import { writePdf, creationTools } from "../src/creation-tools.ts";
import { SessionFiles } from "../src/session-files.ts";
import sharp from "sharp";

it("creates Chinese PDFs and preserves other pages on replacement", async () => {
  for (const placeholder of [
    "占位x12",
    "占位占位",
    "占位内容",
    "（临时文件，可忽略）",
    "placeholder",
  ]) {
    await expect(writePdf(undefined, "create", undefined, placeholder)).rejects.toThrow(/占位/);
  }
  const original = Buffer.from(await writePdf(undefined, "create", undefined, "中文说明 PDF"));
  const appended = Buffer.from(await writePdf(original, "append", undefined, "第二页"));
  const updated = Buffer.from(await writePdf(appended, "replace", 1, "修改后"));
  expect((await PDFDocument.load(updated)).getPageCount()).toBe(2);
  expect(JSON.stringify(await readPdfPage(updated, 1))).toContain("修改后");
  expect(JSON.stringify(await readPdfPage(updated, 2))).toContain("第二页");
  expect(
    (await PDFDocument.load(await writePdf(updated, "delete", 1, undefined))).getPageCount(),
  ).toBe(1);
}, 20000);

it("installs a skill, creates and revises downloadable text copies and rejects deleted skills", async () => {
  const t = await setup({ office: true });
  const id = await t.createSession();
  const source = "---\nname: studio\ndescription: >\n  Draft a report\n---\nUse Markdown.";
  const install = await t.app.inject({ method: "POST", url: "/skills", payload: { source } });
  expect(install.statusCode, install.body).toBe(200);
  expect((await t.app.inject({ url: "/skills" })).body).not.toContain("Use Markdown");
  t.faux.setResponses([
    (ctx) => {
      expect(JSON.stringify(ctx)).toContain("多文件工程");
      expect(JSON.stringify(ctx)).toContain("Use Markdown.");
      expect(JSON.stringify(ctx)).not.toContain('"name":"image_gen"');
      return fauxAssistantMessage(
        ["brief.md", "sample.html", "a.txt"].map((filename) =>
          fauxToolCall("text_create", { filename, content: "原文" }),
        ),
        { stopReason: "toolUse" },
      );
    },
    fauxAssistantMessage("done"),
  ]);
  const run = await t.startRun(id, { input: "write", skillId: "user-studio" });
  expect((await t.finishedRun(run.json().id)).status).toBe("succeeded");
  const root = "/sessions/" + id + "/files/";
  const files = async () => (await t.app.inject({ url: root })).json().files as SessionFile[];
  expect((await files()).map((file) => file.kind).sort()).toEqual(["html", "text", "text"]);
  t.faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall("text_replace", { fileId: "brief.md", find: "原文", replace: "修订 $&" })],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ]);
  const edit = await t.startRun(id, { input: "edit", skillId: "text" });
  expect((await t.finishedRun(edit.json().id)).status).toBe("succeeded");
  const output = (await files()).find((file) => file.runId === edit.json().id)!;
  expect((await t.app.inject({ url: root + output.id })).body).toBe("修订 $&");
  expect((await t.app.inject({ method: "DELETE", url: "/skills/user-studio" })).statusCode).toBe(
    204,
  );
  expect((await t.startRun(id, { input: "try", skillId: "user-studio" })).statusCode).toBe(400);
});

it("saves validated image bytes and blocks untrusted addresses", async () => {
  const t = await setup({ office: true });
  const sessionId = await t.createSession();
  const run = await t.store.createRun({ sessionId, model: "faux/alpha" });
  const png = await sharp({ create: { width: 3, height: 3, channels: 3, background: "red" } })
    .png()
    .toBuffer();
  const files = new SessionFiles(t.db);
  const image = creationTools(files, run, {
    listImageProfiles: () => [{ key: "sample", name: "sample" }],
    generateImage: async () => ({ src: "data:image/png;base64," + png.toString("base64") }),
  }).find((t) => t.name === "image_gen")!;
  await image.execute("one", { prompt: "red" } as never);
  const [output] = await files.list(sessionId);
  expect((await files.get(sessionId, output!.id)).bytes).toEqual(png);
  for (const url of ["http://127.0.0.1/mcp", "https://localhost/mcp", "file:///tmp/foo"]) {
    expect(
      (await t.app.inject({ method: "POST", url: "/mcp", payload: { id: "example", url } }))
        .statusCode,
    ).toBe(400);
  }
  expect(
    (
      await t.app.inject({
        method: "POST",
        url: "/skills/preview",
        payload: { url: "https://example.org/raw" },
      })
    ).statusCode,
  ).toBe(400);
});

it("persists app and skill switches and enforces them before run admission", async () => {
  const t = await setup({ office: true });
  const session = await t.createSession();
  const patch = async (key: string, enabled: boolean) =>
    t.app.inject({ method: "PATCH", url: "/plugins/" + key, payload: { enabled } });
  expect((await patch("app-images", false)).statusCode).toBe(204);
  await t.extensions.load();
  expect(t.extensions.allowTool("image_gen")).toBe(false);
  expect((await t.app.inject({ url: "/skills" })).body).not.toContain("imagegen");
  expect((await t.startRun(session, { input: "render", skillId: "imagegen" })).statusCode).toBe(
    400,
  );
  await patch("app-images", true);
  await patch("skill-imagegen", false);
  expect(t.extensions.allowTool("image_gen")).toBe(true);
  expect((await t.startRun(session, { input: "render", skillId: "imagegen" })).statusCode).toBe(
    400,
  );
  await patch("skill-imagegen", true);
  expect((await t.app.inject({ url: "/skills" })).body).toContain("imagegen");
});

it("edits only session images, passing actual bytes and saving a new file", async () => {
  const t = await setup({ office: true });
  const sessionId = await t.createSession(),
    other = await t.createSession();
  const run = await t.store.createRun({ sessionId, model: "faux/alpha" });
  const files = new SessionFiles(t.db);
  const png = async (background: string) =>
    sharp({ create: { width: 3, height: 3, channels: 3, background } })
      .png()
      .toBuffer();
  const original = await png("red"),
    edited = await png("green");
  const source = await files.upload(sessionId, "a".repeat(32), "red.png", original);
  await files.upload(other, "b".repeat(32), "private.png", original);
  await files.upload(sessionId, "c".repeat(32), "text.txt", Buffer.from("hello"));
  let count = 0;
  const tool = creationTools(files, run, {
    listImageProfiles: () => [{ key: "test", name: "test" }],
    generateImage: async (_, __, refs) => {
      count++;
      expect(refs?.[0]?.type).toBe("image/png");
      expect(Buffer.from(await refs![0]!.arrayBuffer())).toEqual(original);
      return { src: "data:image/png;base64," + edited.toString("base64") };
    },
  }).find((t) => t.name === "image_gen")!;
  const edit = (id: string) => tool.execute("edit", { prompt: "green", imageIds: [id] } as never);
  await expect(edit("private.png")).rejects.toThrow();
  await expect(edit("text.txt")).rejects.toThrow();
  await edit(source.id);
  expect(count).toBe(1);
  const output = (await files.list(sessionId)).find((f) => f.runId === run.id)!;
  expect((await files.get(sessionId, output.id)).bytes).toEqual(edited);
  expect((await files.get(sessionId, source.id)).bytes).toEqual(original);
});

it("records each edit attempt independently of the final reply", async () => {
  const t = await setup({ office: true }),
    session = await t.createSession();
  const files = new SessionFiles(t.db);
  const call = (fileId: string, find: string) =>
    fauxAssistantMessage(fauxToolCall("text_replace", { fileId, find, replace: "正确标题" }), {
      stopReason: "toolUse",
    });
  for (const same of [true, false]) {
    const name = same ? "a.html" : "b.html";
    await files.upload(session, (same ? "a" : "b").repeat(32), name, Buffer.from("<h1>标题</h1>"));
    t.faux.setResponses([
      call(same ? name : "other.html", "不存在"),
      call(name, "标题"),
      fauxAssistantMessage("已修订"),
    ]);
    const run = await t.startRun(session, { input: "修改标题", skillId: "text" });
    const id = run.json().id;
    expect((await t.finishedRun(id)).status).toBe("succeeded");
    const events = await t.store.listEvents(id, 0);
    expect(events.filter((e) => e.type === "tool.completed").map((e) => e.data.isError)).toEqual([
      true,
      false,
    ]);
    const output = (await files.list(session)).find((f) => f.runId === id);
    expect((await files.get(session, output!.id)).bytes.toString()).toContain("正确标题");
  }
}, 15000);

it("stops consecutive PDF placeholder calls and allows a corrected draft", async () => {
  const t = await setup({ office: true });
  const session = await t.createSession();
  const pdf = (text: string) =>
    fauxAssistantMessage(
      fauxToolCall("pdf_write", { action: "create", filename: "预算.pdf", text }),
      { stopReason: "toolUse" },
    );
  const send = async () =>
    t.finishedRun((await t.startRun(session, { input: "生成预算 PDF" })).json().id);
  const files = new SessionFiles(t.db);
  t.faux.setResponses([
    pdf("占位x8"),
    pdf("占位x9"),
    pdf("占位x10"),
    pdf("不应落盘"),
    fauxAssistantMessage("结束"),
  ]);
  await send();
  expect(await files.list(session)).toHaveLength(0);
  t.faux.setResponses([pdf("占位x8"), pdf("预算合计 500 元"), fauxAssistantMessage("完成")]);
  expect((await send()).status).toBe("succeeded");
  expect(await files.list(session)).toHaveLength(1);
}, 15000);

it("retries broken HTML in the same run and saves only the checked result", async () => {
  const { createServer } = await import("node:net");
  const { randomUUID } = await import("node:crypto");
  const path = "/tmp/cocraft-" + randomUUID() + ".sock";
  const requests: string[] = [];
  const server = createServer((socket) => {
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk;
      if (!buf.endsWith("\n")) return;
      const request = JSON.parse(buf);
      requests.push(request.html);
      socket.end(
        JSON.stringify({
          exitCode: requests.length === 1 ? 1 : 0,
          stderr: "390px 步骤 2 未通过",
          stdout: JSON.stringify({
            views: [{ width: 1280 }, { width: 390 }],
            shots: request.vision ? ["/9j/AA==", "/9j/AA=="] : [],
          }),
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const { vi } = await import("vitest");

  vi.stubEnv("COCRAFT_BROWSER_SOCKET", path);
  try {
    const t = await setup({ office: true });
    const id = await t.createSession();
    const call = (value: string) =>
      fauxAssistantMessage(
        [
          fauxToolCall("text_create", {
            filename: "test.html",
            content: "<button onclick=\"this.textContent='" + value + "'\">添加</button>",
            checks: [
              { action: "click", selector: "button" },
              { action: "expect", selector: "button", value: "已添加" },
            ],
          }),
        ],
        { stopReason: "toolUse" },
      );
    t.faux.setResponses([call("坏"), call("已添加"), fauxAssistantMessage("已完成")]);
    const run = await t.startRun(id, {
      input: "制作 test.html",
      skillId: "html",
      interactive: true,
    });
    expect((await t.finishedRun(run.json().id)).status).toBe("succeeded");
    expect(requests).toHaveLength(2);
    const root = "/sessions/" + id + "/files/";
    const files = (await t.app.inject({ url: root })).json().files;
    expect(files).toHaveLength(1);
    expect((await t.app.inject({ url: root + files[0].id })).body).toBe(requests[1]);
    const { attachmentTools } = await import("../src/attachment-tools.ts");
    const store = new SessionFiles(t.db);
    const review = attachmentTools(store, id, false).find((x) => x.name === "read_attachment")!;
    const args = { fileId: files[0].id, checks: [{ action: "visible", selector: "button" }] };
    const result = await review.execute("review", args as never);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"passed":true') });
    expect(requests[2]).toBe(requests[1]);
    const other = await t.createSession();
    const foreign = await store.output(
      other,
      (await t.store.createRun({ sessionId: other, model: "faux/alpha" })).id,
      "private",
      "png",
      await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } })
        .png()
        .toBuffer(),
    );
    await expect(
      review.execute("private", { ...args, imageIds: [foreign.id] } as never),
    ).rejects.toThrow();
    expect(requests).toHaveLength(3);
    expect(await store.list(id)).toHaveLength(1);
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
});

it("reads source lines and applies disjoint Pi edits as one version", async () => {
  const t = await setup({ office: true });
  const sessionId = await t.createSession();
  const run = await t.store.createRun({ sessionId, model: "faux/alpha" });
  const files = new SessionFiles(t.db);
  const original = await files.output(
    sessionId,
    run.id,
    "demo.txt",
    "text",
    Buffer.from("first\r\nkeep\r\nlast"),
  );
  const { attachmentTools } = await import("../src/attachment-tools.ts");
  const part = await attachmentTools(files, sessionId, false)
    .find((t) => t.name === "read_attachment")!
    .execute("r", { fileId: original.id, line: 2, limit: 1 } as never);
  expect(part.content[0]).toMatchObject({ text: expect.stringMatching(/^keep\s+.*line=3/) });
  const edit = creationTools(files, run).find((t) => t.name === "text_replace")!;
  const change = (a: string, b: string) =>
    edit.execute("e", {
      fileId: original.id,
      edits: [
        { oldText: a, newText: "A" },
        { oldText: b, newText: "B" },
      ],
    } as never);
  await expect(change("first", "missing")).rejects.toThrow();
  expect(await files.list(sessionId)).toHaveLength(1);
  const result = await change("first", "last");
  const file = JSON.parse((result.content[0] as { text: string }).text);
  expect(file.parentId).toBe(original.id);
  expect((await files.get(sessionId, file.id)).bytes.toString()).toBe("A\r\nkeep\r\nB");
  expect(await files.list(sessionId)).toHaveLength(2);
});

it("reviews a generated image through the selected imagegen skill without regenerating it", async () => {
  const t = await setup({ office: true, vision: true });
  const sessionId = await t.createSession();
  const files = new SessionFiles(t.db);
  const first = await t.store.createRun({ sessionId, model: "faux/alpha" });
  const png = await sharp({ create: { width: 100, height: 80, channels: 3, background: "red" } })
    .png()
    .toBuffer();
  const generator = creationTools(files, first, {
    listImageProfiles: () => [{ key: "sample", name: "sample" }],
    generateImage: async () => ({ src: "data:image/png;base64," + png.toString("base64") }),
  }).find((t) => t.name === "image_gen")!;
  await generator.execute("generate", { prompt: "red" } as never);
  const generated = (await files.list(sessionId))[0]!;
  const { attachmentTools } = await import("../src/attachment-tools.ts");
  const view = attachmentTools(files, sessionId, true).find((t) => t.name === "view_attachment")!;
  const region = { x: 50, y: 25, width: 50, height: 50 };
  const result = await view.execute("crop", { fileId: generated.id, region } as never);
  const block = result.content[1]!;
  if (block.type !== "image") throw Error("missing image");
  expect(await sharp(Buffer.from(block.data, "base64")).metadata()).toMatchObject({
    width: 50,
    height: 40,
  });
  await expect(
    view.execute("bad", { fileId: generated.id, region: { ...region, width: 60 } } as never),
  ).rejects.toThrow(/范围/);
  await t.store.failInterruptedRuns();
  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("view_attachment", { fileId: generated.id, region }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("已检查"),
  ]);
  const run = await t.startRun(sessionId, { input: "核对刚生成的图片", skillId: "imagegen" });
  expect((await t.finishedRun(run.json().id)).status).toBe("succeeded");
  const calls = (await t.store.listEvents(run.json().id, 0)).filter(
    (e) => e.type === "tool.completed",
  );
  expect(calls.map((c) => c.data.isError)).toEqual([false]);
  expect(await files.list(sessionId)).toHaveLength(1);
});

it("builds a portable multi-file page, edits its imported copy and rejects broken changes", async () => {
  const { createServer } = await import("node:net");
  const { randomUUID } = await import("node:crypto");
  const { vi } = await import("vitest");
  const path = "/tmp/cc-" + randomUUID() + ".sock";
  let failBrowser = false;
  const observed: unknown[] = [];
  const server = createServer((s) => {
    let data = "";
    s.on("data", (chunk) => {
      data += chunk;
      if (data.endsWith("\n")) {
        observed.push(JSON.parse(data).steps);
        s.end(
          JSON.stringify({
            exitCode: failBrowser ? 1 : 0,
            stderr: "",
            stdout: JSON.stringify({ views: [{ width: 1280 }, { width: 390 }], shots: [] }),
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  vi.stubEnv("COCRAFT_BROWSER_SOCKET", path);
  try {
    const t = await setup({ office: true });
    const store = new SessionFiles(t.db);
    const sessionId = await t.createSession();
    const second = await t.createSession();
    const run = await t.store.createRun({ sessionId, model: "faux/alpha" });
    const create = creationTools(store, run).find((t) => t.name === "text_create")!;
    await create.execute("write", {
      filename: "app.html",
      content: "<html><head></head><body><main></main></body></html>",
      files: [
        {
          path: "main.ts",
          content:
            "import './style.css'; import {value} from './lib/state';document.querySelector('main').textContent=value",
        },
        { path: "lib/state.ts", content: "export const value:string='before'" },
        { path: "style.css", content: "main{color:red}\n" + "/* needle */\n".repeat(25) },
      ],
    } as never);
    const file = (await store.list(sessionId))[0]!;
    const { attachmentTools } = await import("../src/attachment-tools.ts");
    const read = attachmentTools(store, sessionId, false).find(
      (t) => t.name === "read_attachment",
    )!;
    const search = async (args: object) => {
      const r = await read.execute("search", {
        fileId: file.id,
        search: "value",
        ...args,
      } as never);
      const part = r.content[0]!;
      if (part.type !== "text") throw Error();
      return JSON.parse(part.text);
    };
    expect(await search({})).toMatchObject({
      matches: [
        { path: "main.ts", line: 1 },
        { path: "lib/state.ts", line: 1 },
      ],
      nextOffset: null,
    });
    expect((await search({ offset: 1 })).matches).toHaveLength(1);
    expect((await search({ path: "style.css" })).matches).toEqual([]);
    await expect(search({ path: "../style.css" })).rejects.toThrow();
    await expect(search({ checks: [] })).rejects.toThrow();
    const firstPage = await search({ search: "needle" });
    expect(firstPage.matches).toHaveLength(24);
    expect(firstPage.nextOffset).toBe(24);
    expect(await search({ search: "needle", offset: firstPage.nextOffset })).toMatchObject({
      matches: [{ path: "style.css", line: 26, column: 4 }],
      nextOffset: null,
    });
    const old = (await store.get(sessionId, file.id)).bytes.toString();
    expect(old).toContain("before");
    expect(old).toContain("color: red");
    await store.copy(sessionId, second, file.id, []);
    const copy = (await store.list(second))[0]!;
    const edit = creationTools(
      store,
      await t.store.createRun({ sessionId: second, model: "faux/alpha" }),
    ).find((t) => t.name === "text_replace")!;
    const change = (replace: string) =>
      edit.execute("edit", {
        fileId: copy.id,
        path: "lib/state.ts",
        find: "'before'",
        replace,
      } as never);
    await expect(change("invalid(")).rejects.toThrow();
    await expect(change("require('node:fs')")).rejects.toThrow();
    expect(await store.list(second)).toHaveLength(1);
    await change("'after'");
    const next = (await store.list(second)).find((f) => f.parentId === copy.id)!;
    const { unpack } = await import("../src/code-project.ts");
    const updated = (await store.get(second, next.id)).bytes.toString();
    expect(updated).toContain("after");
    expect(unpack(updated)?.files[1]?.content).toContain("'after'");
    const patch = (path: string, oldText: string, newText: string) => ({
      path,
      edits: [{ oldText, newText }],
    });
    const batch = (...patches: ReturnType<typeof patch>[]) =>
      edit.execute("batch", { fileId: next.id, patches } as never);
    const css = patch("style.css", "red", "blue");
    await expect(batch(css, css)).rejects.toThrow("路径");
    await expect(batch(css, patch("lib/state.ts", "before", "again"))).rejects.toThrow(
      "lib/state.ts",
    );
    await expect(batch(css, patch("lib/state.ts", "'after'", "invalid("))).rejects.toThrow();
    expect(await store.list(second)).toHaveLength(2);
    await batch(
      css,
      patch("index.html", "<main>", "<main id='app'>"),
      patch("lib/state.ts", "after", "final"),
    );
    const versions = await store.list(second);
    expect(versions).toHaveLength(3);
    const latest = versions.find((v) => v.parentId === next.id)!;
    const result = unpack((await store.get(second, latest.id)).bytes.toString())!;
    expect(result.index).toContain("id='app'");
    expect(result.files[1]?.content).toContain("final");
    expect(result.files[2]?.content).toContain("blue");
    const refactor = (options: object) =>
      edit.execute("refactor", { fileId: latest.id, ...options } as never);
    const moves = [{ from: "lib/state.ts", to: "state.ts" }];
    await expect(refactor({ moves })).rejects.toThrow();
    await expect(refactor({ moves: [{ from: "style.css", to: "main.ts" }] })).rejects.toThrow(
      "路径",
    );
    await expect(refactor({ remove: ["style.css"] })).rejects.toThrow();
    expect(await store.list(second)).toHaveLength(3);
    await refactor({
      moves,
      remove: ["style.css"],
      files: [{ path: "new.css", content: "main{color:green}" }],
      patches: [
        patch(
          "main.ts",
          "import './style.css'; import {value} from './lib/state'",
          "import './new.css'; import {value} from './state'",
        ),
        patch("lib/state.ts", "final", "done"),
      ],
    });
    const child = (await store.list(second)).find((v) => v.parentId === latest.id)!;
    const modules = unpack((await store.get(second, child.id)).bytes.toString())!.files;
    expect(modules.map((f) => f.path).sort()).toEqual(["main.ts", "new.css", "state.ts"]);
    expect(modules.find((f) => f.path === "state.ts")?.content).toContain("done");
    const checks = [
      { action: "click", selector: "main" },
      { action: "visible", selector: "main" },
    ];
    const retry = (extra: object) =>
      edit.execute("retry", {
        fileId: child.id,
        path: "new.css",
        find: "green",
        replace: "pink",
        ...extra,
      } as never);
    failBrowser = true;
    await expect(retry({ checks })).rejects.toThrow("页面测试失败");
    expect(await store.list(second)).toHaveLength(4);
    failBrowser = false;
    await retry({});
    expect(observed.slice(-2)).toEqual([checks, checks]);
    expect(await store.list(second)).toHaveLength(5);
    expect((await store.get(second, next.id)).bytes.toString()).toBe(updated);
    expect((await store.get(sessionId, file.id)).bytes.toString()).toBe(old);
  } finally {
    vi.unstubAllEnvs();
    server.close();
  }
}, 30000);
