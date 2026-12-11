import type { SessionFile, Run } from "@cocraft/protocol";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { addTable, createDocx, openDocx, text, toUint8Array } from "@office-kit/docx";
import ExcelJS from "exceljs";
import { expect, it } from "vitest";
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
          updates: [{ address: "A1", value: 500 }],
        }),
        fauxToolCall("word_create", { filename: "总结.docx", paragraphs: ["已完成"] }),
        fauxToolCall("excel_create", { filename: "明细.xlsx", sheet: "数据", rows: [[1, "合计"]] }),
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
  const previewWord = await t.app.inject({ url: path(session, resultWord.id) + "/preview" });
  expect(previewWord.json()).toMatchObject({
    kind: "text",
    text: expect.stringContaining("第一版预算 500 元"),
  });
  const downloadWord = await t.app.inject({ url: path(session, resultWord.id) });
  expect(downloadWord.statusCode).toBe(200);
  expect(downloadWord.headers["content-disposition"]).toMatch(/attachment; filename\*=UTF-8''%/);
  expect(text(openDocx(downloadWord.rawPayload))).toContain("第一版预算 500 元");

  const resultExcel = outputs.find((file) => file.name.endsWith("-已修改.xlsx"))!;
  const previewExcel = await t.app.inject({ url: path(session, resultExcel.id) + "/preview" });
  expect(previewExcel.json()).toMatchObject({
    kind: "sheet",
    title: "预算",
    rows: [["500", "600"]],
  });
  const downloadExcel = await t.app.inject({ url: path(session, resultExcel.id) });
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
  expect(await t.finishedRun(disallowed.id)).toMatchObject({
    status: "failed",
    error: { code: "tool_error" },
  });
  expect((await t.app.inject({ method: "DELETE", url: `/sessions/${session}` })).statusCode).toBe(
    204,
  );
  expect((await t.app.inject({ url: path(session, resultWord.id) })).statusCode).toBe(404);
});
