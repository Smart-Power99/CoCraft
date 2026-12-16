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

export function parseSkill(source: string): Skill {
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
  return {
    id: "user-" + name,
    name,
    description,
    installed: true,
    instructions,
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
      this.items.set(row.id, parseSkill(row.source));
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
  async install(source: string) {
    const skill = parseSkill(source);
    const added = await this.db
      .insert(installedSkills)
      .values({ id: skill.id, source })
      .onConflictDoNothing()
      .returning({ id: installedSkills.id });
    if (!added.length) throw invalid("同名技能已安装。");
    this.items.set(skill.id, skill);
    return { id: skill.id };
  }
  async version(id: string) {
    const [row] = await this.db.select().from(installedSkills).where(eq(installedSkills.id, id));
    if (!row) throw invalid("找不到已安装的技能。");
    return { source: row.source, revision: row.revision, canRollback: row.previousSource !== null };
  }
  async update(id: string, revision: number, source?: string) {
    const t = installedSkills;
    const [row] = await this.db.select().from(t).where(eq(t.id, id));
    if (!row || row.revision !== revision) throw invalid("技能版本已改变，请重新加载。");
    const next = source ?? row.previousSource;
    if (!next || next === row.source) throw invalid("没有可应用的版本。");
    const skill = parseSkill(next);
    if (skill.id !== id) throw invalid("更新不能改变技能标识。");
    const [saved] = await this.db
      .update(t)
      .set({ source: next, previousSource: row.source, revision: revision + 1 })
      .where(and(eq(t.id, id), eq(t.revision, revision), eq(t.source, row.source)))
      .returning({ id: t.id });
    if (!saved) throw invalid("技能已被其他人更新。");
    this.items.set(id, skill);
    return { revision: revision + 1, canRollback: true, source: next };
  }
  async remove(id: string) {
    await this.db.delete(installedSkills).where(eq(installedSkills.id, id));
    this.items.delete(id);
  }
}
