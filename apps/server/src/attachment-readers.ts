import { posix } from "node:path";
import { text as streamText } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { Parser } from "htmlparser2";
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.js";
import { SaxesParser, type SaxesTagNS } from "saxes";
import sharp from "sharp";
import { fromBufferPromise } from "yauzl";

const maxText = 10_000;
const hiddenElements = new Set(["script", "style", "template", "head", "noscript"]);
const blockElements = new Set([
  "p",
  "div",
  "li",
  "br",
  "section",
  "article",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

export function readTextAttachment(
  bytes: Buffer,
  kind: "text" | "html",
  offset: number,
  source: boolean,
) {
  if (kind === "text" || source) {
    const text = bytes.toString("utf8");
    const end = offset + maxText;
    return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
  }
  const end = offset + maxText;
  let position = 0;
  let previousSpace = true;
  let hidden = 0;
  const result: string[] = [];
  const add = (part: string) => {
    let normalized = part.replace(/\s+/g, " ");
    if (previousSpace && normalized[0] === " ") normalized = normalized.slice(1);
    if (!normalized) return;
    previousSpace = normalized.endsWith(" ");
    if (position < end && position + normalized.length > offset) {
      result.push(normalized.slice(Math.max(0, offset - position), end - position));
    }
    position += normalized.length;
  };
  const parser = new Parser({
    onopentag(name) {
      if (hiddenElements.has(name)) hidden++;
      if (!hidden && blockElements.has(name)) add(" ");
    },
    onclosetag(name) {
      if (hiddenElements.has(name)) hidden = Math.max(0, hidden - 1);
      if (!hidden && blockElements.has(name)) add(" ");
    },
    ontext(data) {
      if (!hidden) add(data);
    },
  });
  const decoder = new TextDecoder("utf-8");
  for (let cursor = 0; cursor < bytes.length && position <= end; cursor += 64 * 1024) {
    parser.write(decoder.decode(bytes.subarray(cursor, cursor + 64 * 1024), { stream: true }));
  }
  parser.end(decoder.decode());
  return { text: result.join(""), nextOffset: position > end ? end : null };
}

async function openPdf(bytes: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return getDocument({
    data: Uint8Array.from(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: pdfAssetDirectory("cmaps/"),
    cMapPacked: true,
    standardFontDataUrl: pdfAssetDirectory("standard_fonts/"),
    useWasm: false,
    enableXfa: false,
    maxImageSize: 80_000_000,
  });
}

function pdfAssetDirectory(path: string) {
  return fileURLToPath(new URL(path, import.meta.resolve("pdfjs-dist/package.json")));
}

export async function readPdfPage(bytes: Buffer, page: number) {
  const task = await openPdf(bytes);
  try {
    const pdf = await task.promise;
    if (page > pdf.numPages) throw new Error(`PDF 只有 ${pdf.numPages} 页。`);
    const documentPage = await pdf.getPage(page);
    const { items } = await documentPage.getTextContent();
    const text = items
      .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
      .join("")
      .trim();
    return {
      page,
      pages: pdf.numPages,
      text: text.slice(0, maxText),
      truncated: text.length > maxText,
    };
  } finally {
    await task.destroy();
  }
}

export async function renderPdfPage(bytes: Buffer, page: number, signal?: AbortSignal) {
  const task = await openPdf(bytes);
  try {
    const pdf = await task.promise;
    if (page > pdf.numPages) throw new Error(`PDF 只有 ${pdf.numPages} 页。`);
    const documentPage = await pdf.getPage(page);
    const base = documentPage.getViewport({ scale: 1 });
    const viewport = documentPage.getViewport({ scale: 1600 / Math.max(base.height, base.width) });
    const factory = pdf.canvasFactory as {
      create(
        width: number,
        height: number,
      ): {
        canvas: NonNullable<Parameters<PDFPageProxy["render"]>[0]["canvas"]> & {
          toBuffer(format: "image/png"): Buffer;
        };
      };
    };
    const { canvas } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const render = documentPage.render({ canvas, viewport, annotationMode: 0 } satisfies Parameters<
      PDFPageProxy["render"]
    >[0]);
    const cancel = () => render.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      await render.promise;
      return { png: canvas.toBuffer("image/png"), pages: pdf.numPages };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  } finally {
    await task.destroy();
  }
}

export function imageThumbnail(bytes: Buffer) {
  return sharp(bytes, { limitInputPixels: 80_000_000, page: 0 })
    .autoOrient()
    .resize({ width: 224, height: 224, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}

export async function modelImage(
  bytes: Buffer,
  region?: { x: number; y: number; width: number; height: number },
) {
  const image = sharp(bytes, { limitInputPixels: 80_000_000, page: 0 }).autoOrient();
  if (region) {
    const { x, y, width, height } = region;
    if (x + width > 100 || y + height > 100) throw new Error("查看区域超出图片范围。");
    const { autoOrient: size } = await image.metadata();
    const left = Math.floor((size.width * x) / 100),
      top = Math.floor((size.height * y) / 100);
    image.extract({
      left,
      top,
      width: Math.ceil((size.width * (x + width)) / 100) - left,
      height: Math.ceil((size.height * (y + height)) / 100) - top,
    });
  }
  return image
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#fff" })
    .jpeg({ quality: 84 })
    .toBuffer();
}

const presentation = "ppt/presentation.xml";
const presentationRels = "ppt/_rels/presentation.xml.rels";

async function readArchiveXml(bytes: Buffer, names: Set<string>) {
  const matches = new Map<string, string>();
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, validateEntrySizes: true });
  try {
    for await (const entry of zip.eachEntry()) {
      if (!names.has(entry.fileName)) continue;
      if (entry.uncompressedSize > 12 * 1024 * 1024) throw new Error("此幻灯片的 XML 内容过大。");
      matches.set(entry.fileName, await streamText(await zip.openReadStreamPromise(entry)));
      if (matches.size === names.size) break;
    }
  } finally {
    zip.close();
  }
  return matches;
}

function xml(name: string, entries: Map<string, string>): string {
  const result = entries.get(name);
  if (result === undefined) throw new Error("PowerPoint 文件缺少必需的内容。");
  return result;
}

function readXml(source: string, onOpen: (tag: SaxesTagNS) => void) {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", onOpen);
  parser.write(source).close();
}

export async function readSlide(bytes: Buffer, page: number) {
  const manifest = await readArchiveXml(bytes, new Set([presentation, presentationRels]));
  const slideIds: string[] = [];
  readXml(xml(presentation, manifest), (tag) => {
    if (tag.local !== "sldId") return;
    const id = Object.values(tag.attributes).find(
      (attr) => attr.local === "id" && attr.uri.endsWith("/relationships"),
    );
    if (id) slideIds.push(id.value);
  });
  if (page > slideIds.length) throw new Error(`PowerPoint 只有 ${slideIds.length} 张幻灯片。`);
  let slidePath = "";
  readXml(xml(presentationRels, manifest), (tag) => {
    if (tag.local !== "Relationship" || tag.attributes.Id?.value !== slideIds[page - 1]) return;
    const target = tag.attributes.Target?.value;
    if (
      target &&
      tag.attributes.Type?.value.endsWith("/slide") &&
      tag.attributes.TargetMode?.value !== "External"
    ) {
      slidePath = target.startsWith("/")
        ? posix.normalize(target.slice(1))
        : posix.join("ppt", target);
    }
  });
  if (!/^ppt\/slides\/[^/]+\.xml$/i.test(slidePath)) throw new Error("无法定位这张幻灯片。");
  const slide = await readArchiveXml(bytes, new Set([slidePath]));
  const parser = new SaxesParser({ xmlns: true });
  let enabled = false;
  let text = "";
  let truncated = false;
  parser.on("opentag", (tag) => {
    enabled = tag.local === "t" && tag.uri.includes("/drawingml/");
  });
  parser.on("text", (value) => {
    if (!enabled) return;
    if (text.length + value.length > maxText) truncated = true;
    if (text.length < maxText) text += value.slice(0, maxText - text.length);
  });
  parser.on("closetag", (tag) => {
    enabled = false;
    if (tag.local === "p" && tag.uri.includes("/drawingml/") && text.length < maxText) text += "\n";
  });
  parser.write(xml(slidePath, slide)).close();
  return { page, pages: slideIds.length, text: text.trim(), truncated };
}
