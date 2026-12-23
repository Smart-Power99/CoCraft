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
    fauxAssistantMessage(
      ["brief.md", "sample.html", "a.txt"].map((filename) =>
        fauxToolCall("text_create", { filename, content: "原文" }),
      ),
      { stopReason: "toolUse" },
    ),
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
