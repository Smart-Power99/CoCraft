import { realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { readStaticFile, staticTarget } from "../shared/http.mjs";
import { fail } from "./http.mjs";

const compress = promisify(gzip);
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' https:; "
  + "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const extraTypes = {
  ".avif": "image/avif", ".gif": "image/gif", ".jpeg": "image/jpeg", ".jpg": "image/jpeg",
  ".json": "application/json; charset=utf-8", ".mjs": "text/javascript", ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".webp": "image/webp", ".woff": "font/woff",
};

function acceptsGzip(header) {
  return header?.split(",").some(encoding => {
    const [name, quality] = encoding.toLowerCase().trim().split(/\s*;\s*/);
    return name === "gzip" && (quality === undefined || Number(quality.replace(/^q\s*=\s*/, "")) > 0);
  });
}

export function createStatic(webDir) {
  const compressed = new Map();

  async function locate(webRoot, target) {
    try {
      const file = await realpath(join(webRoot, relative(webDir, target)));
      if (file !== webRoot && !file.startsWith(webRoot + sep)) fail("not_found");
      const info = await stat(file);
      return info.isFile() ? { file, info } : null;
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
      throw error;
    }
  }

  return async function serve(req, res, path) {
    if (req.method !== "GET" && req.method !== "HEAD") fail("not_found");
    if (path.includes("%00")) fail("invalid_input", "无效路径");
    const target = staticTarget(webDir, path);
    const webRoot = await realpath(webDir).catch(error => {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) fail("not_found", "Hosted 网页尚未构建");
      throw error;
    });
    const hit = await locate(webRoot, target);
    const entry = hit ?? await locate(webRoot, join(webDir, "index.html"));
    if (!entry) fail("not_found", "Hosted 网页尚未构建");

    const { file, info } = entry;
    const useGzip = acceptsGzip(req.headers["accept-encoding"]);
    let response = useGzip ? compressed.get(file) : null;
    if (!response || response.mtime !== info.mtimeMs || response.size !== info.size) {
      const { data, type } = await readStaticFile(file, extraTypes);
      response = { data: useGzip ? await compress(data) : data, type, mtime: info.mtimeMs, size: info.size };
      if (useGzip) compressed.set(file, response);
    }
    if (hit && target.startsWith(join(webDir, "assets") + sep)) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    }
    if (response.type.startsWith("text/html")) res.setHeader("Content-Security-Policy", csp);
    res.setHeader("Vary", "Accept-Encoding");
    if (useGzip) res.setHeader("Content-Encoding", "gzip");
    res.writeHead(200, { "Content-Type": response.type, "Content-Length": response.data.length });
    res.end(req.method === "HEAD" ? undefined : response.data);
  };
}
