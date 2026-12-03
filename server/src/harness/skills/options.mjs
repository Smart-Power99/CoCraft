import { isStepCount, tool } from "ai";
import { z } from "zod";

const inlineSkillLimit = 6000;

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
        description: "读取本轮技能目录中的一份创作指令",
        inputSchema: z.object({ slug: z.enum([...skills.keys()]) }),
        execute: ({ slug }) => {
          const { name, body } = skills.get(slug);
          return { name, instructions: body };
        },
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
