import { splitTurn } from "../lib/split-turn.ts";
import {
  visibleProcess,
  groupCalls,
  outputId,
  type Call,
  type Group,
  type Item,
} from "../lib/tool-process.ts";
import { AiImageGeneration } from "./leibox/ai-generating/AiImageGeneration.tsx";
import { TeamFace, faceName } from "./TeamFace.tsx";
import {
  presetFor,
  agentMention,
  agentBody,
  proposedPlan,
  type SessionFile,
} from "@cocraft/protocol";
import {
  Pin,
  Check,
  CornerDownLeft,
  Clock3,
  ChevronRight,
  BookOpen,
  Brain,
  MessageCircleQuestion,
  Lightbulb,
  Maximize,
  Minimize,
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
  Quote,
  ListPlus,
  Wrench,
} from "lucide-react";
import { OpenPreview } from "./preview.ts";
import { sessionFileUrl } from "../api.ts";
import { Fragment, useContext, useState } from "react";
import {
  isLive,
  splitInput,
  type AgentStep,
  type AssistantTurn,
  type ToolStep,
  type UserTurn,
} from "../conversation.ts";
import { copyText, cx, downloadText, IconButton, toast } from "../ui.tsx";
import { Markdown } from "./Markdown.tsx";
import { MessageAttachments } from "./MessageAttachments.tsx";
import { TaskList, latestTasks } from "./TaskList.tsx";
import { ResearchSources } from "./ResearchSources.tsx";
import { activityRow, Reveal } from "./Activity.tsx";
import { assignments, isTeamTool } from "../team.ts";
import { TeamActivity } from "./TeamActivity.tsx";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { QuestionCard } from "./QuestionCard.tsx";

/* ---------- User bubble ---------- */

