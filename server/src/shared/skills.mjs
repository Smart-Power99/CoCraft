import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

// up-time's SKILL.md contract. Only display metadata enters the catalog;
// the chosen skill body is loaded into that single generation.
const metadata = z.object({
  name: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: z.string().trim().min(1).max(1024),
  metadata: z.record(z.string(), z.string()).optional(),
});

export async function loadSkills(directory) {
  const skills = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const bytes = await readFile(join(directory, entry.name, "SKILL.md"));
    if (bytes.length > 256 * 1024) throw Error(`技能说明过长：${entry.name}`);
    const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
    if (!match || !match[2].trim()) throw Error(`技能缺少元信息或正文：${entry.name}`);
    const info = metadata.parse(parse(match[1], {maxAliasCount:20}));
    if (entry.name !== info.name) throw Error(`技能目录名不匹配：${entry.name}`);
    skills.set(info.name, {
      slug: info.name, name: info.metadata?.["display-name"] ?? info.name,
      description: info.description, body: match[2].trim(),
    });
  }
  return skills;
}
