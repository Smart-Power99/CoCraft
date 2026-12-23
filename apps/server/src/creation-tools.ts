import { readFile } from "node:fs/promises";
import { PDFDocument, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import Type from "typebox";
import { sessionFileMime, sessionFileKind, type Run } from "@cocraft/protocol";
import { tool } from "./office-tools.ts";
import { attachmentReference, type SessionFiles } from "./session-files.ts";
import type { ModelSettings } from "./model-settings.ts";
import { boundedDownload } from "./external.ts";

const filename = Type.String({ minLength: 1, maxLength: 160 });
const content = Type.String({ minLength: 1, maxLength: 200000 });
const pdfParams = Type.Object({
  filename,
  fileId: Type.Optional(attachmentReference),
  action: Type.Union(["create", "append", "replace", "delete"].map((value) => Type.Literal(value))),
  page: Type.Optional(Type.Integer({ minimum: 1 })),
  text: Type.Optional(Type.String({ maxLength: 30000 })),
});

export async function writePdf(
  bytes: Buffer | undefined,
  action: string,
  page: number | undefined,
  text: string | undefined,
  signal?: AbortSignal,
) {
  if (
    action !== "delete" &&
    text &&
    /^(?:(?:占位(?:符|内容|文字|文本)?|临时文件(?:可忽略)?|placeholder|todo|tbd)(?:[x×]?\d*)?)+$/i.test(
      text.normalize("NFKC").replace(/[\s，,。.!！()_-]/gu, ""),
    )
  )
    throw new Error("不能把占位内容写入 PDF。请先核实资料，信息查询直接回复，不要创建临时文件。");
  const doc = bytes
    ? await PDFDocument.load(bytes, { updateMetadata: false })
    : await PDFDocument.create();
  if ((action === "create") !== !bytes) throw new Error("新建请省略 fileId，编辑请提供 PDF 原件。");
  let index = doc.getPageCount();
  if (action === "replace" || action === "delete") {
    if (!page || page > index) throw new Error("请指定有效页码。");
    if (action === "delete" && index === 1) throw new Error("不能删除唯一的页面。");
    index = page - 1;
    doc.removePage(index);
  }
  if (action !== "delete") {
    if (!text?.trim()) throw new Error("请提供页面文字。");
    doc.registerFontkit(fontkit);
    const bytes = await readFile(
      new URL(
        import.meta
          .resolve("@fontsource/noto-sans-sc/files/noto-sans-sc-chinese-simplified-400-normal.woff"),
      ),
    );
    const font = await doc.embedFont(bytes, { subset: true });
    const chars = new Set(font.getCharacterSet());
    let line = "",
      y = 0;
    let current: PDFPage | undefined;
    const flush = () => {
      if (y < 52) {
        signal?.throwIfAborted();
        current = doc.insertPage(index++, [595, 842]);
        y = 780;
      }
      if (line) current!.drawText(line, { x: 48, y, size: 12, font });
      y -= 20;
      line = "";
    };
    let width = 0;
    const widths = new Map<string, number>();
    for (const c of text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ")) {
      if (c === "\n") {
        flush();
        width = 0;
        continue;
      }
      if (!chars.has(c.codePointAt(0)!))
        throw new Error("当前 PDF 字体不支持字符 " + c + "，请替换后重试。");
      if (!widths.has(c)) widths.set(c, font.widthOfTextAtSize(c, 12));
      const size = widths.get(c)!;
      if (width + size > 495) {
        flush();
        width = 0;
      }
      line += c;
      width += size;
    }
    if (line) flush();
  }
  return doc.save();
}

export function creationTools(
  files: SessionFiles,
  run: Pick<Run, "id" | "sessionId">,
  models?: Pick<ModelSettings, "listImageProfiles" | "generateImage">,
) {
  const writtenPages = new Map<string, Map<number, string>>();
  const saveText = (name: string, data: string, signal?: AbortSignal, parentId?: string) => {
    signal?.throwIfAborted();
    const kind = sessionFileKind(name);
    if (kind !== "text" && kind !== "html")
      throw new Error("请提供带有 .txt、.md、.html、.csv、.json 等文本扩展名的文件名。");
    return files.output(run.sessionId, run.id, name, kind, Buffer.from(data), parentId);
  };
  const images = models?.listImageProfiles() ?? [];
  const imageTool = tool(
    "image_gen",
    "生成图片",
    "根据提示生成图片。图片编辑、图生图时必须把用户指定的当前对话附件 ID 或完整文件名按顺序传入 imageIds，第一张是原图。结果另存。仅用户要求时调用。model 可省略。可用模型：" +
      JSON.stringify(images.map((item) => item.key)),
    Type.Object({
      prompt: Type.String({ minLength: 1, maxLength: 8000 }),
      model: Type.Optional(Type.String()),
      imageIds: Type.Optional(
        Type.Array(attachmentReference, { minItems: 1, maxItems: 4, uniqueItems: true }),
      ),
      filename: Type.Optional(filename),
    }),
    async ({ prompt, model, filename, imageIds }, signal) => {
      const key = model || images[0]?.key;
      if (!models || !key || !images.some((entry) => entry.key === key))
        throw new Error("请先在设置中启用生图模型。");
      const references: Blob[] = [];
      let size = 0;
      for (const id of imageIds ?? []) {
        signal?.throwIfAborted();
        const file = await files.getForTool(run.sessionId, id);
        if (!["png", "jpg", "webp"].includes(file.kind))
          throw new Error("参考图仅支持 PNG、JPEG 或 WebP。");
        size += file.bytes.length;
        if (size > 32 * 1024 * 1024) throw new Error("参考图总大小不能超过 32 MB。");
        references.push(
          new Blob([new Uint8Array(file.bytes)], { type: sessionFileMime[file.kind] }),
        );
      }
      const { src } = await models.generateImage({ model: key, prompt }, signal, references);
      const bytes = src.startsWith("data:image/")
        ? Buffer.from(src.slice(src.indexOf(",") + 1), "base64")
        : await boundedDownload(src, 20000000, signal);
      signal?.throwIfAborted();
      const kind = bytes[0] === 137 ? "png" : bytes[0] === 255 ? "jpg" : "webp";
      return files.output(
        run.sessionId,
        run.id,
        (filename ?? (references.length ? "编辑图片" : "生成图片")).replace(
          /\.(png|webp|jpe?g)$/i,
          "",
        ),
        kind,
        bytes,
      );
    },
  );
  // Resolve the default before Pi validates the arguments and displays them for approval.
  imageTool.prepareArguments = (args) => {
    if (!args || typeof args !== "object" || !("prompt" in args) || typeof args.prompt !== "string")
      throw new Error("缺少生图提示词。");
    return {
      ...args,
      prompt: args.prompt,
      ...(!("model" in args) || !args.model ? { model: images[0]?.key } : {}),
    };
  };
  return [
    tool(
      "text_create",
      "创建文本文件",
      "保存完整 UTF-8 文本或 HTML 源码到当前会话，返回可下载文件。",
      Type.Object({ filename, content }),
      async ({ filename, content }, signal) => saveText(filename, content, signal),
    ),
    tool(
      "text_replace",
      "编辑文本文件",
      "精确替换唯一一处原文，保留原件并另存。HTML 请先读取源码。",
      Type.Object({
        fileId: attachmentReference,
        find: content,
        replace: Type.String({ maxLength: 200000 }),
        filename: Type.Optional(filename),
      }),
      async ({ fileId, find, replace, filename }, signal) => {
        const file = await files.getForTool(run.sessionId, fileId);
        if (file.kind !== "text" && file.kind !== "html") throw new Error("仅支持文本或网页。");
        const original = file.bytes.toString("utf8");
        if (!original.includes(find) || original.indexOf(find) !== original.lastIndexOf(find))
          throw new Error("原文不存在或不唯一，请提供更准确的上下文。");
        return saveText(
          filename ?? (file.name.startsWith("修订-") ? file.name : "修订-" + file.name),
          original.replace(find, () => replace),
          signal,
          file.id,
        );
      },
    ),
    tool(
      "pdf_write",
      "生成或编辑 PDF",
      "仅用户要求制作或修改 PDF 时使用。禁止占位、测试或为查询创建临时文件。用 text 创建(create)、追加(append)、整页重排替换(replace)，或删除(delete)指定 page。编辑需 fileId。保留原文件。",
      pdfParams,
      async ({ filename, fileId, action, page, text }, signal) => {
        const source = fileId ? await files.getForTool(run.sessionId, fileId, "pdf") : undefined;
        const pages = source ? writtenPages.get(source.id) : undefined;
        if (action === "replace" && page && text && pages?.get(page) === text.trim())
          throw new Error("该页内容没有变化，请直接使用当前版本。");
        const bytes = await writePdf(source?.bytes, action, page, text, signal);
        signal?.throwIfAborted();
        const saved = await files.output(run.sessionId, run.id, filename, "pdf", bytes, source?.id);
        if (text && (action === "create" || action === "replace")) {
          const number = action === "create" ? 1 : page!;
          const next = new Map([...(pages ?? [])].filter(([n]) => n < number));
          next.set(number, text.trim());
          writtenPages.set(saved.id, next);
        }
        return saved;
      },
    ),
    imageTool,
  ];
}
