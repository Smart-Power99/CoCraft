import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, open, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

// Agent Skills SKILL.md format. Only display metadata enters the catalog;
// the chosen skill body is loaded into that single generation.
const metadata = z.object({
  name: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
  metadata: z.record(z.string(), z.string()).optional(),
});

const referencePath = /\]\(<?(references\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}\.(?:md|txt|json|csv))>?(?:\s+"[^"\n]*")?\)/g;
export const referenceBytes = 16_384;

export function skillReferencePaths(body) {
  const paths = [...new Set(Array.from(body.matchAll(referencePath), match => match[1]))];
  if (paths.length > 8) throw Error("技能引用最多 8 个");
  return paths;
}

export function parseSkill(text, directory) {
  if (Buffer.byteLength(text) > 256 * 1024) throw Error("技能说明过长");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match || !match[2].trim()) throw Error("技能缺少元信息或正文");
  const info = metadata.parse(parse(match[1], { maxAliasCount: 20 }));
  if (directory && directory !== info.name) throw Error("技能目录名不匹配");
  return { slug: info.name, name: info.metadata?.["display-name"] ?? info.name,
    description: info.description, body: match[2].trim(), directory: info.name, version: info.metadata?.version?.trim() || null };
}

export function pinSkill(skill, references) {
  const entries = Object.entries(references).sort(([a], [b]) => a.localeCompare(b));
  const revision = createHash("sha256").update(JSON.stringify([skill, entries])).digest("hex");
  return { ...skill, revision, ...(entries.length && { references: Object.fromEntries(entries) }) };
}

async function skillReferences(directory, body) {
  const paths = skillReferencePaths(body);
  if (!paths.length) return {};
  if (!(await lstat(join(directory, "references"))).isDirectory()) throw Error("技能引用目录无效");
  const references = {};
  for (const path of paths) {
    const file = await open(join(directory, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > referenceBytes) throw Error("技能引用必须是大小合规的常规文本文件");
      const buffer = Buffer.alloc(referenceBytes + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead > referenceBytes) throw Error("技能引用超出大小限制");
      references[path] = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  }
  return references;
}

export async function loadSkills(directory) {
  const skills = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const bytes = await readFile(join(directory, entry.name, "SKILL.md"));
    if (bytes.length > 256 * 1024) throw Error(`技能说明过长：${entry.name}`);
    const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
    const skill = parseSkill(text, entry.name);
    skills.set(skill.slug, pinSkill(skill, await skillReferences(join(directory, entry.name), skill.body)));
  }
  return skills;
}
