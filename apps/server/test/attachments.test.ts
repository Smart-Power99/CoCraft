import type { Run, SessionFile } from "@cocraft/protocol";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import JSZip from "jszip";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { SessionFiles } from "../src/session-files.ts";
import { setup } from "./helpers.ts";

function documentPdf() {
  const drawing = "0 0.5 0 rg 20 20 80 60 re f BT /F1 12 Tf 10 100 Td (Quarterly PDF) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 140] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset.toString().padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    body +
      "xref\n0 6\n0000000000 65535 f \n" +
      offsets.join("") +
      `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`,
  );
}

async function presentationDeck() {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types/>");
  zip.file(
    "ppt/presentation.xml",
    '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>',
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
  );
  for (const number of [1, 2]) {
    zip.file(
      `ppt/slides/slide${number}.xml`,
      `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>幻灯片 ${number} &amp; 内容</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:sld>`,
    );
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

it("uploads large HTML, PDF, slides and images and reads them through Pi tools", async () => {
  const t = await setup({ office: true, vision: true });
  const sessionId = await t.createSession();
  const path = `/sessions/${sessionId}/files/`;
  const html =
    "<html><head><title>metadata</title></head><body><h1>预算 &amp; 目标</h1><script>ignoredScript()</script><p>" +
    "x".repeat(9 * 1024 * 1024) +
    "</p></body></html>";
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "orange" } })
    .png()
    .toBuffer();
  const inputs = [
    { name: "分析.html", bytes: Buffer.from(html), kind: "html" },
    { name: "摘要.pdf", bytes: documentPdf(), kind: "pdf" },
    { name: "材料.pptx", bytes: await presentationDeck(), kind: "pptx" },
    { name: "照片.png", bytes: png, kind: "png" },
  ];
  const ids = [
    "1".padStart(32, "0"),
    "2".padStart(32, "0"),
    "3".padStart(32, "0"),
    "4".padStart(32, "0"),
  ] as const;
  for (const [index, file] of inputs.entries()) {
    const id = ids[index]!;
    const response = await t.app.inject({
      method: "PUT",
      url: path + id + "?" + new URLSearchParams({ name: file.name }),
      headers: { "content-type": "application/octet-stream" },
      payload: file.bytes,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ kind: file.kind, size: file.bytes.length });
  }
  const photo = await t.app.inject({ url: path + ids[3] + "/image?thumbnail=true" });
  expect(photo.statusCode).toBe(200);
  expect(photo.headers["content-disposition"]).toBe("inline");
  expect(photo.headers["content-type"]).toBe("image/webp");
  expect((await sharp(photo.rawPayload).metadata()).format).toBe("webp");
  const originalPhoto = await t.app.inject({ url: path + ids[3] + "/image" });
  expect(originalPhoto.headers["content-disposition"]).toBe("inline");
  expect(originalPhoto.rawPayload).toEqual(png);
  const downloadedPhoto = await t.app.inject({ url: path + ids[3] });
  expect(downloadedPhoto.headers["content-disposition"]).toMatch(/^attachment/);
  const denied = await t.app.inject({ url: path + ids[0] + "/image" });
  expect(denied.statusCode).toBe(422);
  const htmlPreview = await t.app.inject({ url: path + ids[0] + "/preview" });
  expect(htmlPreview.headers["content-type"]).toMatch(/^application\/json/);
  expect(htmlPreview.json()).toMatchObject({
    kind: "text",
    truncated: true,
    text: expect.stringContaining("预算"),
  });
  const pagePreview = await t.app.inject({ url: path + ids[1] + "/preview?page=1" });
  expect(pagePreview.json()).toMatchObject({
    kind: "page",
    page: 1,
    pages: 1,
    src: expect.stringMatching(/^data:image\/jpeg;base64,/),
  });
  const slidePreview = await t.app.inject({ url: path + ids[2] + "/preview?page=2" });
  expect(slidePreview.json()).toMatchObject({
    kind: "text",
    page: 2,
    pages: 2,
    text: "幻灯片 1 & 内容",
  });

  const metadata = (await t.app.inject({ url: path })).json().files as SessionFile[];
  expect(metadata).toHaveLength(4);
  const downloadable = await t.app.inject({ url: path + ids[0] });
  expect(downloadable.rawPayload).toEqual(inputs[0]!.bytes);
  expect(downloadable.headers["content-disposition"]).toContain("attachment");
  expect(downloadable.headers["content-security-policy"]).toContain("sandbox");

  t.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall("read_attachment", { fileId: ids[0] }),
        fauxToolCall("read_attachment", { fileId: ids[1], page: 1 }),
        fauxToolCall("read_attachment", { fileId: ids[2], page: 1 }),
        fauxToolCall("view_attachment", { fileId: ids[3] }),
        fauxToolCall("view_attachment", { fileId: ids[1], page: 1 }),
      ],
      { stopReason: "toolUse" },
    ),
    ({ messages }: TranscriptContext) => {
      const rendered = messages.flatMap((message) =>
        message.role === "toolResult"
          ? message.content.filter((block) => block.type === "image")
          : [],
      );
      expect(rendered).toHaveLength(2);
      expect(
        rendered.every((block) => block.mimeType === "image/jpeg" && block.data.length > 50),
      ).toBe(true);
      return fauxAssistantMessage("附件已读取");
    },
  ]);
  const run = (await t.startRun(sessionId, { input: "按顺序读取这四个附件" })).json() as Run;
  expect(await t.finishedRun(run.id)).toMatchObject({ status: "succeeded" });
  const results = (await t.store.listEvents(run.id, 0))
    .filter((event) => event.type === "tool.completed")
    .map((event) => event.data.text);
  const htmlResult = results.find((result) => result.includes("分析.html"));
  expect(htmlResult).toContain("预算 & 目标");
  expect(htmlResult).not.toContain("ignoredScript");
  expect(htmlResult).toContain('"nextOffset":10000');
  expect(results.some((text) => text.includes("Quarterly PDF"))).toBe(true);
  expect(results.some((text) => text.includes("幻灯片 2 & 内容"))).toBe(true);
}, 20_000);

