import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function json(res, status, value) {
  res.writeHead(status, {"Content-Type": "application/json; charset=utf-8"});
  res.end(JSON.stringify(value));
}

export async function readBody(req, limit, { destroyOnReturn = true } = {}) {
  if (Number(req.headers["content-length"]) > limit) throw new HttpError(413, "请求过长");
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn })) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, "请求过长");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const mediaTypes = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".ico": "image/x-icon",
};

export function staticTarget(webDir, path) {
  let decoded;
  try { decoded = decodeURIComponent(path); }
  catch { throw new HttpError(400, "无效路径"); }
  const target = resolve(webDir, "." + (decoded === "/" ? "/index.html" : decoded));
  if (!target.startsWith(webDir + sep)) throw new HttpError(404, "文件不存在");
  return target;
}

export async function readStaticFile(target, extraTypes) {
  let data;
  try { data = await readFile(target); }
  catch (error) {
    if (["ENOENT", "EISDIR", "ENOTDIR"].includes(error.code)) {
      throw new HttpError(404, "文件不存在");
    }
    throw error;
  }
  const extension = extname(target);
  return { data, type: extraTypes?.[extension] ?? mediaTypes[extension] ?? "application/octet-stream" };
}
