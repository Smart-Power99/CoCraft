import {
  BookOpen,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Image,
  LoaderCircle,
  type LucideIcon,
  Pencil,
  RotateCcw,
  Search,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Wrench,
  X,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import {
  isLive,
  replyStatus,
  replyText,
  splitInput,
  type AgentStep,
  type AssistantTurn,
  type ToolStep,
  type UserTurn,
} from "../conversation.ts";
import { copyText, cx, downloadText, IconButton, toast } from "../ui.tsx";
import { Markdown } from "./Markdown.tsx";
import { ThinkingParticle } from "./leibox/thinking-particles/ThinkingParticle.tsx";

/* ---------- User bubble ---------- */

export function UserBubble({
  turn,
  skillName,
  onEdit,
}: {
  turn: UserTurn;
  skillName?: string;
  onEdit: (text: string) => void;
}) {
  const { text, files } = splitInput(turn.text);
  return (
    <div className="group flex justify-end gap-1.5">
      <div className="flex shrink-0 items-start gap-0.5 pt-1.5 opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <IconButton
          label="复制"
          size="sm"
          onClick={() => void copyText(turn.text).then((ok) => ok && toast("success", "已复制"))}
        >
          <Copy className="size-4" aria-hidden="true" />
        </IconButton>
        <IconButton label="编辑后重新发送" size="sm" onClick={() => onEdit(text)}>
          <Pencil className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      <div className="flex max-w-[75%] min-w-0 flex-col items-end gap-2">
        {files.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {files.map((file, index) => (
              <span
                key={`${file.name}-${index}`}
                className="inline-flex max-w-full items-center gap-2 rounded-xl bg-chip px-3 py-2 text-sm text-muted"
              >
                <FileText className="size-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">{file.name}</span>
              </span>
            ))}
          </div>
        )}
        {(text || skillName) && (
          <div className="rounded-2xl rounded-tr-sm bg-bubble px-4 py-2.5">
            {skillName && (
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
                <BookOpen className="size-3.5" aria-hidden="true" />
                {skillName}
              </div>
            )}
            {text && (
              <div className="text-[15px] leading-6 break-words whitespace-pre-wrap">{text}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Conversation activity ---------- */

const activityRow =
  "group inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md text-left text-sm leading-5 text-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-4";

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function ThinkingAccordion({
  step,
  index,
  active,
}: {
  step: AgentStep;
  index: number;
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  const thinkingNow = active && step.thinkingMs === undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!thinkingNow) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [thinkingNow]);
  const elapsed =
    step.thinkingMs ??
    (step.thinkingStartedAt !== undefined ? Math.max(0, now - step.thinkingStartedAt) : undefined);
  const label = thinkingNow ? "思考中" : "已思考";
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={activityRow}
      >
        <ThinkingParticle step={index} active={thinkingNow} />
        <span>{label}</span>
        {elapsed !== undefined && (
          <span className="tabular-nums">
            <span aria-hidden="true">· </span>
            {seconds(elapsed)}
          </span>
        )}
        <ChevronRight
          className={cx("size-3.5 shrink-0 text-muted transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      <div
        className={cx(
          "grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden" inert={!open}>
          <div className="mt-1 mb-2 border-l border-line pl-3 text-[13px] leading-5 whitespace-pre-wrap text-muted">
            {step.thinking}
          </div>
        </div>
      </div>
    </div>
  );
}

const toolActions = new Map<string, readonly [LucideIcon, string, string]>([
  ["read", [BookOpen, "正在读取文件", "已读取文件"]],
  ["read_file", [BookOpen, "正在读取文件", "已读取文件"]],
  ["write", [FileText, "正在写入文件", "已写入文件"]],
  ["write_file", [FileText, "正在写入文件", "已写入文件"]],
  ["edit", [Pencil, "正在编辑文件", "已编辑文件"]],
  ["edit_file", [Pencil, "正在编辑文件", "已编辑文件"]],
  ["bash", [Terminal, "正在运行命令", "已运行命令"]],
  ["exec_command", [Terminal, "正在运行命令", "已运行命令"]],
  ["ls", [FolderOpen, "正在查看目录", "已查看目录"]],
  ["list_files", [FolderOpen, "正在查看目录", "已查看目录"]],
  ["find", [Search, "正在查找文件", "已查找文件"]],
  ["grep", [Search, "正在搜索文件", "已搜索文件"]],
  ["search_query", [Search, "正在搜索网页", "已搜索网页"]],
  ["web_search", [Search, "正在搜索网页", "已搜索网页"]],
  ["view_image", [Image, "正在查看图像", "已查看图像"]],
  ["generate_image", [Image, "正在生成图像", "已生成图像"]],
]);

function ToolActivity({ tool, live }: { tool: ToolStep; live: boolean }) {
  const [open, setOpen] = useState(false);
  const name = tool.name.replace(/^mcp__[^_]+__/, "");
  const [Icon, progress, completed] = toolActions.get(name.toLowerCase()) ?? [
    Wrench,
    `正在调用 ${name}`,
    `已调用 ${name}`,
  ];
  const running = live && !tool.done;
  const failed = tool.isError || (!live && !tool.done);
  const label = running
    ? progress
    : tool.done
      ? failed
        ? `${name} 调用失败`
        : completed
      : `${name} 已中断`;
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={activityRow}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          {running ? (
            <LoaderCircle className="size-4 motion-safe:animate-spin" />
          ) : failed ? (
            <X className="size-4 text-danger" />
          ) : (
            <Icon className="size-4" />
          )}
        </span>
        <span className="min-w-0 break-words">{label}</span>
        <ChevronRight
          className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="rise-in mt-1 ml-[9px] space-y-2 border-l border-line pb-1 pl-4 text-[13px] leading-5 text-muted">
          <div className="flex flex-wrap gap-x-2 text-xs">
            <span className="break-all">{tool.name}</span>
            {tool.durationMs !== undefined && (
              <span className="tabular-nums">{seconds(tool.durationMs)}</span>
            )}
          </div>
          <pre className="overflow-x-auto font-mono whitespace-pre-wrap">
            {JSON.stringify(tool.args, null, 2)}
          </pre>
          {tool.result !== undefined && (
            <pre className="max-h-60 overflow-auto font-mono whitespace-pre-wrap">
              {tool.result}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- Action toolbar ---------- */

function ActionToolbar({ turn, onRegenerate }: { turn: AssistantTurn; onRegenerate?: () => void }) {
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const text = replyText(turn);
  const rate = (value: "up" | "down") => setRating((current) => (current === value ? null : value));
  return (
    <div className="rise-in mt-2 -ml-2 flex items-center gap-0.5">
      <IconButton
        label="有帮助"
        size="sm"
        aria-pressed={rating === "up"}
        className={cx(rating === "up" && "text-accent")}
        onClick={() => rate("up")}
      >
        <ThumbsUp
          className="size-4"
          aria-hidden="true"
          fill={rating === "up" ? "currentColor" : "none"}
        />
      </IconButton>
      <IconButton
        label="没帮助"
        size="sm"
        aria-pressed={rating === "down"}
        className={cx(rating === "down" && "text-accent")}
        onClick={() => rate("down")}
      >
        <ThumbsDown
          className="size-4"
          aria-hidden="true"
          fill={rating === "down" ? "currentColor" : "none"}
        />
      </IconButton>
      <IconButton
        label="复制全文"
        size="sm"
        disabled={!text}
        onClick={() => void copyText(text).then((ok) => ok && toast("success", "已复制全文"))}
      >
        <Copy className="size-4" aria-hidden="true" />
      </IconButton>
      {onRegenerate && (
        <IconButton label="重新生成" size="sm" onClick={onRegenerate}>
          <RotateCcw className="size-4" aria-hidden="true" />
        </IconButton>
      )}
      <IconButton
        label="导出 Markdown"
        size="sm"
        disabled={!text}
        onClick={() => downloadText(`cocraft-${turn.runId.slice(0, 8)}.md`, `${text}\n`)}
      >
        <Download className="size-4" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/* ---------- Assistant message ---------- */

export function AssistantMessage({
  turn,
  onRegenerate,
  onRetry,
}: {
  turn: AssistantTurn;
  onRegenerate?: () => void;
  onRetry?: () => void;
}) {
  const live = isLive(turn);
  const status = live ? replyStatus(turn) : "";
  const current = turn.steps.at(-1);
  const waiting =
    live && (!current || (!current.thinking && !current.blocks.length) || current.done);
  return (
    <article className="min-w-0" aria-busy={live}>
      <div className="min-w-0">
        <span className="sr-only" role="status">
          {status}
        </span>
        <div className="flex flex-col gap-3">
          {turn.steps.map((step, index) => (
            <Fragment key={index}>
              {step.thinking && (
                <ThinkingAccordion step={step} index={index} active={live && !step.done} />
              )}
              {step.blocks.map((block, blockIndex) =>
                block.kind === "text" ? (
                  block.text.trim() ? (
                    <Markdown key={blockIndex} text={block.text} streaming={live && !step.done} />
                  ) : null
                ) : (
                  <ToolActivity key={block.tool.id} tool={block.tool} live={live} />
                ),
              )}
            </Fragment>
          ))}
        </div>
        {waiting && (
          <p className="mt-2 flex items-center gap-2 text-sm leading-6 text-muted">
            <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
              <LoaderCircle className="size-4 motion-safe:animate-spin" />
            </span>
            {status}…
          </p>
        )}
        {turn.state === "cancelled" && <p className="mt-2 text-sm text-faint">已停止生成</p>}
        {(turn.state === "failed" || turn.state === "lost") && (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm leading-5 text-danger"
          >
            <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              {turn.state === "lost"
                ? "与服务的连接中断，暂时无法读取这次回复。"
                : (turn.error ?? "这次回复失败了。")}
            </span>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-3 font-medium transition-colors hover:bg-hover active:scale-95"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                {turn.state === "lost" ? "重新连接" : "重试"}
              </button>
            )}
          </div>
        )}
        {!live && turn.state !== "failed" && turn.state !== "lost" && (
          <ActionToolbar turn={turn} onRegenerate={onRegenerate} />
        )}
      </div>
    </article>
  );
}
