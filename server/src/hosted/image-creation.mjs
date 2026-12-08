import { createHash } from "node:crypto";
import { generateImage, APICallError } from "ai";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { connectLiteLLM } from "../shared/litellm.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { failedToolResult } from "../harness/tools/results.mjs";
import { externalEffectKey } from "../harness/core/recovery.mjs";
import { imageInput, imageTools } from "../harness/tools/image-tools.mjs";
import { persistenceGuard } from "../harness/core/persistence-policy.mjs";
import { sanitizeImage } from "./image-meta.mjs";
import { encryption } from "./secrets.mjs";
import { quotaClock } from "./models.mjs";
import { transaction } from "./db.mjs";
import { requireWriter } from "./rooms.mjs";
import { HttpError } from "../shared/http.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const maxBytes = 30 * 1024 * 1024;
const types = new Set(["image/png", "image/jpeg", "image/webp"]);
const unknown = () => failedToolResult("unknown", new HarnessError("tool_result_unknown"));


async function boundedJson(response, limit) {
  if (+response.headers.get("content-length") > limit) { await response.body?.cancel(); throw new HarnessError("tool_output_limit"); }
  const chunks = []; let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new HarnessError("tool_output_limit");
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { throw new HarnessError("tool_invalid_output"); }
}

