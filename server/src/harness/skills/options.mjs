import { isStepCount, tool } from "ai";
import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";

const inlineSkillLimit = 6000;
const loadDescription = "读取本轮技能目录中的一份创作指令";
export const LOAD_SKILL_ID = "cocraft.load_skill";
export const LOAD_SKILL_NAME = "load_skill";
export const LOAD_SKILL_PERMISSION = "skill.read";
export const READ_SKILL_REFERENCE_ID = "cocraft.read_skill_reference";
export const READ_SKILL_REFERENCE_NAME = "read_skill_reference";

/** @typedef {Map<string, {slug: string, name: string, description: string, body: string,
 * version?: string | null, references?: Record<string,string>}>} SkillCatalog */

/** @param {SkillCatalog} skills @param {unknown} slug */
export function readSkill(skills, slug) {
  const skill = typeof slug === "string" && skills.get(slug);
  if (!skill) throw new HarnessError("forbidden");
  return { name: skill.name, instructions: skill.body, ...(skill.references && { references: Object.keys(skill.references) }) };
}

/** @param {SkillCatalog} skills @param {unknown} slug @returns {import('../tools/results.mjs').ToolResultValue} */
export function skillResult(skills, slug) {
  return { status: "completed", modelContent: readSkill(skills, slug),
    displayData: { title: "已读取创作技能" }, artifactRefs: [], usage: null, error: null };
}

/** @param {ReturnType<typeof import('../tools/registry.mjs').createToolRegistry>} registry
 * @param {SkillCatalog} skills */
export function registerSkillTool(registry, skills) {
  return registry.register({ id: LOAD_SKILL_ID, name: LOAD_SKILL_NAME, version: 1, description: loadDescription,
    inputSchema: z.strictObject({ slug: z.enum([...skills.keys()]) }),
    outputSchema: z.strictObject({ name: z.string(), instructions: z.string(), references: z.array(z.string()).optional() }),
    source: { kind: "skill", id: "cocraft.skills" }, risk: "read", permissions: [LOAD_SKILL_PERMISSION],
    timeoutMs: 5000, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: true,
  }, ({ slug }) => skillResult(skills, slug));
}

/** @param {ReturnType<typeof import('../tools/registry.mjs').createToolRegistry>} registry
 * @param {SkillCatalog} skills */
export function registerSkillReferenceTool(registry, skills) {
  const withReferences = [...skills].filter(([, skill]) => Object.keys(skill.references ?? {}).length > 0);
  return registry.register({ id: READ_SKILL_REFERENCE_ID, name: READ_SKILL_REFERENCE_NAME, version: 1,
    description: "按已启用技能正文中列出的路径，读取一份相关的参考资料。",
    inputSchema: z.strictObject({ slug: z.enum(withReferences.map(([slug]) => slug)), path: z.string().min(1).max(128) }),
    outputSchema: z.strictObject({ path: z.string(), text: z.string() }),
    source: { kind: "skill", id: "cocraft.skills" }, risk: "read", permissions: [LOAD_SKILL_PERMISSION],
    timeoutMs: 5000, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: true,
  }, ({ slug, path }) => {
    const reference = skills.get(String(slug))?.references;
    if (typeof path !== "string" || !reference || !Object.hasOwn(reference, path)) throw new HarnessError("forbidden");
    return { status: "completed", modelContent: { path, text: reference[path] },
      displayData: { title: "已读取技能参考资料" }, artifactRefs: [], usage: null, error: null };
  });
}

// 技能正文合计不长时直接放进系统提示，省掉一次 load_skill 往返。
function automaticSkillOptions(skills) {
  if (!skills.size) return {};
  const entries = [...skills.values()];
  const bodyLength = entries.reduce((total, { body }) => total + Array.from(body).length, 0);
  if (bodyLength <= inlineSkillLimit) {
    return {
      additionalSystem: [
        "按需求选用以下最合适的一项，普通讨论直接回答。不要提到「技能」这个说法。",
        ...entries.map(({ name, description, body }) => `## ${name}\n${description}\n\n${body}`),
      ].join("\n\n"),
    };
  }

  const catalog = entries.map(({ slug, description }) => `${slug} — ${description}`);
  return {
    additionalSystem: ["有符合需求的技能时，先用 load_skill 读取对应说明。普通讨论直接回答。", ...catalog].join("\n"),
    tools: {
      load_skill: tool({
        description: loadDescription,
        inputSchema: z.object({ slug: z.enum([...skills.keys()]) }),
        execute: ({ slug }) => readSkill(skills, slug),
      }),
    },
    stopWhen: isStepCount(2),
    prepareStep: ({ stepNumber, messages }) => {
      if (stepNumber === 0) return;
      return {
        activeTools: [],
        messages: messages.map(message => message.role === "assistant" && Array.isArray(message.content)
          ? { ...message, content: message.content.filter(part => part.type !== "reasoning") }
          : message),
      };
    },
  };
}

export function skillInstructions(skills) {
  const automatic = automaticSkillOptions(skills);
  return slug => {
    if (slug === "none") return {};
    if (slug === "auto") return automatic;
    const { name, body } = skills.get(slug);
    return { additionalSystem: `本轮选用技能「${name}」。\n${body}` };
  };
}

/** @param {SkillCatalog} skills @param {string} selection */
export function harnessSkillContext(skills, selection) {
  if (selection === "none" || !skills.size) return { catalog: [], canLoad: false };
  const canLoad = selection === "auto";
  const entries = canLoad ? [...skills.values()] : [skills.get(selection)];
  return { canLoad, catalog: entries.map(({ slug, name, description, body, references }) => ({
    slug, name, description, ...(!canLoad && { body, ...(references && { references: Object.keys(references) }) }),
  })) };
}
