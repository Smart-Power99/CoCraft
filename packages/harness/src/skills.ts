import type { SkillId, SkillSummary } from "@cocraft/protocol";

const builtInSkills: Record<SkillId, Omit<SkillSummary, "id"> & { instructions: string }> = {
  "write-code": {
    name: "写代码",
    description: "把需求变成可运行的代码，给出运行和验证方法。",
    instructions:
      "先确认影响实现的输入、输出和运行环境。基于已有代码给出最小可运行实现，并说明如何验证典型情况和边界。区分已执行的检查与建议执行的检查。",
  },
  "summarize-document": {
    name: "总结文档",
    description: "从提供的材料中提炼要点、决定和待办。",
    instructions:
      "基于用户提供的材料，先给出简短总结，再列出关键决定、待办和未解决问题。只在材料明确给出时标注责任人和截止日期。缺少文档时请用户提供原文，不编造内容。",
  },
  brainstorm: {
    name: "头脑风暴",
    description: "围绕一个主题发散思路，挑出可以验证的下一步。",
    instructions:
      "梳理用户目标和明确约束，从不同角度提出有实质区别的思路。简要说明各思路的取舍，给出一个低成本、可逆的验证步骤。",
  },
  "translate-polish": {
    name: "翻译润色",
    description: "保留原意、术语和语气，翻译或润色现有文本。",
    instructions:
      "按用户指定的目标语言和语气处理文本，保留原意、专有名词、数字及重要格式。没有指定时根据上下文选择，只有会实质影响交付的歧义才提问。",
  },
};

export const skillCatalog: SkillSummary[] = Object.entries(builtInSkills).map(
  ([id, { name, description }]) => ({ id: id as SkillId, name, description }),
);

export function configuredSkillPrompt(base: string, skillId: SkillId | undefined): string {
  if (!skillId) return base;
  const skill = builtInSkills[skillId];
  return [base, "本轮已选择的技能：" + skill.name, skill.instructions].join("\n\n");
}