// The job ledger is a domain service. Tools receive scoped resource IDs, never storage keys or SQL access.
export function createImageCreation({ db, config, rooms, storage, signal: shutdownSignal }) {
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS image_jobs (
      tool_call_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, session_id TEXT NOT NULL, actor_id TEXT NOT NULL,
      request_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, quota_day TEXT NOT NULL, connection_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('submitted','waiting','received','completed','failed','unknown')),
      external_job_id TEXT, receipt TEXT, result TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, next_poll_at INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE IF NOT EXISTS image_assets (
      id TEXT PRIMARY KEY, tool_call_id TEXT NOT NULL REFERENCES image_jobs(tool_call_id),
      session_id TEXT NOT NULL, actor_id TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE,
      media_type TEXT NOT NULL, size INTEGER NOT NULL, checksum TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
      ordinal INTEGER NOT NULL, UNIQUE(tool_call_id, ordinal)
    ) STRICT;
  `));
  const clock = quotaClock(config.timeZone);
  const cipher = encryption(config.secret, "image-job-receipt-v1");
  const find = id => db.prepare("SELECT * FROM image_jobs WHERE tool_call_id=?").get(id);
  const assets = id => db.prepare("SELECT * FROM image_assets WHERE tool_call_id=? ORDER BY ordinal").all(id);
  function access(scope, write = true) {
    const room = rooms.requireMember(scope.sessionId, scope.actorId);
    if (write) requireWriter(room);
    return room;
  }
  function connection() {
    if (!config.harnessRoomOperations || !config.image || !config.defaultGateway) throw new HarnessError("model_incompatible");
    return { ...config.defaultGateway, imageModel: config.image.modelId };
  }
  function connectionHash() {
    const settings = connection();
    return hash(JSON.stringify([settings.baseURL, hash(settings.apiKey), config.image]));
  }
  function reference(id, scope) {
    access(scope);
    const asset = db.prepare("SELECT * FROM image_assets WHERE id=?").get(id);
    if (asset) {
      if (asset.session_id !== scope.sessionId || asset.actor_id !== scope.actorId) {
        const roomId = rooms.workbenchRoom(scope.sessionId, scope.actorId) ?? scope.sessionId;
        if (!db.prepare("SELECT 1 FROM room_image_links WHERE asset_id=? AND room_id=?").get(id, roomId)) throw new HarnessError("forbidden");
        rooms.requireMember(roomId, scope.actorId);
      }
      return asset;
    }
    const file = db.prepare("SELECT * FROM files WHERE id=? AND state='ready'").get(id);
    if (!file || file.room_id !== scope.sessionId || (!file.message_id && file.uploader_id !== scope.actorId)) throw new HarnessError("forbidden");
    return { ...file, checksum: file.sha256 };
  }
  async function read(row, signal) {
    signal?.throwIfAborted();
    const item = await storage.get(row.storage_key, { signal });
    try {
      if (row.size > maxBytes || item.size !== row.size) throw new HarnessError("tool_invalid_output");
      const chunks = []; let size = 0;
      for await (const chunk of item.stream) {
        size += chunk.length;
        if (size > row.size) throw new HarnessError("tool_output_limit");
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== row.size || hash(bytes) !== row.checksum) throw new HarnessError("tool_invalid_output");
      return bytes;
    } finally { item.stream.destroy(); }
  }
  function validate(raw, scope, name) {
    const args = imageInput.parse(raw);
    access(scope); connection();
    if (args.count > config.image.maxCount || args.size && !config.image.sizes.includes(args.size)
      || args.referenceIds.length && !config.image.edit
      || name === "generate_image" && args.referenceIds.length || name === "edit_image" && !args.referenceIds.length) {
      throw new HarnessError("model_incompatible");
    }
    for (const [, number] of args.prompt.matchAll(/@图(\d+)/g)) {
      if (+number < 1 || +number > args.referenceIds.length) throw new HarnessError("invalid_input");
    }
    args.referenceIds.forEach(id => reference(id, scope));
    persistenceGuard([config.defaultGateway.apiKey, config.secret])(args);
    return args;
  }
  function result(id) {
    const job = find(id);
    const run = job && JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(job.run_id).data);
    return { status: "completed", modelContent: { images: assets(id).map(row => ({ id: row.id, baseVersionId: run?.input.baseVersionId ?? null,
      mediaType: row.media_type, width: row.width, height: row.height, url: `/api/image-assets/${row.id}` })) },
      artifactRefs: [], displayData: { title: "图片已生成，发布作品需另行确认" }, usage: null, error: null };
  }
  async function receive(job, images) {
    let total = 0;
    const clean = images.map(image => {
      const bytes = Buffer.from(image.base64, "base64"); total += bytes.length;
      const mediaType = detectMediaType({ data: bytes, topLevelType: "image" });
      if (!types.has(mediaType) || total > maxBytes) throw new HarnessError("tool_invalid_output");
      const sanitized = sanitizeImage(bytes, mediaType);
      return { ...sanitized, mediaType };
    });
    const args = JSON.parse(job.result);
    if (clean.length !== args.count) throw new HarnessError("tool_invalid_output");
    // Persist the paid response before object storage. Recovery never buys the same image again.
    db.prepare("UPDATE image_jobs SET state='received',receipt=?,updated_at=? WHERE tool_call_id=?")
      .run(cipher.encrypt(JSON.stringify(clean.map(image => ({ ...image, bytes: image.bytes.toString("base64") })))), new Date().toISOString(), job.tool_call_id);
    return storeReceived(find(job.tool_call_id));
  }
  async function storeReceived(job) {
    const images = JSON.parse(cipher.decrypt(job.receipt));
    for (const [ordinal, image] of images.entries()) {
      const bytes = Buffer.from(image.bytes, "base64"), checksum = hash(bytes);
      const seed = hash(`${job.tool_call_id}:${ordinal}`);
      const id = `${seed.slice(0,8)}-${seed.slice(8,12)}-4${seed.slice(13,16)}-8${seed.slice(17,20)}-${seed.slice(20,32)}`;
      const storageKey = `image-results/${job.session_id}/${id}/${checksum}`;
      await storage.put(storageKey, bytes, image.mediaType);
      db.prepare(`INSERT OR IGNORE INTO image_assets
        (id,tool_call_id,session_id,actor_id,storage_key,media_type,size,checksum,width,height,ordinal) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, job.tool_call_id, job.session_id, job.actor_id, storageKey, image.mediaType, bytes.length, checksum, image.width, image.height, ordinal);
    }
    db.prepare("UPDATE image_jobs SET state='completed',receipt=NULL,updated_at=? WHERE tool_call_id=?")
      .run(new Date().toISOString(), job.tool_call_id);
    return result(job.tool_call_id);
  }
  function quota(actorId) {
    const day = clock.dayAt(Date.now());
    const used = db.prepare("SELECT coalesce(sum(json_extract(result,'$.count')),0) AS n FROM image_jobs WHERE actor_id=? AND quota_day=? AND state<>'failed'").get(actorId, day).n;
    const total = db.prepare("SELECT coalesce(sum(json_extract(result,'$.count')),0) AS n FROM image_jobs WHERE quota_day=? AND state<>'failed'").get(day).n;
    return { day, used, total, limit: config.dailyLimit, resetsAt: clock.resetsAt(Date.now(), day) };
  }
  const service = {
    quota,
    available(scope, name) {
      try { access(scope); connection(); return name !== "edit_image" || config.image.edit; }
      catch { return false; }
    },
    bind(args, scope, name) {
      try { validate(args, scope, name); return { kind: "room", id: scope.sessionId }; }
      catch { return null; }
    },
    validate,
    settings(user) { return { ...connection(), chatModel: config.image.modelId, skill: "none", usage: null,
      profile: { version: 1, provider: "litellm", kind: "image", protocol: "openai-images",
        capabilities: ["generateImage", ...(config.image.edit ? ["editImage"] : [])] } }; },
    result,
    async execute(raw, scope, context) {
      const args = validate(raw, scope), settings = connection();
      const { toolCallId, runId, signal } = context;
      const key = externalEffectKey(runId, toolCallId), summary = hash(JSON.stringify(args));
      let job = find(toolCallId);
      if (job) {
        if (job.request_hash !== summary || job.actor_id !== scope.actorId || job.session_id !== scope.sessionId) throw new HarnessError("conflict");
        if (job.state === "completed") return result(toolCallId);
        if (job.state === "received") return storeReceived(job);
        if (job.state === "failed") return failedToolResult("failed", new HarnessError("external_failed"));
        return unknown();
      }
      let references;
      try {
        references = await Promise.all(args.referenceIds.map(async id => {
          const row = reference(id, scope), bytes = await read(row, signal);
          reference(id, scope); return bytes;
        }));
        access(scope); signal.throwIfAborted();
      } catch (error) {
        return failedToolResult("failed", error instanceof HarnessError ? error : new HarnessError("tool_error"));
      }
      const time = new Date().toISOString();
      let inserted;
      try {
        inserted = transaction(db, () => {
          if (find(toolCallId)) return false;
          const remaining = quota(scope.actorId);
          if (remaining.used + args.count > remaining.limit
            || config.dailyTotalLimit && remaining.total + args.count > config.dailyTotalLimit) throw new HarnessError("budget_exceeded");
          db.prepare(`INSERT INTO image_jobs
            (tool_call_id,run_id,session_id,actor_id,request_key,request_hash,quota_day,connection_hash,state,result,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,?,'submitted',?,?,?)`).run(toolCallId, runId, scope.sessionId, scope.actorId, key, summary,
              remaining.day, connectionHash(), JSON.stringify(args), time, time);
          return true;
        });
      } catch (error) {
        if (error.code === "budget_exceeded") return failedToolResult("failed", error);
        throw error;
      }
      if (!inserted) return unknown();
      try {
        const gatewayFetch = async (url, init) => {
          const response = await fetch(url, { ...init, redirect: "error" });
          // Explicit optional gateway extension; ordinary OpenAI/LiteLLM responses stay on the SDK path.
          if (config.image.asyncJobs && response.status === 202) {
            const receipt = await boundedJson(response, 4096);
            if (typeof receipt.id !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(receipt.id)) throw new HarnessError("tool_invalid_output");
            db.prepare("UPDATE image_jobs SET state='waiting',external_job_id=?,updated_at=? WHERE tool_call_id=?")
              .run(receipt.id, new Date().toISOString(), toolCallId);
            throw new HarnessError("tool_result_unknown");
          }
          if (response.ok) {
            const receipt = await boundedJson(response, 44 * 1024 * 1024);
            if (!Array.isArray(receipt.data) || receipt.data.length !== args.count
              || receipt.data.some(image => typeof image.b64_json !== "string" || image.url)) throw new HarnessError("tool_invalid_output");
            await receive(find(toolCallId), receipt.data.map(image => ({ base64: image.b64_json })));
            return new Response(JSON.stringify(receipt), { status: response.status, headers: { "Content-Type": "application/json" } });
          }
          return response;
        };
        const output = await generateImage({ model: connectLiteLLM({ ...settings, fetch: gatewayFetch }).image(settings.imageModel),
          prompt: references.length ? { text: args.prompt, images: references } : args.prompt,
          n: args.count, maxImagesPerCall: args.count, size: args.size ?? config.image.sizes[0],
          headers: { "Idempotency-Key": key }, maxRetries: 0, abortSignal: signal });
        if (output.warnings.length) throw new HarnessError("model_incompatible");
        const value = find(toolCallId).state === "completed" ? result(toolCallId)
          : await receive(find(toolCallId), output.images.map(image => ({ base64: image.base64 })));
        access(scope); signal.throwIfAborted();
        return value;
      } catch (error) {
        job = find(toolCallId);
        if (job.state === "received" || job.state === "completed" || job.state === "waiting") return unknown();
        const rejected = APICallError.isInstance(error) && [400, 401, 403, 404, 413, 422, 429].includes(error.statusCode);
        db.prepare("UPDATE image_jobs SET state=?,updated_at=? WHERE tool_call_id=?").run(rejected ? "failed" : "unknown", new Date().toISOString(), toolCallId);
        return rejected ? failedToolResult("failed", new HarnessError("external_failed")) : unknown();
      }
    },
    guidance(scope) {
      const capabilities = config.image ? `支持尺寸 ${config.image.sizes.join(", ")}，每次 1～${config.image.maxCount} 张。` : "图片模型未配置。";
      if (!scope) return capabilities;
      access(scope);
      const recent = db.prepare(`SELECT a.id FROM image_assets a JOIN image_jobs j ON j.tool_call_id=a.tool_call_id
        WHERE a.session_id=? AND a.actor_id=? AND j.state='completed' ORDER BY j.created_at DESC,a.ordinal DESC LIMIT 4`)
        .all(scope.sessionId, scope.actorId).map(image => image.id);
      return capabilities + (recent.length ? `当前会话最近生成的图片 ID（最新在前）：${recent.join(", ")}。` : "当前会话还没有生成图。");
    },
    tools(scope) { return imageTools(service, scope); },
    async asset(id, actorId, signal) {
      const row = db.prepare("SELECT * FROM image_assets WHERE id=?").get(id);
      if (!row) throw new HttpError(404, "图片不存在", "not_found");
      const scope = { sessionId: row.session_id, actorId };
      const authorize = () => {
        if (row.actor_id === actorId) {
          try { access(scope, false); return; } catch { /* A published version has its own Room ACL. */ }
        }
        const links = db.prepare("SELECT room_id FROM room_image_links WHERE asset_id=?").all(id);
        for (const link of links) {
          try { rooms.requireMember(link.room_id, actorId); return; } catch { /* Try the remaining published scopes. */ }
        }
        throw new HttpError(403, "图片只属于生成者，尚未发布到有权限的房间", "forbidden");
      };
      authorize();
      const bytes = await read(row, signal);
      authorize();
      const job = find(row.tool_call_id);
      const run = JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(job.run_id).data);
      return { ...row, bytes, runId: job.run_id, baseVersionId: run.input.baseVersionId ?? null };
    },
    async readReference(id, scope, signal) {
      const row = reference(id, scope), bytes = await read(row, signal);
      reference(id, scope); return { ...row, bytes };
    },
    jobsForRun(runId, actorId) {
      return db.prepare("SELECT * FROM image_jobs WHERE run_id=? AND actor_id=? ORDER BY created_at").all(runId, actorId);
    },
    async poll(job) {
      access({ sessionId: job.session_id, actorId: job.actor_id });
      if (job.state === "completed") return result(job.tool_call_id);
      if (job.state === "failed") return failedToolResult("failed", new HarnessError("external_failed"));
      if (!db.prepare("UPDATE image_jobs SET next_poll_at=? WHERE tool_call_id=? AND next_poll_at<=?")
        .run(Date.now() + 2000, job.tool_call_id, Date.now()).changes) return null;
      if (job.state === "received") return storeReceived(job);
      if (!config.image.asyncJobs || job.connection_hash !== connectionHash()) return null;
      const settings = connection(), key = job.external_job_id ?? job.request_key;
      const base = `${settings.baseURL}/images/jobs/${encodeURIComponent(key)}`;
      const headers = { Authorization: `Bearer ${settings.apiKey}` };
      if (job.cancel_requested) {
        const cancelled = await fetch(base + "/cancel", { method: "POST", headers,
          redirect: "error", signal: AbortSignal.any([shutdownSignal, AbortSignal.timeout(8000)]) });
        // A cancel acknowledgement must also carry an authoritative final state. A 202 isn't confirmation.
        if (cancelled.ok) {
          const receipt = await boundedJson(cancelled, 4096);
          if (receipt.id === job.external_job_id && ["failed", "cancelled"].includes(receipt.status)) {
            db.prepare("UPDATE image_jobs SET state='failed',updated_at=? WHERE tool_call_id=?").run(new Date().toISOString(), job.tool_call_id);
            return failedToolResult("failed", new HarnessError("external_failed"));
          }
        } else await cancelled.body?.cancel();
      }
      const response = await fetch(base, { headers, redirect: "error", signal: AbortSignal.any([shutdownSignal, AbortSignal.timeout(8000)]) });
      if (!response.ok) { await response.body?.cancel(); return null; }
      const receipt = await boundedJson(response, 44 * 1024 * 1024);
      if (typeof receipt.id !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(receipt.id)
        || job.external_job_id && receipt.id !== job.external_job_id) throw new HarnessError("tool_invalid_output");
      if (!job.external_job_id && receipt.request_key !== job.request_key) throw new HarnessError("tool_invalid_output");
      if (!job.external_job_id) db.prepare("UPDATE image_jobs SET external_job_id=? WHERE tool_call_id=?").run(receipt.id, job.tool_call_id);
      if (["failed", "cancelled", "expired"].includes(receipt.status)) {
        db.prepare("UPDATE image_jobs SET state='failed',updated_at=? WHERE tool_call_id=?").run(new Date().toISOString(), job.tool_call_id);
        return failedToolResult("failed", new HarnessError("external_failed"));
      }
      if (receipt.status !== "completed") return null;
      if (!Array.isArray(receipt.data) || receipt.data.length > 4
        || receipt.data.some(image => typeof image.b64_json !== "string" || image.b64_json.length > maxBytes * 1.4)) throw new HarnessError("tool_invalid_output");
      return receive(find(job.tool_call_id), receipt.data.map(image => ({ base64: image.b64_json })));
    },
    cancel(runId, actorId) {
      const jobs = service.jobsForRun(runId, actorId);
      jobs.forEach(job => access({ sessionId: job.session_id, actorId }));
      db.prepare("UPDATE image_jobs SET cancel_requested=1 WHERE run_id=? AND actor_id=?").run(runId, actorId);
      return jobs.length > 0;
    },
  };
  return service;
}
