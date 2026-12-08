import { parse } from "parse5";
import { HttpError } from "../shared/http.mjs";
import { sanitizeImage } from "./image-meta.mjs";

export const artifactExtension = mime => mime.startsWith("text/html") ? "html" : mime.startsWith("image/") ? mime.split("/")[1] : "md";

// Keep the original message for history; only unwrap a whole HTML delivery for the file.
export function textArtifact(text, format) {
  const content = text.trim().replace(/^#[ \t]+[^\r\n]+\r?\n+/, "").trim();
  const block = /^```html[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content);
  const html = format === "html" || (format !== "markdown" && (block || /^```html\b/i.test(content)
    || /^(?:<!doctype\s+html\s*>|<html(?:\s|>))/i.test(content)));
  if (html && /^```/.test(content) && !block) {
    throw new HttpError(422, "HTML 代码块尚未完成，请继续生成后再保存为作品", "artifact_invalid");
  }
  return html ? { text: block?.[1] ?? content, mimeType: "text/html; charset=utf-8" }
    : { text, mimeType: "text/markdown; charset=utf-8" };
}

export function checkTextArtifact(text, format) {
  const file = textArtifact(text, format);
  const warnings = new Set();
  const checks = { document: "passed", structure: "passed", resources: "passed" };
  if (file.mimeType.startsWith("text/html")) {
    const errors = [];
    const document = parse(file.text, { onParseError: error => errors.push(error.code) });
    if (errors.length) {
      checks.structure = "warning";
      warnings.add("HTML 解析器修正了结构，请核对预览：" + [...new Set(errors)].slice(0, 5).join("、"));
    }
    const pending = [document];
    while (pending.length) {
      const node = pending.pop();
      const attrs = Object.fromEntries((node.attrs ?? []).map(attr => [attr.name, attr.value]));
      for (const name of ["src", "href", "srcset", "poster", "data"]) {
        const value = attrs[name];
        if (value && !value.startsWith("#") && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)) {
          checks.resources = "warning";
          warnings.add("包含外部或相对资源，未联网核验；隔离预览会阻止加载，下载后可能无法独立打开。");
        }
      }
      if (node.tagName === "img" && /^data:/i.test(attrs.src ?? "")) {
        try {
          const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([a-z0-9+/=\s]+)$/i.exec(attrs.src);
          if (!match) throw new Error("unsupported image");
          const image = sanitizeImage(Buffer.from(match[2], "base64"), match[1].toLowerCase());
          if ((attrs.width && Number(attrs.width) !== image.width) || (attrs.height && Number(attrs.height) !== image.height)) {
            warnings.add("内嵌图片的声明尺寸与实际尺寸不同，请核对显示比例。");
            checks.resources = "warning";
          }
        } catch {
          warnings.add("内嵌图片无法读取或格式不受支持。");
          checks.resources = "warning";
        }
      }
      const css = (attrs.style ?? "") + (node.tagName === "style" ? (node.childNodes ?? []).map(child => child.value ?? "").join("") : "");
      if (/@import|url\s*\(/i.test(css)) {
        checks.resources = "warning";
        warnings.add("样式引用了资源，未联网核验；请使用可独立打开的内联样式。");
      }
      if (["script", "iframe", "object", "embed", "form"].includes(node.tagName) || Object.keys(attrs).some(name => /^on/i.test(name))) {
        warnings.add("隔离预览已禁用脚本、嵌入与表单操作；下载的 HTML 保留原始内容，请确认后打开。");
      }
      pending.push(...node.childNodes ?? []);
      if (node.content) pending.push(node.content);
    }
  } else {
    if (/!\[[^\]]*\]\(|<img\b|^\s*\[[^\]]+\]:/im.test(text)) {
      checks.resources = "warning";
      warnings.add("文档包含资源引用，未联网核验；Markdown 预览不会自动加载图片。");
    }
  }
  return { status: warnings.size ? "warning" : "passed", checks, warnings: [...warnings] };
}
