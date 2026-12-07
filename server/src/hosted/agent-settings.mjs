import { z } from "zod";
import { fail } from "./http.mjs";

export const agentSettingsInput = z.strictObject({
  instructions: z.string().trim().max(4000).default(""),
  modelId: z.string().trim().min(1).max(180).nullable().default(null),
  maxOutputTokens: z.int().min(64).max(4096).nullable().default(null),
  permissions: z.array(z.enum(["skills", "resources", "input", "integrations"])).max(4).optional(),
  expectedRevision: z.uuid().nullable(),
});

export function createAgentSettings(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_personal_settings (
    actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('chat','workspace')),
    revision TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(actor_id,kind)
  ) STRICT;`);
  const current = db.prepare("SELECT revision,data FROM agent_personal_settings WHERE actor_id=? AND kind=?");
  const save = db.prepare(`INSERT INTO agent_personal_settings VALUES (?,?,?,?) ON CONFLICT(actor_id,kind) DO UPDATE SET
    revision=excluded.revision,data=excluded.data WHERE agent_personal_settings.revision IS ?`);
  return {
    read(actorId, kind) {
      const row = current.get(actorId, kind);
      return row ? { ...JSON.parse(row.data), revision: row.revision }
        : { instructions: "", modelId: null, maxOutputTokens: null, revision: null };
    },
    save(actorId, kind, { expectedRevision, ...data }) {
      if ((current.get(actorId, kind)?.revision ?? null) !== expectedRevision) fail("conflict", "Agent 设置已更新，请刷新后重试。");
      const revision = crypto.randomUUID();
      if (save.run(actorId, kind, revision, JSON.stringify(data), expectedRevision).changes !== 1) fail("conflict");
      return { ...data, revision };
    },
  };
}
