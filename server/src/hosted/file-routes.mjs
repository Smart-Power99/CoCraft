import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { HttpError, readBody } from "../shared/http.mjs";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { requireImageType, sanitizeImage } from "./image-meta.mjs";
import { toFileRef } from "./messages.mjs";
import { quotaClock } from "./models.mjs";
import { requireWriter } from "./rooms.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { imagePart } from "../harness/context/hosted-context.mjs";
import { attachmentBytesLimit } from "../harness/tools/read-tools.mjs";

const hour = 60 * 60 * 1000;
const unsentLifetime = 24 * hour;
const dailyLimit = 200;
const pendingLimit = 20;

async function uploadBytes(req, limit) {
  try {
    return await readBody(req, limit, { destroyOnReturn: false });
  } catch (error) {
    if (error instanceof HttpError && error.status === 413) {
      throw new HttpError(413, `图片不能超过 ${limit} 字节`, "upload_too_large");
    }
    throw error;
  }
}

function matchesETag(header, etag) {
  return header?.trim() === "*" || header?.split(",").some(tag => tag.trim().replace(/^W\//, "") === etag);
}

export function createFileRoutes({ db, config, storage, rooms, signal }) {
  const clock = quotaClock(config.timeZone);
  const inFlight = new Map();
  const select = db.prepare("SELECT * FROM files WHERE id = ? AND state = 'ready'");
  const insert = db.prepare(`INSERT INTO files
    (id, room_id, uploader_id, storage_key, media_type, size, width, height, sha256, created_at, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading')`);
  const ready = db.prepare("UPDATE files SET state = 'ready' WHERE id = ? AND state = 'uploading'");
  const usedToday = db.prepare("SELECT count FROM upload_usage_daily WHERE uploader_id = ? AND day = ?");
  const recordUpload = db.prepare(`INSERT INTO upload_usage_daily (uploader_id, day, count) VALUES (?, ?, 1)
    ON CONFLICT(uploader_id, day) DO UPDATE SET count = count + 1`);
  const pending = db.prepare(`SELECT count(*) AS count FROM files
    WHERE uploader_id = ? AND message_id IS NULL AND state = 'ready'`);
  const discard = db.prepare("UPDATE files SET state = 'deleting' WHERE id = ? AND state = 'uploading'");
  const expire = db.prepare(`UPDATE files SET state = 'deleting'
    WHERE message_id IS NULL AND state <> 'deleting' AND created_at < ?`);
  const expired = db.prepare("SELECT id, storage_key FROM files WHERE message_id IS NULL AND state = 'deleting'");
  const remove = db.prepare("DELETE FROM files WHERE id = ? AND state = 'deleting' AND message_id IS NULL");

  function checkLimits(userId, day, reserved = 0) {
    if ((usedToday.get(userId, day)?.count ?? 0) + reserved >= dailyLimit) {
      fail("rate_limited", "每天最多上传 200 张图片");
    }
    if (pending.get(userId).count + reserved >= pendingLimit) {
      fail("rate_limited", "最多同时保留 20 张未发送的图片");
    }
  }

  async function deleteFile(file) {
    await storage.delete(file.storage_key, { signal });
    remove.run(file.id);
  }

  async function cleanup() {
    // Mark first so a concurrent send cannot attach a file being deleted.
    const cutoff = new Date(Date.now() - unsentLifetime).toISOString();
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_jobs'").get()) {
      db.prepare(`UPDATE files SET state='deleting' WHERE message_id IS NULL AND state<>'deleting' AND created_at<?
        AND NOT EXISTS (SELECT 1 FROM image_jobs j,json_each(j.result,'$.referenceIds') ref WHERE ref.value=files.id)`)
        .run(cutoff);
    } else expire.run(cutoff);
    let failed = false;
    for (const file of expired.all()) {
      if (signal.aborted) return;
      try { await deleteFile(file); }
      catch { failed = true; }
    }
    if (failed && !signal.aborted) console.error("Hosted 清理未发送图片失败，下次将重试");
  }

  let sweeping;
  function sweep() {
    sweeping ??= cleanup().catch(() => {
      if (!signal.aborted) console.error("Hosted 清理未发送图片失败，下次将重试");
    }).finally(() => { sweeping = null; });
  }
  const timer = setInterval(sweep, hour).unref();
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  sweep();

  return {
    async readForRun({ fileId, sessionId, messageId, actorId }, readSignal, { inlineImage = false } = {}) {
      function authorizedFile() {
        try { rooms.requireMember(sessionId, actorId); }
        catch (error) {
          if ([403, 404].includes(error.status)) throw new HarnessError("forbidden");
          throw error;
        }
        const row = select.get(fileId);
        if (!row || row.room_id !== sessionId || row.message_id !== messageId) throw new HarnessError("forbidden");
        return row;
      }
      const file = authorizedFile();
      if (file.size > (inlineImage ? config.uploadMaxBytes : attachmentBytesLimit)) throw new HarnessError("tool_output_limit");
      const { image, mediaType } = await imagePart(storage, file, readSignal);
      if (authorizedFile().sha256 !== file.sha256 || createHash("sha256").update(image).digest("hex") !== file.sha256) {
        throw new HarnessError("tool_invalid_output");
      }
      return { fileId, mediaType, base64: image.toString("base64") };
    },
    async upload(req, { room, user }, access) {
      requireWriter(room);
      const mediaType = requireImageType(req.headers["content-type"]);
      const reserved = inFlight.get(user.id) ?? 0;
      checkLimits(user.id, clock.dayAt(Date.now()), reserved);
      inFlight.set(user.id, reserved + 1);
      try {
        const raw = await uploadBytes(req, config.uploadMaxBytes);
        const { bytes, width, height } = sanitizeImage(raw, mediaType);
        requireWriter(access().room);
        const id = randomUUID();
        const key = `rooms/${room.id}/${id}`;
        const hash = createHash("sha256").update(bytes).digest("hex");
        // Keep a record of interrupted writes so the sweep can reclaim them.
        insert.run(id, room.id, user.id, key, mediaType, bytes.length, width, height, hash, now());
        try {
          await storage.put(key, bytes, mediaType);
          requireWriter(access().room);
          const day = clock.dayAt(Date.now());
          transaction(db, () => {
            checkLimits(user.id, day);
            if (!ready.run(id).changes) fail("not_found", "图片上传已过期");
            recordUpload.run(user.id, day);
          });
        } catch (error) {
          if (discard.run(id).changes) {
            try { await deleteFile({ id, storage_key: key }); }
            catch { if (!signal.aborted) console.error("Hosted 删除未完成的图片上传失败，下次将重试"); }
          }
          throw error;
        }
        return toFileRef({ id, media_type: mediaType, size: bytes.length, width, height });
      } finally {
        const remaining = inFlight.get(user.id) - 1;
        if (remaining) inFlight.set(user.id, remaining);
        else inFlight.delete(user.id);
      }
    },
    async read(req, res, id, authenticate) {
      function authorize() {
        const { user } = authenticate();
        const file = select.get(id);
        if (!file) fail("not_found", "没有找到这张图片");
        rooms.requireMember(file.room_id, user.id);
        if (!file.message_id && file.uploader_id !== user.id) fail("forbidden");
        return file;
      }

      const file = authorize();
      const etag = `"${file.sha256}"`;
      const headers = {
        "Content-Type": file.media_type,
        "Content-Disposition": "inline",
        "Cache-Control": "private, no-cache",
        ETag: etag,
      };
      if (matchesETag(req.headers["if-none-match"], etag)) return res.writeHead(304, headers).end();

      const reader = new AbortController();
      const abort = () => reader.abort();
      res.once("close", abort);
      let item;
      try {
        item = await storage.get(file.storage_key, { signal: reader.signal });
        authorize();
        if (item.size !== file.size) throw new Error("存储对象大小与记录不一致");
        res.writeHead(200, { ...headers, "Content-Length": file.size });
        await pipeline(item.stream, res);
      } finally {
        res.off("close", abort);
        item?.stream.destroy();
      }
    },
    close: () => sweeping,
  };
}
