import type { ReactNode } from "react";
import type { SkillId, SkillSummary } from "@cocraft/protocol";
import { Code2, FileText, Sheet, ImagePlus } from "lucide-react";
import { Collage } from "./Collage.tsx";

export function HomeIntro() {
  return (
    <section className="mt-auto shrink-0 px-4 pt-10 pb-6 text-center sm:pt-12 sm:pb-9">
      <Collage words={["BUILD", "IT", "TOGETHER"]} />
      <p className="mt-5 text-[15px] leading-6 tracking-[0.06em] text-muted sm:mt-7 sm:text-base">
        让创造始于对话，让想法成为现实。
      </p>
    </section>
  );
}
/* ---------- Quick starts ---------- */

const STARTERS: {
  skillId: SkillId;
  paper: string;
  ink: string;
  icon: ReactNode;
  title: string;
  hint: string;
  prompt: string;
}[] = [
  {
    skillId: "html",
    paper: "#22304a",
    ink: "#f6f5f1",
    icon: <Code2 className="size-5" aria-hidden="true" />,
    title: "制作网页",
    hint: "导出 HTML",
    prompt: "请制作可下载的独立 HTML 网页，要求是：",
  },
  {
    skillId: "word",
    paper: "#e8551c",
    ink: "#fffaf3",
    icon: <FileText className="size-5" aria-hidden="true" />,
    title: "Word 文档",
    hint: "新建或修订",
    prompt: "请帮我制作 Word 文档：",
  },
  {
    skillId: "imagegen",
    paper: "#f2c14e",
    ink: "#1c1b19",
    icon: <ImagePlus className="size-5" aria-hidden="true" />,
    title: "生成图片",
    hint: "保存到对话",
    prompt: "请生成一张图片，主题是：",
  },
  {
    skillId: "excel",
    paper: "#2e6b5e",
    ink: "#f4f1e8",
    icon: <Sheet className="size-5" aria-hidden="true" />,
    title: "Excel 表格",
    hint: "整理与更新",
    prompt: "请帮我处理 Excel 表格：\n",
  },
];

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
    <ul className="mt-4 grid w-full grid-cols-2 gap-1 sm:mt-5 md:grid-cols-4">
      {STARTERS.filter(
        (starter) => !skills || skills.some((item) => item.id === starter.skillId),
      ).map((starter) => (
        <li key={starter.title}>
          <button
            type="button"
            onClick={() => edit(starter.prompt, starter.skillId)}
            className="starter flex h-full w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-3 text-left transition-colors hover:bg-hover focus-visible:bg-hover lg:px-4"
          >
            <span
              className="starter-tile flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-9"
              style={{ background: starter.paper, color: starter.ink }}
            >
              {starter.icon}
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{starter.title}</span>
              <span
                className={
                  imageName
                    ? "mt-0.5 block truncate text-xs leading-5 text-muted"
                    : "mt-0.5 hidden truncate text-xs leading-5 text-muted sm:block"
                }
              >
                {starter.skillId === "imagegen" && imageName ? imageName : starter.hint}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
