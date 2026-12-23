import { openDocx, text as wordText } from "@office-kit/docx";
import type { SessionFileKind, SessionFilePreview } from "@cocraft/protocol";
import { modelImage, readSlide, readTextAttachment, renderPdfPage } from "./attachment-readers.ts";
import { loadWorkbook } from "./office-tools.ts";

export async function readFilePreview(
  file: { kind: SessionFileKind; bytes: Buffer },
  page: number,
): Promise<SessionFilePreview> {
  const { kind, bytes } = file;
  switch (kind) {
    case "pdf": {
      const result = await renderPdfPage(bytes, page);
      const jpeg = await modelImage(result.png);
      return {
        kind: "page",
        page,
        pages: result.pages,
        src: "data:image/jpeg;base64," + jpeg.toString("base64"),
      };
    }
    case "pptx": {
      return { kind: "text", ...(await readSlide(bytes, page)) };
    }
    case "docx": {
      const text = wordText(openDocx(bytes));
      return {
        kind: "text",
        text: text.slice(0, 10_000),
        truncated: text.length > 10_000,
        page: 1,
        pages: 1,
      };
    }
    case "xlsx": {
      const workbook = await loadWorkbook(bytes);
      const sheet = workbook.worksheets[page - 1];
      if (!sheet) throw new Error("找不到工作表。");
      const columns = Math.min(sheet.columnCount, 12);
      const rows = Array.from({ length: Math.min(sheet.rowCount, 40) }, (_, row) =>
        Array.from({ length: columns }, (_, col) => {
          const cell = sheet.getCell(row + 1, col + 1);
          return (cell.text || (cell.formula ? "=" + cell.formula : "")).slice(0, 300);
        }),
      );
      return {
        kind: "sheet",
        title: sheet.name,
        page,
        pages: workbook.worksheets.length,
        rows,
        truncated:
          sheet.rowCount > 40 ||
          sheet.columnCount > 12 ||
          rows.some((row) => row.some((cell) => cell.length === 300)),
      };
    }
    case "html":
    case "text": {
      const { text, nextOffset } = readTextAttachment(bytes, kind, 0, true);
      return { kind: "text", text, truncated: nextOffset !== null, page: 1, pages: 1 };
    }
    default:
      throw new Error("请选择可预览的文件。");
  }
}
