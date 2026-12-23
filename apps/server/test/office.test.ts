import type { SessionFile, Run } from "@cocraft/protocol";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { addTable, createDocx, openDocx, text, toUint8Array } from "@office-kit/docx";
import ExcelJS from "exceljs";
import { createHmac } from "node:crypto";
import { SessionFiles } from "../src/session-files.ts";
import { expect, it, vi } from "vitest";
import { setup } from "./helpers.ts";

const wordId = "a".repeat(32);
const excelId = "b".repeat(32);
const path = (sessionId: string, id: string) => `/sessions/${sessionId}/files/${id}`;
const asBytes = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(new Uint8Array(bytes));

it("uploads originals and runs Pi Word and Excel tools with downloadable copies", async () => {
  const t = await setup({ office: true });
  const session = await t.createSession();
  const other = await t.createSession();

  const document = createDocx({ paragraphs: ["第一版预算 300 元"] });
  addTable(document, [["项目", "测试"]]);
  const word = asBytes(toUint8Array(document));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("预算");
  sheet.getCell("A1").value = 300;
  sheet.getCell("A1").font = { bold: true };
  sheet.getCell("B1").value = { formula: "A1*2", result: 600 };
  const excel = asBytes(await workbook.xlsx.writeBuffer());

  const upload = (id: string, name: string, payload: Buffer) =>
    t.app.inject({
      method: "PUT",
      url: path(session, id) + "?" + new URLSearchParams({ name }),
      headers: { "content-type": "application/octet-stream" },
      payload,
    });
  const wordUpload = await upload(wordId, "计划（原件）.docx", word);
  expect(wordUpload.statusCode, wordUpload.body).toBe(200);
  expect((await upload(wordId, "计划（原件）.docx", word)).json()).toEqual(wordUpload.json());
  expect((await upload(wordId, "别名.docx", word)).statusCode).toBe(400);
  expect((await upload(excelId, "表格.xlsx", excel)).statusCode).toBe(200);
  expect((await upload("c".repeat(32), "伪装.xlsx", word)).statusCode).toBe(400);
  expect((await t.app.inject({ url: path(other, wordId) })).statusCode).toBe(404);

  t.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall("word_read", { fileId: wordId }),
        fauxToolCall("excel_read", { fileId: excelId, sheet: "预算" }),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(
      [
        fauxToolCall("word_replace_text", { fileId: wordId, find: "300", replace: "500" }),
        fauxToolCall("excel_update_cells", {
          fileId: excelId,
          sheet: "预算",
          updates: [
            { address: "A1", value: 500 },
            { address: "B1", value: { formula: "=A1*2" } },
          ],
        }),
        fauxToolCall("word_create", { filename: "总结.docx", paragraphs: ["已完成"] }),
        fauxToolCall("excel_create", {
          filename: "明细.xlsx",
          sheet: "数据",
          rows: [[1, "合计", { formula: "SUM(A1:A1)" }, "=A1"]],
        }),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("已处理两种文件。"),
  ]);
  const response = await t.startRun(session, { input: "读取附件并更新预算，同时生成总结和明细。" });
  expect(response.statusCode).toBe(202);
  const run = response.json() as Run;
  expect(await t.finishedRun(run.id)).toMatchObject({ status: "succeeded", error: null });

  const events = await t.store.listEvents(run.id, 0);
  const tools = events.filter((event) => event.type === "tool.completed");
  expect(tools).toHaveLength(6);
  expect(tools.find((event) => event.data.toolName === "word_read")?.data.text).toContain(
    "第一版预算 300 元\\n项目\\n测试",
  );
  expect(tools.find((event) => event.data.toolName === "excel_read")?.data.text).toContain(
    '"formula":"A1*2"',
  );

  const listed = await t.app.inject({ url: `/sessions/${session}/files/` });
  const files = (listed.json() as { files: SessionFile[] }).files;
  const outputs = files.filter((file) => file.runId === run.id);
  expect(outputs.map((file) => file.kind).sort()).toEqual(["docx", "docx", "xlsx", "xlsx"]);
  const resultWord = outputs.find((file) => file.name.endsWith("-已修改.docx"))!;
  expect(resultWord.parentId).toBe(wordId);
  const previewWord = await t.app.inject({ url: path(session, resultWord.id) + "/preview" });
  expect(previewWord.json()).toMatchObject({
    kind: "text",
    text: expect.stringContaining("第一版预算 500 元"),
  });
  const downloadWord = await t.app.inject({ url: path(session, resultWord.id) });
  expect(downloadWord.statusCode).toBe(200);
  expect(downloadWord.headers["content-disposition"]).toMatch(/attachment; filename\*=UTF-8''%/);
  expect(text(openDocx(downloadWord.rawPayload))).toContain("第一版预算 500 元");

  const restored = await t.app.inject({
    method: "POST",
    url: path(session, wordId) + "/restore",
    payload: { headId: resultWord.id },
  });
  expect(restored.statusCode, restored.body).toBe(200);
  expect((await t.app.inject({ url: path(session, restored.json().id) })).rawPayload).toEqual(word);
  const resultExcel = outputs.find((file) => file.name.endsWith("-已修改.xlsx"))!;
  const previewExcel = await t.app.inject({ url: path(session, resultExcel.id) + "/preview" });
  expect(previewExcel.json()).toMatchObject({
    kind: "sheet",
    title: "预算",
    rows: [["500", "=A1*2"]],
  });
  expect(resultExcel.parentId).toBe(excelId);
  const downloadExcel = await t.app.inject({ url: path(session, resultExcel.id) });
  const created = new ExcelJS.Workbook();
  const detail = listed.json().files.find((file: { name: string }) => file.name === "明细.xlsx");
  await created.xlsx.load(
    Uint8Array.from((await t.app.inject({ url: path(session, detail.id) })).rawPayload).buffer,
  );
  expect(created.worksheets[0]!.getCell("C1").formula).toBe("SUM(A1:A1)");
  expect(created.worksheets[0]!.getCell("D1").value).toBe("=A1");
  const updated = new ExcelJS.Workbook();
  await updated.xlsx.load(Uint8Array.from(downloadExcel.rawPayload).buffer);
  expect(updated.getWorksheet("预算")!.getCell("A1")).toMatchObject({
    value: 500,
    font: { bold: true },
  });
  expect(updated.getWorksheet("预算")!.getCell("B1").formula).toBe("A1*2");
  expect((await t.app.inject({ url: path(session, wordId) })).rawPayload).toEqual(word);
  expect((await t.app.inject({ url: path(session, excelId) })).rawPayload).toEqual(excel);

  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("word_read", { fileId: wordId }), { stopReason: "toolUse" }),
    fauxAssistantMessage("本对话没有该文件。"),
  ]);
  const disallowed = (await t.startRun(other, { input: "打开另一对话的附件。" })).json() as Run;
  const completed = await t.finishedRun(disallowed.id);
  expect(
    (await t.store.listEvents(disallowed.id, 0)).find((e) => e.type === "tool.completed")?.data,
  ).toMatchObject({ isError: true });
  expect(completed).toMatchObject({
    status: "succeeded",
    error: null,
  });
  expect((await t.app.inject({ method: "DELETE", url: `/sessions/${session}` })).statusCode).toBe(
    204,
  );
  expect((await t.app.inject({ url: path(session, resultWord.id) })).statusCode).toBe(404);
});