it("limits attachments to 50 MiB at the upload endpoint", async () => {
  const t = await setup({ office: true });
  const sessionId = await t.createSession();
  const response = await t.app.inject({
    method: "PUT",
    url: `/sessions/${sessionId}/files/${"a".repeat(32)}?name=large.txt`,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(50 * 1024 * 1024 + 1),
    },
    payload: Buffer.from("a"),
  });
  expect(response.statusCode).toBe(413);
});

it("accepts long filenames as attachment references and clears a recovered read", async () => {
  const t = await setup({ office: true, vision: true });
  const sessionId = await t.createSession();
  const filename = "1ad5".repeat(12) + "-image-process,v_1,rw_276,rh_252,max_553.png";
  const id = "d".repeat(32);
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "orange" } })
    .png()
    .toBuffer();
  const upload = await t.app.inject({
    method: "PUT",
    url: `/sessions/${sessionId}/files/${id}?` + new URLSearchParams({ name: filename }),
    headers: { "content-type": "application/octet-stream" },
    payload: png,
  });
  expect(upload.statusCode).toBe(200);
  const view = (fileId: string, page?: number) =>
    fauxAssistantMessage(fauxToolCall("view_attachment", { fileId, ...(page ? { page } : {}) }), {
      stopReason: "toolUse",
    });
  const runWith = async (...responses: ReturnType<typeof fauxAssistantMessage>[]) => {
    t.faux.setResponses(responses);
    const run = (await t.startRun(sessionId, { input: "请查看本对话里的图片" })).json() as Run;
    const finished = await t.finishedRun(run.id);
    const calls = (await t.store.listEvents(run.id, 0)).filter(
      (event) => event.type === "tool.completed",
    );
    return { finished, calls };
  };

  const byName = await runWith(view(filename), fauxAssistantMessage("图像已读取"));
  expect(byName.finished.status).toBe("succeeded");
  expect(byName.calls.map((event) => event.data.isError)).toEqual([false]);

  const transient = vi
    .spyOn(SessionFiles.prototype, "getForTool")
    .mockRejectedValueOnce(new Error("temporary read failure"));
  try {
    const recovered = await runWith(
      view(filename),
      view(id, 1),
      fauxAssistantMessage("图像已读取"),
    );
    expect(recovered.calls.map((event) => event.data.isError)).toEqual([true, false]);
    expect(recovered.finished).toMatchObject({ status: "succeeded", error: null });
  } finally {
    transient.mockRestore();
  }

  const unresolved = await runWith(
    view("另一张图片.png"),
    view(id),
    fauxAssistantMessage("只读取到一张图片"),
  );
  expect(unresolved.calls.map((event) => event.data.isError)).toEqual([true, false]);
  expect(unresolved.finished).toMatchObject({ status: "failed", error: { code: "tool_error" } });
}, 12_000);
