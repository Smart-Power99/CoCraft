import { Inspiration } from "./HomeShelf.tsx";
import type { ReactNode } from "react";
import type { SkillId, SkillSummary } from "@cocraft/protocol";
import { Code2, FileText, Sheet, ImagePlus } from "lucide-react";
import { CopilotChatSuggestionPill } from "./garden/Suggestion.tsx";

export function HomeIntro() {
  return (
    <section className="garden-intro">
      <h1>
        一起，把
        <span className="idea-selection">
          想法
          <i aria-hidden="true" />
          <svg aria-hidden="true" viewBox="0 0 26 30">
            <path
              d="M2 2 24 18 14 19 8 28Z"
              fill="currentColor"
              stroke="currentColor"
              strokeLinejoin="round"
              strokeWidth="2"
            />
          </svg>
        </span>
        做出来
      </h1>
    </section>
  );
}
/* ---------- Quick starts ---------- */

export const STARTERS: {
  skillId: SkillId;
  icon: ReactNode;
  title: string;
  hint: string;
  prompt: string;
}[] = [
  {
    skillId: "html",
    icon: <Code2 className="size-5" aria-hidden="true" />,
    title: "制作网页",
    hint: "导出 HTML",
    prompt: "请制作可下载的独立 HTML 网页，要求是：",
  },
  {
    skillId: "word",
    icon: <FileText className="size-5" aria-hidden="true" />,
    title: "Word 文档",
    hint: "新建或修订",
    prompt: "请帮我制作 Word 文档：",
  },
  {
    skillId: "imagegen",
    icon: <ImagePlus className="size-5" aria-hidden="true" />,
    title: "生成图片",
    hint: "文生图与图片编辑",
    prompt: "请帮我生成或编辑图片：",
  },
  {
    skillId: "excel",
    icon: <Sheet className="size-5" aria-hidden="true" />,
    title: "Excel 表格",
    hint: "整理与更新",
    prompt: "请帮我处理 Excel 表格：\n",
  },
];

export function appendPrompt(draft: string, prompt: string) {
  if (!draft.trim()) return prompt;
  return draft.includes(prompt) ? draft : draft.trimEnd() + "\n" + prompt;
}

export function Starters({
  skills,
  edit,
  imageName,
}: {
  skills?: SkillSummary[];
  edit: (value: string, id: SkillId) => void;
  imageName?: string | undefined;
}) {
  return (
    <ul className="garden-starts">
      <li>
        <Inspiration skills={skills ?? []} start={edit} />
      </li>
      {STARTERS.filter((s) => !skills || skills.some((item) => item.id === s.skillId)).map((s) => (
        <li key={s.skillId}>
          <CopilotChatSuggestionPill
            icon={s.icon}
            title={s.skillId === "imagegen" && imageName ? imageName : s.hint}
            onClick={() => edit(s.prompt, s.skillId)}
          >
            {s.title}
          </CopilotChatSuggestionPill>
        </li>
      ))}
    </ul>
  );
}
