import { createHash } from "node:crypto";
import { directory, packageReader, type Resources } from "./skill-files.ts";
import { parseManifest } from "@cocraft/harness";
import { and, eq } from "drizzle-orm";
import type { Skill } from "@cocraft/harness";
import type { Database } from "./db/store.ts";
import { installedSkills } from "./db/schema.ts";
import { invalid, boundedDownload } from "./external.ts";

export async function githubSkill(link: string) {
  const url = URL.parse(link.trim());
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    throw invalid("请填写公开 GitHub 技能目录或 SKILL.md 地址。");
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.hostname === "github.com" && ["blob", "tree"].includes(parts[2] ?? ""))
    parts.splice(2, 1);
  else if (url.hostname !== "raw.githubusercontent.com")
    throw invalid("支持 GitHub 目录、文件或 Raw 地址。");
  if (parts.length < 3 || parts.some((p) => !/^[-\w.]+$/.test(p)))
    throw invalid("请检查仓库、分支与技能路径。");
  if (url.hostname === "github.com" && url.pathname.split("/")[3] === "tree") {
    try {
      return await directory(parts[0]!, parts[1]!, parts[2]!, parts.slice(3).join("/"));
    } catch (e) {
      throw invalid(
        "无法读取完整技能目录。" + (e instanceof Error ? e.message : "请使用本地目录。"),
      );
    }
  }
  if (parts.at(-1) !== "SKILL.md") parts.push("SKILL.md");
  const [owner, repo, ref, ...path] = parts;
  const api =
    "https://api.github.com/repos/" +
    owner +
    "/" +
    repo +
    "/contents/" +
    path.join("/") +
    "?ref=" +
    ref;
  try {
    const result = await boundedDownload(api, 65536, AbortSignal.timeout(9000), {
      Accept: "application/vnd.github.raw+json",
    });
    return { source: result.toString("utf8"), via: "GitHub API" };
  } catch {
    try {
      const raw = await boundedDownload(
        "https://raw.githubusercontent.com/" + parts.join("/"),
        65536,
        AbortSignal.timeout(12000),
      );
      return { source: raw.toString("utf8"), via: "GitHub Raw" };
    } catch {
      throw invalid("GitHub API 和 Raw 均无法读取 SKILL.md，请检查地址或直接粘贴文件内容。");
    }
  }
}

export function parseSkill(source: string, files: Resources = []): Skill {
  const { name, description, instructions, requested } = parseManifest(source);
  const defaults = [
    "list_attachments",
    "read_attachment",
    "view_attachment",
    "word_read",
    "excel_read",
    "text_create",
    "text_replace",
    "word_create",
    "word_replace_text",
    "excel_create",
    "excel_update_cells",
    "pdf_write",
  ];
  const supported = new Set([...defaults, "ls", "read", "edit", "write", "find", "grep", "bash"]);
  if (requested?.some((name) => !supported.has(name))) throw invalid("技能声明了未开放的工具。");
  // Include resource contents, even when the manifest itself was not edited.
  const digest = createHash("sha256").update(source);
  for (const file of files) digest.update("\0").update(file.path).update("\0").update(file.content);
  return {
    fingerprint: digest.digest("hex"),
    id: "user-" + name,
    name,
    description,
    installed: true,
    instructions:
      instructions +
      (files.length
        ? "\n技能资源 " +
          (files.length <= 64
            ? JSON.stringify(files.map((f) => f.path))
            : files.length +
              " 份，目录 " +
              [...new Set(files.map((f) => f.path.split("/")[0] + "/"))].join("、") +
              "。用目录名含末尾 / 查看其文件列表，传 . 查看全部，offset 续读") +
          "，需要时用 skill_resource 读取，skillId 为 user-" +
          name +
          "。"
        : ""),
    resource: files.length ? packageReader(files, requested?.includes("bash") ?? false) : undefined,
    tools: requested ?? defaults,
  };
}

export class SkillLibrary {
  private items = new Map<string, Skill>();
  private db: Database;
  constructor(db: Database) {
    this.db = db;
  }
  async load() {
    for (const row of await this.db.select().from(installedSkills))
      this.items.set(row.id, parseSkill(row.source, row.files));
  }
  get(id: string) {
    return this.items.get(id);
  }
  list() {
    return [...this.items.values()].map(({ id, name, description, installed }) => ({
      id,
      name,
      description,
      installed,
    }));
  }
  async install(source: string, files: Resources = [], origin?: string) {
    const skill = parseSkill(source, files);
    const added = await this.db
      .insert(installedSkills)
      .values({ id: skill.id, source, files, origin })
      .onConflictDoNothing()
      .returning({ id: installedSkills.id });
    if (!added.length) throw invalid("同名技能已安装。");
    this.items.set(skill.id, skill);
    return { id: skill.id };
  }
  async origins() {
    const t = installedSkills;
    return Object.fromEntries(
      (await this.db.select({ id: t.id, origin: t.origin, revision: t.revision }).from(t)).map(
        ({ id, ...info }) => [id, info],
      ),
    );
  }
  async revision(id: string) {
    const [row] = await this.db
      .select({ revision: installedSkills.revision })
      .from(installedSkills)
      .where(eq(installedSkills.id, id));
    return row?.revision;
  }
  async version(id: string) {
    const [row] = await this.db.select().from(installedSkills).where(eq(installedSkills.id, id));
    if (!row) throw invalid("找不到已安装的技能。");
    return {
      origin: row.origin,
      files: row.files,
      source: row.source,
      revision: row.revision,
      canRollback: row.previousSource !== null,
    };
  }
  async update(id: string, revision: number, source?: string, resources?: Resources) {
    const t = installedSkills;
    const [row] = await this.db.select().from(t).where(eq(t.id, id));
    if (!row || row.revision !== revision) throw invalid("技能版本已改变，请重新加载。");
    const next = source ?? row.previousSource;
    const files = source === undefined ? (row.previousFiles ?? []) : (resources ?? row.files);
    if (
      !next ||
      (next === row.source &&
        files.length === row.files.length &&
        files.every((f, i) => f.path === row.files[i]?.path && f.content === row.files[i]?.content))
    )
      throw invalid("没有可应用的版本。");
    const skill = parseSkill(next, files);
    if (skill.id !== id) throw invalid("更新不能改变技能标识。");
    const [saved] = await this.db
      .update(t)
      .set({
        source: next,
        previousSource: row.source,
        files,
        previousFiles: row.files,
        revision: revision + 1,
      })
      .where(and(eq(t.id, id), eq(t.revision, revision), eq(t.source, row.source)))
      .returning({ id: t.id });
    if (!saved) throw invalid("技能已被其他人更新。");
    this.items.set(id, skill);
    return { revision: revision + 1, canRollback: true, source: next, files };
  }
  async remove(id: string) {
    await this.db.delete(installedSkills).where(eq(installedSkills.id, id));
    this.items.delete(id);
  }
}