it("checks signed Office downloads, callback scope, retry and stale revisions", async () => {
  const key = "test-office-secret".repeat(3);
  vi.stubEnv("JWT_SECRET", key);
  vi.stubEnv("COCRAFT_OFFICE_URL", "https://office.test");
  try {
    const t = await setup({ office: true });
    const sid = await t.createSession();
    const id = "f".repeat(32);
    const file = path(sid, id);
    const bytes = (text: string) => asBytes(toUint8Array(createDocx({ paragraphs: [text] })));
    const upload = await t.app.inject({
      method: "PUT",
      url: file + "?name=test.docx",
      headers: { "content-type": "application/octet-stream" },
      payload: bytes("before"),
    });
    expect(upload.statusCode).toBe(200);
    const { config } = (await t.app.inject({ url: file + "/office?edit=1" })).json();
    const url = new URL(config.document.url).pathname;
    const save = new URL(config.editorConfig.callbackUrl).pathname;
    const headers = (payload: object) => {
      const enc = (x: object) => Buffer.from(JSON.stringify(x)).toString("base64url");
      const message = enc({ alg: "HS256" }) + "." + enc({ payload });
      return {
        authorization:
          "Bearer " + message + "." + createHmac("sha256", key).update(message).digest("base64url"),
      };
    };
    expect((await t.app.inject({ url })).statusCode).toBe(403);
    expect(
      (await t.app.inject({ url, headers: headers({ url: config.document.url + "x" }) }))
        .statusCode,
    ).toBe(403);
    expect(
      (await t.app.inject({ url, headers: headers({ url: config.document.url }) })).rawPayload,
    ).toEqual((await t.app.inject({ url: file })).rawPayload);
    const callback = (data: object) =>
      t.app.inject({ method: "POST", url: save, headers: headers(data), payload: { status: 2 } });
    expect((await callback({ status: 2, key: "other" })).statusCode).toBe(403);
    const data = {
      key: config.document.key,
      status: 2,
      url: "https://office.test/cache/files/test/output.docx",
    };
    expect(
      (await callback({ ...data, url: "http://localhost/cache/files/test" })).json().error,
    ).toBe(1);
    const changed = bytes("after");
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(Uint8Array.from(changed)));
    try {
      expect((await callback(data)).json().error).toBe(0);
      expect((await callback(data)).json().error).toBe(0);
    } finally {
      mock.mockRestore();
    }
    const files = new SessionFiles(t.db);
    expect(await files.list(sid)).toHaveLength(2);
    expect((await t.app.inject({ url: file + "/office?edit=1" })).statusCode).toBe(409);
    await expect(files.saveOffice(sid, id, bytes("conflict"))).rejects.toThrow(/已有新版本/);
  } finally {
    vi.unstubAllEnvs();
  }
});
