import type { Session } from "@cocraft/protocol";
import { ArrowRight, FileStack, Layers, MessageSquareText, Workflow } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

/* Masking-tape colors borrowed from the collage headline. */
const TAPE = ["#f2c14e", "#e8551c", "#2e6b5e", "#22304a"];
const TILT = [-0.65, 0.45, -0.4, 0.6];

function ago(iso: string): string {
  const diff = Date.now() - Date.parse(iso);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  const date = new Date(iso);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function Note({
  index,
  children,
  onClick,
  label,
}: {
  index: number;
  children: ReactNode;
  onClick?: () => void;
  label?: string;
}) {
  const style = {
    "--tape": TAPE[index % TAPE.length],
    "--tilt": `${TILT[index % TILT.length]}deg`,
    animationDelay: `${120 + index * 70}ms`,
  } as CSSProperties;
  const body = <span className="shelf-note-body">{children}</span>;
  return onClick ? (
    <button type="button" className="shelf-note" style={style} onClick={onClick} aria-label={label}>
      {body}
    </button>
  ) : (
    <div className="shelf-note" style={style}>
      {body}
    </div>
  );
}

const TIPS = [
  {
    icon: FileStack,
    title: "带上文件一起聊",
    text: "PDF、Word、Excel、PPT、网页和图片都能直接提问。",
  },
  {
    icon: Workflow,
    title: "过程随时可见",
    text: "思考、读取文件和调用工具，每一步都写清楚。",
  },
  {
    icon: Layers,
    title: "接入多家模型",
    text: "在设置里按服务商添加对话、视觉、推理和生图模型。",
  },
];

/** The space under the composer: recent conversations, or how to start when there are none. */
export function HomeShelf({
  sessions,
  onOpen,
  onAll,
}: {
  sessions: Session[] | null;
  onOpen: (id: string) => void;
  onAll: () => void;
}) {
  if (sessions === null) return null;
  const recent = sessions.slice(0, 3);
  return (
    <section
      aria-labelledby="shelf-title"
      className="mt-7 border-t border-line pt-5 sm:mt-9 sm:pt-6"
    >
      <div className="mb-5 flex items-center justify-between gap-3 px-1">
        <h2 id="shelf-title" className="text-[15px] font-semibold text-fg">
          {recent.length ? "接着上次的对话" : "可以这样开始"}
        </h2>
        {sessions.length > recent.length && (
          <button
            type="button"
            onClick={onAll}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2.5 text-[13px] text-muted transition-colors hover:bg-hover hover:text-fg"
          >
            全部 {sessions.length} 条
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
      <ul className="grid gap-5 sm:grid-cols-3">
        {recent.length
          ? recent.map((session, index) => (
              <li key={session.id}>
                <Note
                  index={index}
                  label={`继续「${session.title ?? "新对话"}」`}
                  onClick={() => onOpen(session.id)}
                >
                  <MessageSquareText className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="line-clamp-2 text-[15px] leading-6 font-medium wrap-anywhere text-fg">
                    {session.title ?? "新对话"}
                  </span>
                  <span className="mt-auto shrink-0 text-xs text-muted">
                    {ago(session.updatedAt)}
                  </span>
                </Note>
              </li>
            ))
          : TIPS.map(({ icon: Icon, title, text }, index) => (
              <li key={title}>
                <Note index={index}>
                  <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
                  <span className="text-[14px] leading-5 font-medium text-fg">{title}</span>
                  <span className="text-xs leading-5 text-muted">{text}</span>
                </Note>
              </li>
            ))}
      </ul>
    </section>
  );
}
