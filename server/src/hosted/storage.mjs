import { detectMediaType } from "@ai-sdk/provider-utils";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HttpError } from "../shared/http.mjs";
import { createS3Storage } from "./s3.mjs";

export class StorageStartupError extends Error {}

function localStorage(directory) {
  function target(key) {
    if (key.split("/").some(part => !/^[\w.-]+$/.test(part) || part === "." || part === "..")) {
      throw new Error("存储对象键无效");
    }
    return join(directory, key.slice(0, 2), key);
  }

  return {
    async put(key, bytes) {
      const path = target(key);
      const parent = dirname(path);
      await mkdir(parent, { recursive: true, mode: 0o700 });
      const temporary = join(parent, `.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async get(key, { signal } = {}) {
      signal?.throwIfAborted();
      let file;
      try {
        file = await open(target(key), "r");
        const info = await file.stat();
        if (!info.isFile()) throw new HttpError(404, "没有找到这张图片", "not_found");
        const prefix = Buffer.alloc(18);
        const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
        const mediaType = detectMediaType({ data: prefix.subarray(0, bytesRead), topLevelType: "image" });
        signal?.throwIfAborted();
        return { stream: file.createReadStream({ start: 0 }), size: info.size, mediaType: mediaType ?? "application/octet-stream" };
      } catch (error) {
        await file?.close();
        if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new HttpError(404, "没有找到这张图片", "not_found");
        throw error;
      }
    },
    async delete(key, { signal } = {}) {
      signal?.throwIfAborted();
      await rm(target(key), { force: true });
    },
  };
}

export async function createStorage(config) {
  if (config.storage.driver === "local") return localStorage(join(config.dataDir, "files"));
  const storage = createS3Storage(config.storage);
  try {
    await storage.checkBucket();
  } catch (error) {
    const detail = error.status === 404 ? "存储桶不存在，请检查 WE_FAMILY_S3_BUCKET"
      : error.status === 403 ? "存储桶拒绝访问，请检查 S3 密钥和存储桶权限"
      : Number.isInteger(error.status) ? `存储桶返回 HTTP ${error.status}，请检查 S3 地址、区域和配置`
      : "无法连接存储，请检查 WE_FAMILY_S3_ENDPOINT 和网络";
    throw new StorageStartupError(`无法启动 Hosted 服务，S3 ${detail}`);
  }
  return storage;
}
