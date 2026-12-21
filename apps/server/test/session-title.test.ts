import { expect, it } from "vitest";
import { sessionTitle } from "../src/session-title.ts";

it.each([
  ["@【✦ 研究决策】 请帮我规划一下南京三日游，要求轻松", "", "南京三日游"],
  [
    "帮我策划一场春日亲子市集，完成活动方案和文案",
    "## 春日亲子市集活动方案\n正文",
    "春日亲子市集活动方案",
  ],
  ["帮我写一首\n关于秋天的诗", "第一句", "秋天的诗"],
  ["怎么更换头像？", "", "怎么更换头像"],
  ["你好", "", "你好"],
  ["请假申请怎么写？", "", "请假申请怎么写"],
  ["设计系统如何落地？", "", "设计系统如何落地"],
  ['<attachment name="清单.txt">\n附件正文\n</attachment>', "", "清单.txt"],
  [
    '<session-file id="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">A&amp;B.docx</session-file>',
    "",
    "A&B.docx",
  ],
  ["帮我规划南京三日游", "# 第一天：中山陵", "南京三日游"],
  ["请帮我检查登录流程", "**检查结果**", "检查登录流程"],
])("summarizes %s", (input, answer, expected) =>
  expect(sessionTitle(input, answer)).toBe(expected),
);