export function UserBubble({
  turn,
  skillName,
  sessionId,
  onEdit,
  appending,
}: {
  turn: UserTurn;
  skillName?: string;
  sessionId?: string;
  onEdit: (text: string) => void;
  appending: boolean;
}) {
  const { text, files } = splitInput(agentBody(turn.text));
  const team = agentMention(turn.text)?.replace(/^✦ /, "");
  return (
    <div data-question={turn.id} className="group flex min-w-0 justify-end gap-1.5">
      <div className="flex shrink-0 items-start gap-0.5 pt-1.5 opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
        <IconButton
          label="复制"
          size="sm"
          onClick={async () => {
            if (await copyText(text || files.map((f) => f.name).join("\n")))
              toast("success", "已复制");
            else toast("error", "无法复制，请使用系统复制功能");
          }}
        >
          <Copy className="size-4" aria-hidden="true" />
        </IconButton>
        {text && (
          <IconButton
            label={appending ? "追加到草稿" : "编辑后重新发送"}
            size="sm"
            onClick={() => onEdit(text)}
          >
            {appending ? (
              <ListPlus size={16} aria-hidden="true" />
            ) : (
              <Pencil className="size-4" aria-hidden="true" />
            )}
          </IconButton>
        )}
      </div>
      <div className="flex max-w-[75%] min-w-0 flex-col items-end gap-2">
        {files.length > 0 && <MessageAttachments files={files} sessionId={sessionId} alignEnd />}
        {(text || skillName) && (
          <div className="user-bubble rounded-2xl rounded-tr-sm bg-bubble px-4 py-2.5">
            {(team || turn.planMode || skillName) && (
              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs font-medium wrap-anywhere text-muted">
                {turn.planMode && (
                  <>
                    <Lightbulb size={14} />
                    计划
                  </>
                )}
                {team && <span>{team}</span>}
                {skillName && <BookOpen className="size-3.5" aria-hidden="true" />}
                {turn.skillIds.length > 1 ? (
                  <details>
                    <summary className="cursor-pointer">{turn.skillIds.length} 个 Skills</summary>
                    {skillName}
                  </details>
                ) : (
                  skillName
                )}
              </div>
            )}
            {text && (
              <div
                data-chat-text="question"
                className="text-[15px] leading-6 break-words whitespace-pre-wrap"
              >
                {text}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Run process ---------- */

const processLabels = {
  waiting: "正在思考",
  streaming: "正在思考",
  succeeded: "已完成",
  failed: "执行失败",
  cancelled: "已停止",
  lost: "连接中断",
};

type ToolVerb = readonly [LucideIcon, string, string];

const toolActions = new Map<string, ToolVerb>([
  ["load_skill", [BookOpen, "正在加载技能", "已加载技能"]],
  ["skill_resource", [BookOpen, "正在查阅技能资料", "查阅了技能资料"]],
  ["web_search", [Search, "正在联网搜索", "搜索了"]],
  ["web_read", [BookOpen, "正在阅读网页", "阅读了"]],
  ["review_file", [Brain, "正在独立复核文件", "独立复核了文件"]],
  ["update_tasks", [FileText, "正在更新任务清单", "已更新任务清单"]],
  ["request_user_input", [MessageCircleQuestion, "等待你的回答", "已确认细节"]],
  ["text_create", [FileText, "正在创建", "创建了"]],
  ["text_replace", [Pencil, "正在编辑", "编辑了"]],
  ["pdf_write", [FileText, "正在写入 PDF", "写入了 PDF"]],
  ["image_gen", [Image, "正在生成图片", "生成了图片"]],
  ["use_project_file", [FolderOpen, "正在引用项目成果", "引用了项目成果"]],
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
  if (name === "load_skill") parts.push(str("id").replace(/^(user|mcp)-/, ""));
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
  for (const key of ["command", "cmd", "url", "task"]) if (str(key)) parts.push(clip(str(key), 56));
  if (parts.length === 0 && !toolActions.has(name)) {
    const first = Object.values(a).find((value) => typeof value === "string" && value.trim());
    if (typeof first === "string") parts.push(clip(first, 40));
  }
  const kind = KIND_NAMES[name];
  return [kind && !file && !str("filename") ? kind : "", ...parts].filter(Boolean).join(" · ");
}

function toolLabel(tool: ToolStep, live: boolean, files?: ReadonlyMap<string, string>) {
  const name = tool.name.replace(/^mcp__[^_]+__/, "");
  const action: ToolVerb | undefined =
    tool.name === "delegate_task"
      ? [Brain, "正在安排分工", "已安排分工"]
      : toolActions.get(name.toLowerCase());
  const detail = tool.name.startsWith("mcp__")
    ? ""
    : toolDetail(name.toLowerCase(), tool.args, files);
  const running = live && !tool.done;
  const [Icon, progress, completed] = action ?? [Wrench, `正在调用 ${name}`, `调用了 ${name}`];
  const verb = running ? progress : completed;
  const text = detail ? `${verb} ${detail}` : verb;
  return {
    Icon,
    running,
    text,
  };
}

function ThinkingRow({
  step,
  streaming,
  shine,
}: {
  step: AgentStep;
  streaming: boolean;
  shine: boolean;
}) {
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
        <span className={shine ? "live-status" : undefined}>{streaming ? "思考中" : "已思考"}</span>
        <DisclosureIcon open={open} />
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-[9px] border-l border-line pl-4 text-[13px] leading-5 whitespace-pre-wrap wrap-anywhere text-muted">
          {step.thinking}
        </div>
      )}
    </div>
  );
}

function CopyDetail({ label, text }: { label: string; text: string }) {
  return (
    <IconButton
      label={"复制" + label}
      size="sm"
      onClick={async () => {
        if (await copyText(text)) toast("success", "已复制" + label);
      }}
    >
      <Copy className="size-3.5" aria-hidden="true" />
    </IconButton>
  );
}

function Payload({
  label,
  value,
  initial = false,
}: {
  label: string;
  value: unknown;
  initial?: boolean;
}) {
  const [open, toggle] = useState(initial);
  const text = open ? (typeof value === "string" ? value : JSON.stringify(value, null, 2)) : "";
  return (
    <div className="min-w-0">
      <div className="flex min-h-8 items-center gap-1">
        <button
          type="button"
          className={cx(activityRow, "flex-1")}
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          <DisclosureIcon open={open} />
          {label}
        </button>
        {open && text && <CopyDetail label={label} text={text} />}
      </div>
      {open && (
        <pre className="max-h-60 overflow-auto overscroll-contain rounded-xl bg-sidebar p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere select-text">
          {text || "没有文本输出"}
        </pre>
      )}
    </div>
  );
}

function ToolRow({
  tool,
  live,
  files,
  outputs,
  sessionId,
}: {
  tool: ToolStep;
  live: boolean;
  files?: ReadonlyMap<string, string>;
  outputs?: SessionFile[];
  sessionId?: string;
}) {
  const [open, setOpen] = useState(false);
  const { Icon, text } = toolLabel(tool, live, files);
  const preview = useContext(OpenPreview);
  const id = open ? outputId(tool) : undefined;
  const file = id && outputs?.find((f) => f.id === id);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={activityRow}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 wrap-anywhere">{text}</span>
        <DisclosureIcon open={open} />
      </button>
      <Reveal open={open}>
        {open && (
          <div className="mt-1 ml-[9px] min-w-0 space-y-1 border-l border-line pb-1 pl-4 text-[13px] leading-5 text-muted">
            {tool.name === "request_user_input" ? (
              <div className="whitespace-pre-wrap break-words">{tool.result || "询问已结束"}</div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-3 text-xs">
                  <code className="break-all text-faint">{tool.name}</code>
                  {file && sessionId && preview && (
                    <button
                      className="cursor-pointer py-1 text-accent hover:underline"
                      aria-label={"预览此版本 " + file.name}
                      onClick={() =>
                        preview({ name: file.name, url: sessionFileUrl(sessionId, file.id) })
                      }
                    >
                      预览此版本
                    </button>
                  )}
                </div>
                <Payload label="调用参数" value={tool.args} />
                {tool.result !== undefined && <Payload label="执行结果" value={tool.result} />}
              </>
            )}
          </div>
        )}
      </Reveal>
    </div>
  );
}

function CallGroup({ group, render }: { group: Group; render: (item: Call) => React.ReactNode }) {
  const [open, toggle] = useState(false);
  const Icon = toolActions.get(group.calls[0]!.tool.name)?.[0] ?? Wrench;
  return (
    <div className="min-w-0">
      <button
        type="button"
        className={activityRow}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
          <Icon className="size-4" />
        </span>
        <span className="wrap-anywhere">
          {group.label} · {group.calls.length} 次
        </span>
        <DisclosureIcon open={open} />
      </button>
      <Reveal open={open}>
        <div className="ml-[9px] space-y-1 border-l border-line pl-3">
          {group.calls.map(render)}
        </div>
      </Reveal>
    </div>
  );
}

/** What the agent is doing right now, in specific words. */
function nowDoing(turn: AssistantTurn, files?: ReadonlyMap<string, string>): string {
  if (turn.stopping) return "正在停止";
  if (turn.preparing) {
    const { toolName } = turn.preparing;
    const task = /^(edit|edit_file|text_replace|word_replace_text|excel_update_cells)$/.test(
      toolName,
    )
      ? "正在生成修改内容"
      : /^(write|write_file|text_create|word_create|excel_create|pdf_write)$/.test(toolName)
        ? "正在编写文件"
        : "正在准备" + (toolActions.get(toolName)?.[1].replace(/^正在/, "") || "工具调用");
    return task;
  }
  const step = turn.steps.at(-1);
  if (!step) return "";
  const running = step.blocks.findLast(
    (block): block is Extract<typeof block, { kind: "tool" }> =>
      block.kind === "tool" && !block.tool.done && !block.tool.isError,
  );
  return running ? toolLabel(running.tool, true, files).text : "";
}

function pendingQuestion(turn: AssistantTurn) {
  if (!isLive(turn) || turn.stopping) return;
  for (const step of turn.steps)
    for (const block of step.blocks)
      if (block.kind === "tool" && block.tool.name === "request_user_input" && !block.tool.done)
        return block;
}

function EarlierProcess(props: Omit<Parameters<typeof ProcessItems>[0], "shine">) {
  const [open, toggle] = useState(false);
  return (
    <div className="min-w-0">
      <button
        type="button"
        className={activityRow}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        补充前的执行过程
        <DisclosureIcon open={open} />
      </button>
      <Reveal open={open}>
        <ProcessItems {...props} shine={false} />
      </Reveal>
    </div>
  );
}

function ProcessItems({
  shine,
  items,
  turn,
  files,
  sessionId,
  outputs,
}: {
  shine: boolean;
  items: Item[];
  turn: AssistantTurn;
  files?: ReadonlyMap<string, string>;
  sessionId?: string;
  outputs?: SessionFile[];
}) {
  const render = (item: Call) => (
    <ToolRow
      key={item.key}
      tool={item.tool}
      live={isLive(turn)}
      files={files}
      sessionId={sessionId}
      outputs={outputs}
    />
  );
  return (
    <div className="flex flex-col gap-2 pt-2">
      {groupCalls(items).map((item) =>
        item.kind === "group" ? (
          <CallGroup key={item.key} group={item} render={render} />
        ) : item.kind === "thinking" ? (
          <ThinkingRow
            key={item.key}
            step={item.step}
            streaming={item.streaming}
            shine={shine && item.streaming}
          />
        ) : item.kind === "tool" ? (
          render(item)
        ) : (
          <div key={item.key} className="process-text">
            <Markdown
              text={item.text}
              streaming={item.streaming}
              origin={turn.runId + ":" + item.key}
            />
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
  text,
  quote,
  pin,
}: {
  pin?: (text: string) => void;
  text: string;
  quote: (text: string) => void;
  turn: AssistantTurn;
  onRegenerate?: () => void;
}) {
  const [rating, setRating] = useState<"up" | "down" | null>(null);
  const rate = (value: "up" | "down") => setRating((current) => (current === value ? null : value));
  return (
    <div className="reply-actions rise-in">
      <div className="mt-2 -ml-1 flex flex-wrap items-center gap-0.5">
        {text && (
          <IconButton label="引用回复" size="sm" onClick={() => quote(text)}>
            <Quote size={16} aria-hidden="true" />
          </IconButton>
        )}
        {pin && text && (
          <button
            aria-label="添加到画布"
            title="添加到画布"
            className="reply-pin inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-1.5 text-xs text-muted hover:bg-hover hover:text-fg"
            onClick={() => pin(text)}
          >
            <Pin size={14} />
            <span>添加到画布</span>
          </button>
        )}
        <IconButton
          label="复制全文"
          size="sm"
          disabled={!text}
          onClick={async () => {
            if (await copyText(text)) toast("success", "已复制全文");
            else toast("error", "无法复制，请使用系统复制功能");
          }}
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
        <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-line" />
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
      </div>
    </div>
  );
}

/* ---------- Assistant message ---------- */

function LiveProgress({
  status,
  shine,
  updates,
}: {
  status: string;
  shine: boolean;
  updates?: ToolStep[];
}) {
  const [open, setOpen] = useState(false);
  const label = (
    <span role="status" className={cx("min-w-0 wrap-anywhere", shine && "live-status")}>
      {status}
    </span>
  );
  if (!updates?.length)
    return (
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 text-sm leading-5 text-muted">
        {label}
      </div>
    );
  return (
    <div className="min-w-0">
      <button
        type="button"
        className={activityRow}
        aria-expanded={open}
        aria-label={status + "，实时输出"}
        title={open ? "收起实时输出" : "查看实时输出"}
        onClick={() => setOpen(!open)}
      >
        {label}
        <DisclosureIcon open={open} />
      </button>
      <Reveal open={open}>
        {open && (
          <div className="mt-1 ml-[9px] space-y-2 border-l border-line pl-4 text-[13px] leading-5 text-muted">
            {updates.map((tool) => (
              <div key={tool.id}>
                {updates.length > 1 && <div>{tool.name}</div>}
                <pre className="max-h-48 overflow-auto font-sans whitespace-pre-wrap wrap-anywhere select-text">
                  {tool.result}
                </pre>
              </div>
            ))}
          </div>
        )}
      </Reveal>
    </div>
  );
}
export function AssistantMessage({
  turn,
  pin,
  shareFile,
  lead,
  planning,
  onExecute,
  onRegenerate,
  onRestoreSupplement,
  quote,
  onRetry,
  reconnecting,
  superseded,
  files,
  fileNames,
  sessionId,
}: {
  turn: AssistantTurn;
  pin?: (text: string) => void;
  shareFile?: (session: string, file: string) => void;
  lead?: string;
  planning?: boolean;
  onExecute?: (continueTasks?: boolean) => void;
  reconnecting: boolean;
  superseded?: ReadonlySet<string>;
  files?: SessionFile[];
  /** Every file of the session by ID, so tool rows can name what they touched. */
  fileNames?: ReadonlyMap<string, string>;
  sessionId?: string;
  onRegenerate?: () => void;
  onRestoreSupplement?: (text: string) => void;
  quote: (text: string) => void;
  onRetry?: () => void;
}) {
  const live = isLive(turn);
  const { earlier, process, answer } = splitTurn(turn, live);
  const supplements = (step?: number) => {
    const applied = step !== undefined;
    return turn.supplements
      ?.filter((input) => input.step === step)
      .map((input, i, group) => {
        const lost = turn.state === "lost" || (live && reconnecting);
        const recoverable = !live && !applied && !lost;
        return (
          <div data-question={input.id} className="cc-addition" key={input.id}>
            <div data-chat-text="addition" className="cc-addition-text">
              {input.text}
            </div>
            {i === group.length - 1 && (
              <div className="cc-addition-meta" role="status">
                <span>
                  {applied ? <Check size={13} /> : live ? <Clock3 size={12} /> : null}
                  {group.length > 1 && group.length + " 条"}
                  {applied
                    ? "已加入本轮"
                    : lost
                      ? "接收状态待确认"
                      : live
                        ? "等待当前步骤结束"
                        : "未加入本轮"}
                </span>
                {recoverable && onRestoreSupplement && (
                  <button
                    type="button"
                    onClick={() => onRestoreSupplement(group.map((item) => item.text).join("\n\n"))}
                  >
                    <CornerDownLeft size={13} aria-hidden="true" />
                    {group.length > 1 ? "全部放回输入框" : "放回输入框"}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      });
  };
  const plan =
    planning && turn.state === "succeeded"
      ? proposedPlan(answer.map((a) => a.text).join("\n"))
      : null;
  const [full, setFull] = useState(false);
  const approval = live && !turn.stopping ? turn.approvals?.[0] : undefined;
  const question = pendingQuestion(turn);
  const tasks = latestTasks(turn);
  // Keep all previous versions in the file browser, but deliver only the checked copy by name.
  const reviewed = new Map(tasks?.review?.map((r) => [r.filename, r]));
  const replaced = new Set(files?.map((f) => f.parentId));
  const deliverables = files?.filter((file) => {
    if (replaced.has(file.id)) return false;
    const result = reviewed.get(file.name);
    return !result || (result.passed && result.fileId === file.id);
  });
  const currentFiles = deliverables?.filter((f) => !superseded?.has(f.id));
  const earlierFiles = deliverables?.filter((f) => superseded?.has(f.id));
  const jobs = assignments(turn);
  const team = jobs.length > 0;
  const rows = (items: Item[]) =>
    visibleProcess(items, live).filter(
      (item) => item.kind !== "tool" || !((team || presetFor(lead)) && isTeamTool(item.tool)),
    );
  const log = rows(process);
  const updates =
    live && !approval && !question && !reconnecting && !turn.stopping
      ? turn.steps
          .at(-1)
          ?.blocks.flatMap((b) =>
            b.kind === "tool" &&
            !b.tool.done &&
            !b.tool.isError &&
            b.tool.result &&
            !isTeamTool(b.tool)
              ? [b.tool]
              : [],
          )
      : undefined;
  const delivery = answer.map((item) => item.text).join("\n");
  const preview = useContext(OpenPreview);
  const references = new Map<string, number>();
  const activity = new Set<string>();
  for (const [index, step] of turn.steps.entries())
    for (const b of step.blocks) {
      if (b.kind !== "tool" || !b.tool.done || b.tool.isError) continue;
      const name = b.tool.name;
      if (name === "use_project_file" && b.tool.result) {
        try {
          const ref = JSON.parse(b.tool.result) as { id: string; version: number };
          if (fileNames?.has(ref.id) && Number.isInteger(ref.version))
            references.set(ref.id, ref.version);
        } catch {
          /* Incomplete event, wait for the saved result. */
        }
      }
      if (index < (earlier.at(-1)?.step ?? 0) || name === "delegate_task" || name === "review_file")
        continue;
      else if (name.startsWith("word_")) activity.add("Word");
      else if (name.startsWith("excel_")) activity.add("Excel");
      else if (name === "pdf_write") activity.add("PDF");
      else if (name === "image_gen") activity.add("图像");
      else if (["write", "edit", "text_create", "text_replace"].includes(name))
        activity.add("文本编辑");
      else if (name === "web_search" || name === "web_read") activity.add("资料检索");
    }
  const emptyReply = !tasks && turn.state === "succeeded" && !answer.length && !files?.length;
  const active = jobs.filter((job) => job.state === "执行中" || job.state === "处理中");
  const latest = active.reduce<(typeof active)[number] | undefined>(
    (last, current) =>
      !last || (current.progress?.lastActivityAt ?? 0) >= (last.progress?.lastActivityAt ?? 0)
        ? current
        : last,
    undefined,
  );
  const status = !live
    ? ""
    : reconnecting
      ? "连接中断，正在重新连接…"
      : turn.stopping
        ? "正在停止"
        : approval || question
          ? ""
          : latest
            ? faceName(latest.label) +
              " · " +
              (latest.progress?.phase ||
                (latest.tool.name === "review_file" ? "正在核对文件" : "正在接收任务"))
            : nowDoing(turn, fileNames);
  /* Live runs show every step; a finished run folds them away unless nothing else was said. */
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? (live || (answer.length === 0 && turn.state === "succeeded"));
  const lastItem = log.at(-1);
  const idleShine =
    live && !status && !approval && !question && !answer.some((item) => item.streaming);
  const thoughtShine = idleShine && open && lastItem?.kind === "thinking" && lastItem.streaming;
  const headerShine = idleShine && !thoughtShine;
  const processLabel = turn.goalPaused
    ? "推进已暂停"
    : live && !headerShine
      ? "执行过程"
      : processLabels[turn.state];
  return (
    <article className="min-w-0" aria-busy={live && !question && !approval}>
      <div className="flex flex-col gap-3">
        {lead && !presetFor(lead) && !team && <span className="text-sm text-muted">{lead}</span>}
        {presetFor(lead) && !team && (
          <div className="flex items-center gap-2 text-sm font-medium">
            <TeamFace label="队长" size={30} />
            队长
          </div>
        )}
        {earlier.map(({ items, step }) => {
          const past = rows(items);
          return (
            <Fragment key={step}>
              {past.length > 0 && (
                <EarlierProcess
                  items={past}
                  turn={turn}
                  sessionId={sessionId}
                  files={fileNames}
                  outputs={deliverables}
                />
              )}
              {supplements(step)}
            </Fragment>
          );
        })}
        {headerShine && !log.length && <LiveProgress status={processLabels[turn.state]} shine />}
        {log.length > 0 && (
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => {
                  setExpanded(!open);
                }}
                className={activityRow}
              >
                <span className="truncate">
                  <span className={headerShine ? "live-status" : undefined}>{processLabel}</span>
                  {!live && activity.size > 1 ? " · " + [...activity].join(" / ") : ""}
                </span>
                <DisclosureIcon open={open} />
              </button>
            </div>
            <Reveal open={open}>
              <ProcessItems
                sessionId={sessionId}
                outputs={deliverables}
                shine={thoughtShine}
                items={log}
                turn={turn}
                files={fileNames}
              />
            </Reveal>
          </div>
        )}
        {team && (
          <TeamActivity
            jobs={jobs}
            latest={status && !turn.stopping && !reconnecting ? latest : undefined}
            sessionId={sessionId}
            turn={turn}
            lead={lead}
            answer={delivery}
          />
        )}
        {tasks && (
          <TaskList
            snapshot={tasks}
            live={live}
            onContinue={
              !live && turn.state !== "lost" && onExecute ? () => onExecute(true) : undefined
            }
          />
        )}

        {plan ? (
          <>
            {plan.intro && <Markdown answer origin={turn.runId + ":intro"} text={plan.intro} />}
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
                  <Markdown answer origin={turn.runId + ":plan"} text={plan.body} />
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
              <div className="px-3 pb-2">
                <ActionToolbar
                  quote={quote}
                  pin={pin}
                  text={plan.body}
                  turn={turn}
                  onRegenerate={onRegenerate}
                />
              </div>
            </section>
            {plan.after && <Markdown answer origin={turn.runId + ":after"} text={plan.after} />}
            {onExecute && (
              <div className="flex justify-end">
                <button
                  type="button"
                  className="primary-action cursor-pointer"
                  onClick={() => onExecute()}
                >
                  是的，执行此计划
                </button>
              </div>
            )}
          </>
        ) : (
          answer.map((item) => (
            <Markdown
              answer
              key={item.key}
              text={planning ? item.text.replace(/<\/?proposed_plan>/g, "") : item.text}
              streaming={item.streaming}
              origin={turn.runId + ":" + item.key}
              interrupted={!live && turn.state !== "succeeded" && item === answer.at(-1)}
            />
          ))
        )}
        {supplements()}
        {live &&
          !turn.stopping &&
          !approval &&
          !reconnecting &&
          turn.steps.some((step) =>
            step.blocks.some(
              (b) =>
                b.kind === "tool" &&
                !b.tool.done &&
                /(?:^|__)(image_gen|generate_image)$/.test(b.tool.name),
            ),
          ) && <AiImageGeneration className="w-44 max-w-full motion-reduce:hidden" />}
        {approval && !reconnecting ? (
          <ApprovalCard key={approval.approvalId} runId={turn.runId} approval={approval} />
        ) : question?.kind === "tool" && !reconnecting ? (
          <QuestionCard key={question.tool.id} runId={turn.runId} tool={question.tool} />
        ) : null}
        <ResearchSources turn={turn} />
        {!live && preview && sessionId && references.size > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <span>引用自</span>
            {[...references].map(([id, version]) => (
              <button
                key={id}
                className="max-w-full cursor-pointer truncate hover:text-fg hover:underline"
                onClick={() =>
                  preview({ name: fileNames!.get(id)!, url: sessionFileUrl(sessionId, id) })
                }
              >
                {fileNames?.get(id)} · 第 {version} 版
              </button>
            ))}
          </div>
        )}
        {earlierFiles?.length ? (
          <details className="text-sm text-muted">
            <summary className="mb-1 cursor-pointer py-1 hover:text-fg">
              <span className="shrink-0">历史版本 · {earlierFiles.length}</span>
              <span className="truncate" title={earlierFiles.map((f) => f.name).join("、")}>
                {[...new Set(earlierFiles.map((f) => f.name))].join("、")}
              </span>
            </summary>
            <MessageAttachments
              shareFile={shareFile}
              files={earlierFiles.map((f) => ({ fileId: f.id, name: f.name }))}
              sessionId={sessionId}
            />
          </details>
        ) : null}
        {currentFiles?.length ? (
          <MessageAttachments
            shareFile={shareFile}
            files={currentFiles.map((file) => ({ fileId: file.id, name: file.name }))}
            sessionId={sessionId}
          />
        ) : null}
        {status && (
          <LiveProgress
            key={updates?.map((t) => t.id).join(",")}
            status={status}

            shine={!turn.stopping && !reconnecting}
            updates={updates}
          />
        )}
      </div>
      {turn.state === "cancelled" && <p className="mt-2 text-sm text-faint">已停止生成</p>}
      {turn.goalPaused ? (
        <p role="status" className="mt-2 text-sm text-muted wrap-anywhere">
          {tasks?.review?.some((r) => !r.passed) && turn.error?.includes("验收未通过：")
            ? "已暂停修订，草稿保留在对话文件中。"
            : turn.error}
        </p>
      ) : (
        (emptyReply || turn.state === "failed" || turn.state === "lost") && (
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
                {turn.state === "lost" ? "重新连接" : "重试整轮"}
              </button>
            )}
          </div>
        )
      )}
      {!emptyReply && !plan && !live && turn.state !== "failed" && turn.state !== "lost" && (
        <ActionToolbar
          quote={quote}
          pin={pin}
          text={answer.map((b) => b.text.trim()).join("\n\n")}
          turn={turn}
          onRegenerate={onRegenerate}
        />
      )}
    </article>
  );
}

function DisclosureIcon({ open }: { open: boolean }) {
  return (
    <ChevronRight
      className={open ? "size-3.5 shrink-0 rotate-90" : "size-3.5 shrink-0"}
      aria-hidden="true"
    />
  );
}
