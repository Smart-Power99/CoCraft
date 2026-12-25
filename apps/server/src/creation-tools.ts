import { compile, projectFiles, unpack } from "./code-project.ts";
import {
  createEditTool,
  createWriteTool,
  type EditToolInput,
} from "@earendil-works/pi-coding-agent";
import { checks, inspectPage } from "./sandbox.ts";
import type { AgentTool, AgentToolParams } from "@earendil-works/pi-agent-core";
import { readFile } from "node:fs/promises";
import { PDFDocument, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import Type, { type Static } from "typebox";
import {
  ModulePath,
  ProjectPatch,
  checkProjectEdits,
  sessionFileMime,
  sessionFileKind,
  type Run,
} from "@cocraft/protocol";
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
  vision = false,
) {
  const retryChecks = new Map<string, Static<typeof checks>>();
  const writtenPages = new Map<string, Map<number, string>>();
  const browser = Boolean(process.env.COCRAFT_BROWSER_SOCKET);
  function writer<P extends object>(
    name: string,
    label: string,
    description: string,
    parameters: P,
    prepare: (
      args: AgentToolParams<P>,
      signal?: AbortSignal,
    ) => Promise<{
      name: string;
      data?: string;
      source?: Buffer;
      edits?: EditToolInput["edits"];
      parentId?: string;
      project?: { index: string; files: Static<typeof projectFiles>; path: string };
      checks?: Static<typeof checks>;
    }>,
  ): AgentTool<P> {
    return {
      name,
      label,
      description:
        description +
        (browser
          ? " HTML 保存前自动运行桌面和手机测试。交互页必须传 checks 数组，按顺序使用 CSS selector，fill 填 value，click 点击，expect 断言可见文字包含 value。也支持 press 按键、select 选项值、visible/hidden 可见性断言。失败修正后重试。"
          : ""),
      parameters,
      async execute(_id, args, signal) {
        const {
          name,
          data: content,
          source,
          edits,
          parentId,
          project,
          checks: supplied,
        } = await prepare(args, signal);
        signal?.throwIfAborted();
        const kind = sessionFileKind(name);
        if (kind !== "text" && kind !== "html")
          throw new Error("请提供带有 .txt、.md、.html、.csv、.json 等文本扩展名的文件名。");
        const key = parentId ?? "new:" + name;
        const checks = supplied?.length ? supplied : (retryChecks.get(key) ?? []);
        const review = browser && kind === "html";
        if (checks.length && !review) throw new Error("当前文件或环境不支持浏览器检查。");
        let file: Awaited<ReturnType<SessionFiles["output"]>> | undefined;
        let shots: string[] = [];
        const writeFile = async (_path: string, data: string) => {
          if (project) {
            if (!review) throw Error("多文件项目要求 HTML 文件及浏览器检查服务。");
            if (checks.length) retryChecks.set(key, checks);
            data = await compile(
              project.path === "index.html" ? data : project.index,
              project.files.map((f) => (f.path === project.path ? { ...f, content: data } : f)),
            );
          }
          if (
            review &&
            /<(?:button|input|textarea|select)\b|\sonclick\s*=/i.test(data) &&
            !checks.some(
              (s, i) =>
                ((s.action === "expect" && s.value?.trim()) ||
                  s.action === "visible" ||
                  s.action === "hidden") &&
                checks
                  .slice(0, i)
                  .some((prev) => ["click", "fill", "press", "select"].includes(prev.action)),
            )
          )
            throw new Error("请为交互页面提供 checks 操作与预期结果，修正后重试。");
          if (review && checks.length) retryChecks.set(key, checks);
          shots = review ? (await inspectPage(data, checks, vision, signal)).shots : [];
          signal?.throwIfAborted();
          file = await files.output(run.sessionId, run.id, name, kind, Buffer.from(data), parentId);
        };
        // Use opaque virtual paths. Only the authenticated session adapter can persist bytes.
        const path = parentId ?? run.id + "-" + encodeURIComponent(name);
        if (source && edits) {
          await createEditTool("/work", {
            operations: { access: async () => {}, readFile: async () => source, writeFile },
          }).execute(_id, { path, edits }, signal);
        } else {
          await createWriteTool("/work", {
            operations: { mkdir: async () => {}, writeFile },
          }).execute(_id, { path, content: content! }, signal);
        }
        if (!file) throw new Error("未保存文件");
        retryChecks.delete(key);
        return {
          content: [
            { type: "text", text: JSON.stringify(file) },
            ...shots.map((data) => ({ type: "image" as const, mimeType: "image/jpeg", data })),
          ],
          details: undefined,
        };
      },
    };
  }
  const images = models?.listImageProfiles() ?? [];
  const imageTool = tool(
    "image_gen",
    "生成图片",
    "根据提示生成图片。图片编辑、图生图时必须把用户指定的当前对话附件 ID 或完整文件名按顺序传入 imageIds，第一张是原图。结果另存。仅用户要求时调用。需要核对画面时用 view_attachment 回看返回的文件 ID，不要重复生图。model 可省略。可用模型：" +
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
    writer(
      "text_create",
      "创建文本文件",
      "保存 UTF-8 文本或 HTML。多文件网页用 .html 文件名，content 是 index.html，files 为源码数组 {path,content}，唯一 main.ts 或 main.js 入口，相对路径 import 其他 JS/TS、CSS、JSON。自动打包注入，勿另写外部资源标签。",
      Type.Object({ filename, content, checks, files: Type.Optional(projectFiles) }),
      async ({ filename, content, checks, files }) => ({
        name: filename,
        data: content,
        checks,
        project: files ? { index: content, files, path: "index.html" } : undefined,
      }),
    ),
    writer(
      "text_replace",
      "编辑文本文件",
      "用 edits 数组一次替换多处不重叠的唯一原文（oldText、newText），或用 find 和 replace 单处替换，保留原件并另存。HTML 请先读取源码。跨文件修改传 fileId、patches（每个路径一组 path 和 edits）和 checks，可同时 moves 批量移动模块（from、to）、remove 删除模块、files 添加模块。先按原路径修改并更新引用，再移动或删除。一起测试并另存一个版本。多文件成果用 path 指定源文件。新增或替换模块用 files 提交完整变动文件，可与 edits 同时提供。",
      Type.Object({
        fileId: attachmentReference,
        path: Type.Optional(Type.String({ maxLength: 140 })),
        moves: Type.Optional(
          Type.Array(
            Type.Object({ from: ModulePath, to: ModulePath }, { additionalProperties: false }),
            { minItems: 1, maxItems: 32 },
          ),
        ),
        remove: Type.Optional(Type.Array(ModulePath, { minItems: 1, maxItems: 32 })),
        patches: Type.Optional(Type.Array(ProjectPatch, { minItems: 1, maxItems: 12 })),
        files: Type.Optional(projectFiles),
        find: Type.Optional(content),
        edits: Type.Optional(
          Type.Array(
            Type.Object({ oldText: content, newText: Type.String({ maxLength: 200000 }) }),
            { minItems: 1, maxItems: 24 },
          ),
        ),
        checks,
        replace: Type.Optional(Type.String({ maxLength: 200000 })),
        filename: Type.Optional(filename),
      }),
      async (
        {
          fileId,
          find,
          replace,
          filename,
          checks,
          edits,
          path,
          files: changes,
          patches,
          moves = [],
          remove = [],
        },
        signal,
      ) => {
        const file = await files.getForTool(run.sessionId, fileId);
        if (file.kind !== "text" && file.kind !== "html") throw new Error("仅支持文本或网页。");
        const prior = file.kind === "html" ? unpack(file.bytes.toString()) : undefined;
        const batch = patches || moves.length || remove.length;
        if (!prior && (changes || path || batch)) throw Error("该文件没有多文件源码。");
        const project = prior ? { ...prior, path: path ?? "index.html" } : undefined;
        if (project && batch) {
          const editsByPath = (patches ?? []).map((p) => p.path);
          const occupied = new Set(project.files.map((f) => f.path));
          const destinations = moves.map((m) => m.to);
          const sources = moves.map((m) => m.from);
          const writes = [
            ...editsByPath,
            ...remove,
            ...destinations,
            ...(changes ?? []).map((f) => f.path),
          ];
          if (
            [path, edits, find, replace].some((v) => v !== undefined) ||
            new Set(writes).size !== writes.length ||
            new Set(sources).size !== sources.length ||
            sources.some((p) => remove.includes(p) || changes?.some((f) => f.path === p)) ||
            destinations.some((p) => occupied.has(p)) ||
            [...sources, ...remove].some((p) => !occupied.has(p))
          )
            throw Error("路径缺失、重复或目标已存在。批量修改请使用 patches 和移动前的路径。");
          for (const patch of patches ?? []) {
            signal?.throwIfAborted();
            const module = project.files.find((f) => f.path === patch.path);
            const before = patch.path === "index.html" ? project.index : module?.content;
            if (before === undefined) throw Error("项目中没有此路径。" + patch.path);
            try {
              checkProjectEdits(before, patch.edits);
              await createEditTool("/work", {
                operations: {
                  access: async () => {},
                  readFile: async () => Buffer.from(before),
                  writeFile: async (_, data) => {
                    if (module) module.content = data;
                    else project.index = data;
                  },
                },
              }).execute("stage", { path: patch.path, edits: patch.edits }, signal);
            } catch (error) {
              signal?.throwIfAborted();
              throw Error(
                patch.path +
                  " 修改失败，" +
                  (error instanceof Error ? error.message : "请检查原文。"),
                { cause: error },
              );
            }
          }
          project.files = [
            ...project.files
              .filter((f) => !remove.includes(f.path) && !changes?.some((c) => c.path === f.path))
              .map((f) => ({ ...f, path: moves.find((m) => m.from === f.path)?.to ?? f.path })),
            ...(changes ?? []),
          ];
          return {
            name: filename ?? file.name,
            data: project.index,
            project,
            parentId: file.id,
            checks,
          };
        }
        const source = project
          ? project.path === "index.html"
            ? project.index
            : project.files.find((f) => f.path === project.path)?.content
          : undefined;
        if (project && source === undefined) throw Error("项目中没有此路径。");
        if (project && changes) {
          if (
            new Set(changes.map((c) => c.path)).size !== changes.length ||
            changes.some((c) => c.path === project.path)
          )
            throw Error("变动路径重复，请检查 path 和 files。");
          project.files = [
            ...project.files.filter((f) => !changes.some((c) => c.path === f.path)),
            ...changes,
          ];
          if (!edits && find === undefined && replace === undefined)
            return {
              name: filename ?? file.name,
              data: source,
              project,
              parentId: file.id,
              checks,
            };
        }
        if (edits ? find !== undefined || replace !== undefined : !find || replace === undefined)
          throw new Error("请提供 edits 或一组 find 和 replace。");
        if (file.bytes.length > 2 * 1024 * 1024) throw new Error("编辑源码限 2 MiB。");
        return {
          name: filename ?? (file.name.startsWith("修订-") ? file.name : "修订-" + file.name),
          project,
          source: project ? Buffer.from(source!) : file.bytes,
          edits: edits ?? [{ oldText: find!, newText: replace! }],
          parentId: file.id,
          checks,
        };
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
