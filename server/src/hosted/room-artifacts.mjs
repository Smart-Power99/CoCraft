import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HttpError } from "../shared/http.mjs";
import { transaction } from "./db.mjs";
import { artifactExtension, checkTextArtifact, textArtifact } from "./text-artifact.mjs";

const mimeType = "text/markdown; charset=utf-8";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const unavailable = () => new HttpError(503, "作品文件暂时不可用，请稍后重试", "artifact_unavailable");

export function createRoomArtifacts(db, storage) {
  // Additive Room storage, readable even when the creation runtime is off.
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS room_artifacts (
      version_id TEXT PRIMARY KEY REFERENCES messages(id),
      room_id TEXT NOT NULL REFERENCES rooms(id),
      owner_id TEXT NOT NULL REFERENCES users(id),
      run_id TEXT,
      storage_key TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      checksum TEXT NOT NULL CHECK(length(checksum)=64),
      size INTEGER NOT NULL CHECK(size>0),
      created_at TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('room_run','workspace_draft','approved_tool','member','live_edit')),
      change_summary TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS room_artifact_shares (
      id TEXT PRIMARY KEY,
      version_id TEXT NOT NULL REFERENCES room_artifacts(version_id),
      room_id TEXT NOT NULL REFERENCES rooms(id),
      created_by TEXT NOT NULL REFERENCES users(id),
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS room_artifact_one_active_share ON room_artifact_shares(version_id)
      WHERE revoked_at IS NULL;
  `));
  const find = db.prepare(`SELECT version_id AS id, owner_id AS ownerId, run_id AS runId, mime_type AS mimeType,
    storage_key AS storageKey, checksum, size, created_at AS createdAt, source, change_summary AS changeSummary
    FROM room_artifacts WHERE room_id=? AND version_id=?`);
  const insertShare = db.prepare(`INSERT INTO room_artifact_shares
    (id, version_id, room_id, created_by, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const activeShare = db.prepare("SELECT 1 FROM room_artifact_shares WHERE room_id=? AND version_id=? AND revoked_at IS NULL");
  const shareForToken = db.prepare(`SELECT a.room_id AS roomId, a.version_id AS id, a.owner_id AS ownerId,
    a.run_id AS runId, a.mime_type AS mimeType, a.storage_key AS storageKey, a.checksum, a.size,
    a.created_at AS createdAt, a.source, a.change_summary AS changeSummary
    FROM room_artifact_shares s JOIN room_artifacts a ON a.version_id=s.version_id
    WHERE s.token_hash=? AND s.revoked_at IS NULL`);
  const revokeShares = db.prepare("UPDATE room_artifact_shares SET revoked_at=? WHERE room_id=? AND version_id=? AND revoked_at IS NULL");
  const insert = db.prepare(`INSERT INTO room_artifacts
    (version_id, room_id, owner_id, run_id, storage_key, mime_type, checksum, size, created_at, source, change_summary)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  function describe({ roomId, ownerId, requestId, text, format, bytes: binary, mimeType: contentType, source, runId = null, changeSummary }) {
    const file = binary ? null : textArtifact(text, format);
    if (file) checkTextArtifact(text, format);
    contentType ??= file?.mimeType ?? mimeType;
    const bytes = binary ?? Buffer.from(file.text, "utf8");
    const checksum = digest(bytes);
    // A repeated write to this key can only supply identical bytes.
    const attempt = digest(JSON.stringify([ownerId, requestId, source]));
    const storageKey = `artifacts/${roomId}/${attempt}/${checksum}.${artifactExtension(contentType)}`;
    return { roomId, ownerId, runId, storageKey, checksum, size: bytes.length, source, changeSummary, mimeType: contentType, bytes };
  }

  return {
    find: (roomId, versionId) => find.get(roomId, versionId),
    isShared: (roomId, versionId) => Boolean(activeShare.get(roomId, versionId)),
    share(roomId, versionId, createdBy) {
      if (!find.get(roomId, versionId)) return null;
      const token = randomBytes(32).toString("base64url");
      transaction(db, () => {
        const time = new Date().toISOString();
        revokeShares.run(time, roomId, versionId);
        insertShare.run(randomUUID(), versionId, roomId, createdBy, digest(Buffer.from(token)), time);
      });
      return token;
    },
    revokeShare(roomId, versionId) {
      return transaction(db, () => revokeShares.run(new Date().toISOString(), roomId, versionId).changes > 0);
    },
    findShared(token) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      return shareForToken.get(digest(Buffer.from(token))) ?? null;
    },
    describe,
    async store(input) {
      const artifact = describe(input);
      try { await storage.put(artifact.storageKey, artifact.bytes, artifact.mimeType); }
      catch { throw unavailable(); }
      return artifact;
    },
    link(versionId, artifact) {
      const { roomId, ownerId, runId, storageKey, checksum, size, source, changeSummary } = artifact;
      const version = db.prepare("SELECT created_at AS createdAt FROM messages WHERE room_id=? AND id=?").get(roomId, versionId);
      if (!version) throw new Error("作品版本不存在");
      insert.run(versionId, roomId, ownerId, runId, storageKey, artifact.mimeType ?? mimeType, checksum, size, version.createdAt, source,
        changeSummary ? JSON.stringify(changeSummary) : null);
    },
    async download(res, artifact, access) {
      const reader = new AbortController();
      const abort = () => reader.abort();
      res.once("close", abort);
      let item, bytes;
      try {
        item = await storage.get(artifact.storageKey, { signal: reader.signal });
        if (item.size !== artifact.size) throw unavailable();
        bytes = Buffer.alloc(artifact.size);
        let offset = 0;
        for await (const chunk of item.stream) {
          if (offset + chunk.length > bytes.length) throw unavailable();
          offset += chunk.copy(bytes, offset);
        }
        if (offset !== bytes.length || digest(bytes) !== artifact.checksum) throw unavailable();
        reader.signal.throwIfAborted();
      } catch {
        throw unavailable();
      } finally {
        res.off("close", abort);
        item?.stream.destroy();
      }
      access();
      res.writeHead(200, { "Content-Type": artifact.mimeType, "Content-Length": bytes.length,
        "Content-Disposition": `attachment; filename="cocraft-${artifact.id}.${artifactExtension(artifact.mimeType)}"`,
        "Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff" });
      res.end(bytes);
    },
  };
}
