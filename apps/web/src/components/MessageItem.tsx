import { AiImageGeneration } from "./leibox/ai-generating/AiImageGeneration.tsx";
import { proposedPlan, type SessionFile } from "@cocraft/protocol";
import {
  BookOpen,
  Brain,
  MessageCircleQuestion,
  Lightbulb,
  Maximize,
  Minimize,
  ChevronRight,
  CircleAlert,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Image,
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
import { useEffect, useState, type ReactNode } from "react";
import {
  isLive,
  replyText,
  splitInput,
  type AgentStep,
  type AssistantTurn,
  type ToolStep,
  type UserTurn,
} from "../conversation.ts";
import { copyText, cx, downloadText, IconButton, toast } from "../ui.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageAttachments } from "./MessageAttachments.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { ThinkingParticle } from "./leibox/thinking-particles/ThinkingParticle.tsx";

/* ---------- User bubble ---------- */

export function UserBubble({
  turn,
  skillName,
  sessionId,
  onEdit,
}: {
  turn: UserTurn;
  skillName?: string;
  sessionId?: string;
  onEdit: (text: string) => void;
}) {
  const { text, files } = splitInput(turn.text);
  return (
    <div className="group flex min-w-0 justify-end gap-1.5">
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
        {files.length > 0 && <MessageAttachments files={files} sessionId={sessionId} alignEnd />}
        {(text || skillName) && (
          <div className="rounded-2xl rounded-tr-sm bg-bubble px-4 py-2.5">
            {(turn.planMode || skillName) && (
              <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted">
                {turn.planMode && (
                  <>
                    <Lightbulb size={14} />
                    Plan
                  </>
                )}
                {skillName && <BookOpen className="size-3.5" aria-hidden="true" />}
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

/* ---------- Run process ---------- */

const activityRow =
  "group inline-flex min-h-7 max-w-full cursor-pointer items-center gap-2 rounded-md text-left text-sm leading-5 text-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-4";

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 42s · 3m 20s · 1h 5m, the compact form used for whole-run durations. */
export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function useNow(active: boolean, every = 500) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [active, every]);
  return now;
}

type ToolVerb = readonly [LucideIcon, string, string];

const toolActions = new Map<string, ToolVerb>([
  ["request_user_input", [MessageCircleQuestion, "等待你的回答", "已确认细节"]],
  ["text_create", [FileText, "正在创建", "创建了"]],
  ["text_replace", [Pencil, "正在编辑", "编辑了"]],
  ["pdf_write", [FileText, "正在写入 PDF", "写入了 PDF"]],
  ["image_gen", [Image, "正在生成图片", "生成了图片"]],
  ["list_attachments", [FolderOpen, "正在查看对话文件", "查看了对话文件"]],
  ["read_attachment", [BookOpen, "正在读取", "读取了"]],
  ["view_attachment", [Image, "正在查看", "查看了"]],
  ["office_list_files", [FolderOpen, "正在查看对话文件", "查看了对话文件"]],
  ["word_read", [BookOpen, "正在读取", "读取了"]],
  ["word_create", [FileText, "正在创建", "创建了"]],
  ["word_replace_text", [Pencil, "正在修改", "修改了"]],
  ["excel_read", [BookOpen, "正在读取", "读取了"]],
  ["excel_create", [FileText, "正在创建", "创建了"]],
  ["excel_update_cells", [Pencil, "正在修改", "修改了"]],
  ["read", [BookOpen, "正在读取", "读取了"]],
  ["read_file", [BookOpen, "正在读取", "读取了"]],
  ["write", [FileText, "正在写入", "写入了"]],
  ["write_file", [FileText, "正在写入", "写入了"]],
  ["edit", [Pencil, "正在编辑", "编辑了"]],
  ["edit_file", [Pencil, "正在编辑", "编辑了"]],
  ["bash", [Terminal, "正在运行", "运行了"]],
  ["exec_command", [Terminal, "正在运行", "运行了"]],
  ["ls", [FolderOpen, "正在查看目录", "查看了目录"]],
  ["list_files", [FolderOpen, "正在查看目录", "查看了目录"]],
  ["find", [Search, "正在查找", "查找了"]],
  ["grep", [Search, "正在搜索", "搜索了"]],
  ["search_query", [Search, "正在搜索", "搜索了"]],
  ["web_search", [Search, "正在搜索", "搜索了"]],
  ["view_image", [Image, "正在查看图像", "查看了图像"]],
  ["generate_image", [Image, "正在生成图像", "生成了图像"]],
]);

const KIND_NAMES: Record<string, string> = {
  word_read: "Word",
  word_create: "Word",
  word_replace_text: "Word",
  excel_read: "Excel",
  excel_create: "Excel",
  excel_update_cells: "Excel",
};

function clip(text: string, max = 48) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

/** The object of a tool call in words: which file, page, sheet, query or command. */
function toolDetail(name: string, args: unknown, files?: ReadonlyMap<string, string>): string {
  if (!args || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  const str = (key: string) => (typeof a[key] === "string" ? (a[key] as string) : "");
  const parts: string[] = [];
  const file = str("fileId");
  if (file) parts.push(files?.get(file) ?? file);
  else if (str("filename")) parts.push(str("filename"));
  else if (str("path")) parts.push(str("path"));
  if (typeof a.page === "number") parts.push(`第 ${a.page} 页`);
  if (str("sheet")) parts.push(`工作表 ${str("sheet")}`);
  if (Array.isArray(a.updates)) parts.push(`${a.updates.length} 个单元格`);
  if (str("find")) parts.push(`「${clip(str("find"), 20)}」`);
  for (const key of ["query", "q", "pattern"])
    if (str(key)) parts.push(`「${clip(str(key), 32)}」`);
  for (const key of ["command", "cmd"]) if (str(key)) parts.push(clip(str(key), 56));
  if (parts.length === 0 && !toolActions.has(name)) {
    const first = Object.values(a).find((value) => typeof value === "string" && value.trim());
    if (typeof first === "string") parts.push(clip(first, 40));
  }
  const kind = KIND_NAMES[name];
  return [kind && !file && !str("filename") ? kind : "", ...parts].filter(Boolean).join(" · ");
}

function toolLabel(tool: ToolStep, live: boolean, files?: ReadonlyMap<string, string>) {
  const name = tool.name.replace(/^mcp__[^_]+__/, "");
  const action = toolActions.get(name.toLowerCase());
  const detail = toolDetail(name.toLowerCase(), tool.args, files);
  const running = live && !tool.done;
  const failed = Boolean(tool.isError) || (!live && !tool.done);
  const [Icon, progress, completed] = action ?? [Wrench, `正在调用 ${name}`, `调用了 ${name}`];
  const verb = running ? progress : completed;
  const text = detail ? `${verb} ${detail}` : verb;
  return {
    Icon,
    running,
    failed,
    text: failed ? (tool.done ? `${text}（失败）` : `${text}（已中断）`) : text,
  };
}

function ThinkingRow({ step }: { step: AgentStep }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={activityRow}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          <Brain className="size-4" />
        </span>
        <span>已思考</span>
        {step.thinkingMs !== undefined && (
          <span className="tabular-nums">
            <span aria-hidden="true">· </span>
            {seconds(step.thinkingMs)}
          </span>
        )}
        <ChevronRight
          className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      <Reveal open={open}>
        <div className="mt-1 mb-2 ml-[9px] border-l border-line pl-4 text-[13px] leading-5 whitespace-pre-wrap text-muted">
          {step.thinking}
        </div>
      </Reveal>
    </div>
  );
}

function ToolRow({
  tool,
  live,
  files,
}: {
  tool: ToolStep;
  live: boolean;
  files?: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const { Icon, failed, text } = toolLabel(tool, live, files);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={activityRow}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          {failed ? <X className="size-4 text-danger" /> : <Icon className="size-4" />}
        </span>
        <span className={cx("min-w-0 truncate", failed && "text-danger")}>{text}</span>
        {tool.durationMs !== undefined && (
          <span className="shrink-0 text-xs text-faint tabular-nums">
            {seconds(tool.durationMs)}
          </span>
        )}
        <ChevronRight
          className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
      </button>
      <Reveal open={open}>
        <div className="mt-1 ml-[9px] space-y-2 border-l border-line pb-1 pl-4 text-[13px] leading-5 text-muted">
          {tool.name === "request_user_input" ? (
            <div className="whitespace-pre-wrap break-words">{tool.result || "询问已结束"}</div>
          ) : (
            <>
              <div className="text-xs break-all text-faint">{tool.name}</div>
              <pre className="overflow-x-auto font-mono whitespace-pre-wrap">
                {JSON.stringify(tool.args, null, 2)}
              </pre>
              {tool.result !== undefined && (
                <pre className="max-h-60 overflow-auto font-mono whitespace-pre-wrap">
                  {tool.result}
                </pre>
              )}
            </>
          )}
        </div>
      </Reveal>
    </div>
  );
}

function Reveal({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={cx(
        "grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.2,0,0,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-w-0 overflow-hidden" inert={!open}>
        {children}
      </div>
    </div>
  );
}

type Item =
  | { kind: "thinking"; key: string; step: AgentStep }
  | { kind: "text"; key: string; text: string; streaming: boolean }
  | { kind: "tool"; key: string; tool: ToolStep };

/** Flatten Pi's ordered steps. The answer is the trailing run of text after the last activity. */
function splitTurn(turn: AssistantTurn, live: boolean) {
  const items: Item[] = [];
  turn.steps.forEach((step, stepIndex) => {
    const active = live && stepIndex === turn.steps.length - 1 && !step.done;
    if (step.thinking && step.thinkingMs !== undefined) {
      items.push({ kind: "thinking", key: `t${stepIndex}`, step });
    } else if (step.thinking && !active) {
      items.push({ kind: "thinking", key: `t${stepIndex}`, step });
    }
    step.blocks.forEach((block, blockIndex) => {
      if (block.kind === "tool") {
        // A running call is told by the live status line; it joins the list once it ends.
        if (!(live && !block.tool.done))
          items.push({ kind: "tool", key: block.tool.id, tool: block.tool });
      } else if (block.text.trim()) {
        items.push({
          kind: "text",
          key: `x${stepIndex}-${blockIndex}`,
          text: block.text,
          streaming: active && step.textOpen && blockIndex === step.blocks.length - 1,
        });
      }
    });
  });
  let cut = items.length;
  while (cut > 0 && items[cut - 1]!.kind === "text") cut--;
  return {
    process: items.slice(0, cut),
    answer: items.slice(cut) as Extract<Item, { kind: "text" }>[],
  };
}

/** What the agent is doing right now, in specific words. */
function nowDoing(turn: AssistantTurn, files?: ReadonlyMap<string, string>): string {
  if (turn.stopping) return "正在停止";
  const step = turn.steps.at(-1);
  if (!step) return "正在连接模型";
  const running = step.blocks.filter(
    (block): block is Extract<typeof block, { kind: "tool" }> =>
      block.kind === "tool" && !block.tool.done,
  );
  if (running.length)
    return running.map((block) => toolLabel(block.tool, true, files).text).join(" · ");
  if (step.textOpen) return "正在撰写回答";
  if (step.thinking && step.thinkingMs === undefined && !step.done) {
    return "思考中";
  }
  if (step.done || step.blocks.some((block) => block.kind === "tool")) return "正在整理结果";
  return "等待模型响应";
}

function LiveStatus({ turn, text }: { turn: AssistantTurn; text: string }) {
  const now = useNow(true, 1000);

  const elapsed = turn.startedAt ? now - turn.startedAt : undefined;
  return (
    <div className="flex min-h-7 min-w-0 items-center gap-2 text-sm text-muted">
      <ThinkingParticle step={turn.steps.length} active />
      <span className="min-w-0 truncate">{text}</span>
      {elapsed !== undefined && elapsed >= 1000 && (
        <span className="shrink-0 text-xs text-faint tabular-nums">{duration(elapsed)}</span>
      )}
    </div>
  );
}

function ProcessItems({
  items,
  live,
  files,
}: {
  items: Item[];
  live: boolean;
  files?: ReadonlyMap<string, string>;
}) {
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) =>
        item.kind === "thinking" ? (
          <ThinkingRow key={item.key} step={item.step} />
        ) : item.kind === "tool" ? (
          <ToolRow key={item.key} tool={item.tool} live={live} files={files} />
        ) : (
          <div key={item.key} className="process-text">
            <Markdown text={item.text} streaming={item.streaming} />
          </div>
        ),
      )}
    </div>
  );
}

/* ---------- Action toolbar ---------- */

function ActionToolbar({
  turn,
  onRegenerate,
  body,
}: {
  body?: string;
  turn: AssistantTurn;
  onRegenerate?: () => void;
}) {
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const text = body ?? replyText(turn);
  const rate = (value: "up" | "down") => setRating((current) => (current === value ? null : value));
  return (
    <div className={cx("rise-in flex items-center gap-0.5", !body && "mt-2 -ml-2")}>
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
  planning,
  onExecute,
  onRegenerate,
  onRetry,
  reconnecting,
  files,
  fileNames,
  sessionId,
}: {
  turn: AssistantTurn;
  planning?: boolean;
  onExecute?: () => void;
  reconnecting: boolean;
  files?: SessionFile[];
  /** Every file of the session by ID, so tool rows can name what they touched. */
  fileNames?: ReadonlyMap<string, string>;
  sessionId?: string;
  onRegenerate?: () => void;
  onRetry?: () => void;
}) {
  const live = isLive(turn);
  const { process, answer } = splitTurn(turn, live);
  const plan =
    planning && turn.state === "succeeded"
      ? proposedPlan(answer.map((a) => a.text).join("\n"))
      : null;
  const [full, setFull] = useState(false);
  const question =
    live && !turn.stopping
      ? turn.steps
          .flatMap((s) => s.blocks)
          .find((b) => b.kind === "tool" && b.tool.name === "request_user_input" && !b.tool.done)
      : undefined;
  const emptyReply = turn.state === "succeeded" && !answer.length && !files?.length;
  const status = live ? (reconnecting ? "连接中断，正在重新连接…" : nowDoing(turn, fileNames)) : "";
  /* Live runs show every step; a finished run folds them away unless nothing else was said. */
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = live || (expanded ?? (answer.length === 0 && turn.state === "succeeded"));
  const took =
    turn.startedAt !== undefined && turn.finishedAt !== undefined
      ? turn.finishedAt - turn.startedAt
      : undefined;
  const failedTools = process.filter(
    (item) => item.kind === "tool" && (item.tool.isError || !item.tool.done),
  ).length;
  return (
    <article className="min-w-0" aria-busy={live}>
      <span className="sr-only" role="status">
        {status}
      </span>
      <div className="flex flex-col gap-3">
        {process.length > 0 && !live && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setExpanded(!open)}
            className={cx(activityRow, "rise-in -mb-1")}
          >
            <span className="tabular-nums">
              {took !== undefined ? `用时 ${duration(took)}` : "处理过程"}
            </span>
            {failedTools > 0 && <span className="text-danger">· {failedTools} 个工具失败</span>}
            <ChevronRight
              className={cx("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
              aria-hidden="true"
            />
          </button>
        )}
        {process.length > 0 && (
          <Reveal open={open}>
            <ProcessItems items={process} live={live} files={fileNames} />
          </Reveal>
        )}
        {plan ? (
          <>
            {plan.intro && <Markdown text={plan.intro} />}
            <section
              aria-label="计划"
              className="my-3 overflow-hidden rounded-xl border border-line bg-panel"
            >
              <div className="flex items-center gap-1 px-3 pt-1.5 text-sm text-muted">
                <button
                  aria-expanded={full}
                  className="flex flex-1 cursor-pointer items-center gap-2"
                  onClick={() => setFull(!full)}
                >
                  <Lightbulb size={16} />
                  计划
                </button>
                <ActionToolbar body={plan.body} turn={turn} onRegenerate={onRegenerate} />
                <IconButton
                  label={full ? "收起计划" : "展开计划"}
                  size="sm"
                  onClick={() => setFull(!full)}
                >
                  {full ? <Minimize size={15} /> : <Maximize size={15} />}
                </IconButton>
              </div>
              <div className={cx("relative px-4 pt-3 pb-4", !full && "max-h-40 overflow-hidden")}>
                <div inert={!full}>
                  <Markdown text={plan.body} />
                </div>
                {!full && (
                  <button
                    aria-label="查看完整计划"
                    className="absolute inset-0 cursor-pointer bg-linear-to-t from-panel via-transparent to-transparent"
                    onClick={() => setFull(true)}
                  />
                )}
              </div>
              {full && (
                <button
                  className="w-full cursor-pointer py-2 text-xs text-muted hover:bg-hover"
                  onClick={() => setFull(false)}
                >
                  收起计划
                </button>
              )}
            </section>
            {plan.after && <Markdown text={plan.after} />}
            {onExecute && (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="cursor-pointer rounded-full bg-[#e6f2ff] px-4 py-2 text-sm font-medium text-[#12355b] transition-colors hover:bg-[#d6eaff] dark:bg-[#193657] dark:text-[#dceeff] dark:hover:bg-[#214772]"
                  onClick={onExecute}
                >
                  是的，执行此计划
                </button>
              </div>
            )}
          </>
        ) : (
          answer.map((item) => (
            <Markdown
              key={item.key}
              text={planning ? item.text.replace(/<\/?proposed_plan>/g, "") : item.text}
              streaming={item.streaming}
            />
          ))
        )}
        {live &&
          !turn.stopping &&
          !reconnecting &&
          turn.steps.some((step) =>
            step.blocks.some(
              (b) =>
                b.kind === "tool" &&
                !b.tool.done &&
                /(?:^|__)(image_gen|generate_image)$/.test(b.tool.name),
            ),
          ) && <AiImageGeneration className="w-44 max-w-full motion-reduce:hidden" />}
        {question?.kind === "tool" && !reconnecting ? (
          <QuestionCard key={question.tool.id} runId={turn.runId} tool={question.tool} />
        ) : (
          live && <LiveStatus turn={turn} text={status} />
        )}
        {files?.length ? (
          <MessageAttachments
            files={files.map((file) => ({ fileId: file.id, name: file.name }))}
            sessionId={sessionId}
          />
        ) : null}
      </div>
      {turn.state === "cancelled" && <p className="mt-2 text-sm text-faint">已停止生成</p>}
      {(emptyReply || turn.state === "failed" || turn.state === "lost") && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-danger-soft px-4 py-3 text-sm leading-5 text-danger"
        >
          <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            {emptyReply
              ? "模型未返回正文，请重试或切换模型。"
              : turn.state === "lost"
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
      {!emptyReply && !plan && !live && turn.state !== "failed" && turn.state !== "lost" && (
        <ActionToolbar turn={turn} onRegenerate={onRegenerate} />
      )}
    </article>
  );
}
