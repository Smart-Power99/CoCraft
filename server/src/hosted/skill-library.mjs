import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HarnessError } from "../harness/core/errors.mjs";
import { parseSkill, pinSkill, referenceBytes, skillReferencePaths } from "../shared/skills.mjs";
import { transaction } from "../shared/sqlite-transaction.mjs";
import { fail } from "./http.mjs";

export const skillScopeKind = z.enum(["personal", "room", "approved"]);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const skillPackageInput = z.strictObject({
  document: z.string().min(1).max(256 * 1024),
  references: z.record(z.string().max(128), z.string().max(referenceBytes)).default({}),
  expectedRevision: revision.nullable().default(null),
});
export const skillToggleInput = z.strictObject({ enabled: z.boolean(), expectedRevision: revision });

function parsePackage({ document, references }) {
  try {
    const skill = parseSkill(document);
    const paths = skillReferencePaths(skill.body);
    if (Object.keys(references).length !== paths.length || paths.some(path =>
      !Object.hasOwn(references, path) || Buffer.byteLength(references[path]) > referenceBytes)) {
      throw Error("引用文件不符合声明");
    }
    return pinSkill(skill, references);
  } catch {
    fail("invalid_input", "技能需要有效的 SKILL.md 和它声明的 UTF-8 引用文件");
  }
}

export function createSkillLibrary(db, rooms, builtinSkills) {
  const builtin = new Map([...builtinSkills].map(([slug, skill]) =>
    [slug, { ...pinSkill(skill, skill.references ?? {}), source: "builtin" }]));
  const readPackages = db.prepare("SELECT * FROM agent_skill_packages WHERE kind=? AND scope_id=? ORDER BY slug");
  const findPackage = db.prepare("SELECT * FROM agent_skill_packages WHERE kind=? AND scope_id=? AND id=?");
  const readVersion = db.prepare("SELECT data FROM agent_skill_versions WHERE package_id=? AND revision=?");
  const add = db.prepare("INSERT INTO agent_skill_packages VALUES(?,?,?,?,?,1)");
  const putVersion = db.prepare("INSERT OR IGNORE INTO agent_skill_versions VALUES(?,?,?)");
  const update = db.prepare("UPDATE agent_skill_packages SET revision=? WHERE id=? AND revision=?");
  const toggle = db.prepare("UPDATE agent_skill_packages SET enabled=? WHERE id=? AND revision=?");
  const remove = db.prepare("DELETE FROM agent_skill_packages WHERE id=? AND revision=?");

  function version(row, rev = row.revision) {
    const result = readVersion.get(row.id, rev);
    return result && { ...JSON.parse(result.data), source: row.kind };
  }
  function view(row) {
    const { slug, name, version: declared, description } = version(row);
    return { id: row.id, slug, name, version: declared, description, source: row.kind,
      revision: row.revision, enabled: Boolean(row.enabled) };
  }
  function manage(user, kind, roomId) {
    if (kind === "personal" && !roomId) return user.id;
    if (kind === "approved" && !roomId && user.is_admin) return "";
    if (kind === "room" && roomId) {
      const room = rooms.requireMember(roomId, user.id);
      if (!room.private_chat && room.role === "owner") return roomId;
    }
    fail("forbidden");
  }
  function exact(kind, scopeId, id, expected) {
    const row = findPackage.get(kind, scopeId, id);
    if (!row) fail("not_found");
    if (row.revision !== expected) fail("conflict", "技能版本已更新，请刷新后重试");
    return row;
  }
  return {
    catalog(scope, pins) {
      const catalog = new Map(builtin);
      const groups = [["approved", ""]];
      if (scope.roomId) {
        rooms.requireMember(scope.roomId, scope.actorId);
        groups.push(["room", scope.roomId]);
      }
      if (scope.visibility === "private") groups.push(["personal", scope.actorId]);
      for (const [kind, id] of groups) {
        for (const row of readPackages.all(kind, id)) {
          if (!row.enabled || catalog.has(row.slug) || (pins && !Object.hasOwn(pins, row.slug))) continue;
          const skill = version(row, pins?.[row.slug] ?? row.revision);
          if (skill) catalog.set(row.slug, skill);
        }
      }
      if (!pins) return catalog;
      return new Map(Object.entries(pins).map(([slug, expected]) => {
        const skill = catalog.get(slug);
        if (skill?.revision !== expected) throw new HarnessError("resume_not_ready");
        return [slug, skill];
      }));
    },
    list(user, kind, roomId) {
      return readPackages.all(kind, manage(user, kind, roomId)).map(view);
    },
    save(user, kind, roomId, id, input) {
      const scopeId = manage(user, kind, roomId);
      const skill = parsePackage(input);
      if (builtin.has(skill.slug)) fail("conflict", "该名称由内置技能使用");
      return transaction(db, () => {
        if (id) {
          const row = exact(kind, scopeId, id, input.expectedRevision);
          if (row.slug !== skill.slug) fail("invalid_input", "更新时请保留技能名称");
          if (!readVersion.get(id, skill.revision) && db.prepare("SELECT count(*) AS n FROM agent_skill_versions WHERE package_id=?").get(id).n >= 24) {
            fail("conflict", "技能已达到版本保留上限");
          }
          update.run(skill.revision, id, row.revision);
        } else {
          const rows = readPackages.all(kind, scopeId);
          if (input.expectedRevision !== null || rows.length >= 24 || rows.some(row => row.slug === skill.slug)) {
            fail("conflict", "技能已安装，或当前范围已达到安装上限");
          }
          id = randomUUID();
          add.run(id, kind, scopeId, skill.slug, skill.revision);
        }
        putVersion.run(id, skill.revision, JSON.stringify(skill));
        return view(findPackage.get(kind, scopeId, id));
      });
    },
    setEnabled(user, kind, roomId, id, input) {
      const scopeId = manage(user, kind, roomId);
      return transaction(db, () => {
        exact(kind, scopeId, id, input.expectedRevision);
        toggle.run(Number(input.enabled), id, input.expectedRevision);
        return view(findPackage.get(kind, scopeId, id));
      });
    },
    uninstall(user, kind, roomId, id, expected) {
      const scopeId = manage(user, kind, roomId);
      return transaction(db, () => {
        exact(kind, scopeId, id, expected);
        remove.run(id, expected);
      });
    },
  };
}
