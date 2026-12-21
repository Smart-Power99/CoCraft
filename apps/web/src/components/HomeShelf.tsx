import { useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowUpRight, Dices, X, History, MessageSquareText } from "lucide-react";
import type { Session, SkillSummary, SkillId } from "@cocraft/protocol";
import { PluginIcon } from "./PluginPicker.tsx";

const examples = [
  [
    "html",
    "山野旅行志",
    "制作一个可下载的单页 HTML 旅行杂志。主题是多洛米蒂的夏季徒步，首屏用沉浸式山景和衬线标题，下方安排三日路线、海拔变化图和行李清单。",
  ],
  [
    "imagegen",
    "高山花季海报",
    "生成一张 3:4 竖版旅行海报，远处是阳光照亮的白云岩山峰，近处是逆光的橙红色虞美人。保留胶片颗粒和深蓝绿色阴影，左上方留白。",
  ],
  [
    "word",
    "三天两夜行程",
    "制作一份多洛米蒂三日徒步行程 Word 文档，按天列出路线、预计时长和备选活动，附一页出发前核对表。需要确认的信息请先问我。",
  ],
  [
    "excel",
    "旅行预算表",
    "生成三天两夜的旅行预算 Excel 表格，按交通、住宿、餐饮和活动分组，包含预算、实际、差额与人均费用公式。用示例金额演示并标注。",
  ],
  [
    "pdf",
    "徒步装备清单",
    "制作一份可打印的 A4 徒步装备清单 PDF。按穿着、补给、导航和应急分组，每项留出勾选框与重量栏。",
  ],
  [
    "text",
    "自然观察笔记",
    "写一份可重复使用的 Markdown 自然观察日志模板，包含日期、海拔、天气、物种速写和照片索引。",
  ],
  [
    "extract",
    "整理旅行素材",
    "请从我上传的旅行资料中整理时间线、地点和待办事项，给出对应来源。若没有附件，请先提醒我上传。",
  ],
] as const;
export function Inspiration({
  skills,
  start,
}: {
  skills: SkillSummary[];
  start: (text: string, id: SkillId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string>();
  const available = examples.filter((e) => skills.some((s) => s.id === e[0]));
  const current = available.find((e) => e[0] === pick) ?? available[0];
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="garden-suggestion inspire-open" aria-label="创意灵感">
        <Dices size={17} />
        <span>创意灵感</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Popup className="ideas-dialog" finalFocus={false}>
          <div
            className="idea-picture"
            style={{
              backgroundImage: `linear-gradient(90deg,#081b31aa,transparent),url(${import.meta.env.BASE_URL}alpine.webp)`,
            }}
          >
            <Dialog.Title>山野旅行志</Dialog.Title>
            <Dialog.Description>选一个方向，把示例带入输入框。</Dialog.Description>
            <Dialog.Close aria-label="关闭灵感" className="idea-close">
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="idea-body">
            {current ? (
              <>
                <div className="idea-list">
                  {available.map(([id, title]) => (
                    <button
                      type="button"
                      aria-pressed={current[0] === id}
                      key={id}
                      onClick={() => setPick(id)}
                    >
                      <PluginIcon id={id} />
                      {title}
                    </button>
                  ))}
                </div>
                <p aria-live="polite">{current[2]}</p>
                <div className="flex items-center gap-2">
                  {available.length > 1 && (
                    <button
                      type="button"
                      className="inspire-open flex cursor-pointer items-center gap-2 rounded-full p-2 text-sm hover:bg-chip"
                      onClick={() => {
                        const rest = available.filter((e) => e !== current);
                        setPick(rest[Math.floor(Math.random() * rest.length)]![0]);
                      }}
                    >
                      <Dices size={17} />
                      换个灵感
                    </button>
                  )}
                  <button
                    className="primary-action"
                    onClick={() => {
                      setOpen(false);
                      start(current[2], current[0]);
                    }}
                  >
                    使用这个示例
                    <ArrowUpRight size={16} />
                  </button>
                </div>
              </>
            ) : (
              <p>暂无可用技能，请稍后再试。</p>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function HomeShelf({
  sessions,
  onOpen,
  onAll,
}: {
  sessions: Session[] | null;
  onOpen: (id: string) => void;
  onAll: () => void;
}) {
  if (!sessions?.length) return null;
  return (
    <section className="recent-work" aria-label="接着上次的对话">
      <button type="button" onClick={onAll}>
        <History size={15} />
        最近对话
      </button>
      {sessions.slice(0, 3).map((s) => (
        <button type="button" key={s.id} title={s.title ?? "新对话"} onClick={() => onOpen(s.id)}>
          <MessageSquareText size={14} />
          <span>{s.title || "新对话"}</span>
        </button>
      ))}
    </section>
  );
}
