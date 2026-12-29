import { tokenCount } from "@cocraft/protocol";
import type {
  RunEvent,
  RunSupplement,
  SessionMessage,
  SkillId,
  ToolApproval,
} from "@cocraft/protocol";

export interface ToolStep {
  id: string;
  name: string;
  args: unknown;
  result?: string;
  isError?: boolean;
  durationMs?: number;
  done: boolean;
}

export type Block = { kind: "text"; text: string } | { kind: "tool"; tool: ToolStep };
export type ReplyState = "waiting" | "streaming" | "succeeded" | "failed" | "cancelled" | "lost";

export interface UserTurn {
  kind: "user";
  id: string;
  runId?: string;
  skillIds: SkillId[];
  goal?: string;
  planMode?: boolean;
  executePlanId?: string;
  checkpointRunId?: string;
  text: string;
}

export interface AgentStep {
  blocks: Block[];
  thinking: string;
  thinkingStartedAt?: number;
  thinkingMs?: number;
  textOpen: boolean;
  done: boolean;
}

export interface AssistantTurn {
  preparing?: { toolName: string; characters: number };
  tokens?: number;
  requests?: number;
  goalNext?: string;
  goalPaused?: boolean;
  approvals?: ToolApproval[];
  usage?: import("@cocraft/protocol").ContextUsage;
  kind: "assistant";
  id: string;
  runId: string;
  steps: AgentStep[];
  state: ReplyState;
  error?: string;
  supplements?: (RunSupplement & { step?: number })[];
  lastSeq: number;
  stopping?: boolean;
  /** Epoch ms of run start and end, from events or stored message times. */
  startedAt?: number;
  finishedAt?: number;
}

export type Turn = UserTurn | AssistantTurn;

const newStep = (): AgentStep => ({ blocks: [], thinking: "", textOpen: false, done: false });

export function emptyReply(runId: string): AssistantTurn {
  return {
    kind: "assistant",
    id: "reply-" + runId,
    runId,
    steps: [],
    state: "waiting",
    lastSeq: 0,
  };
}

export function isLive(turn: AssistantTurn): boolean {
  return turn.state === "waiting" || turn.state === "streaming";
}

export function replyText(turn: AssistantTurn): string {
  return turn.steps
    .flatMap((step) => step.blocks)
    .flatMap((block) => (block.kind === "text" ? [block.text.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
}

function updateTool(step: AgentStep, id: string, patch: Partial<ToolStep>): AgentStep {
  return {
    ...step,
    blocks: step.blocks.map((block) =>
      block.kind === "tool" && block.tool.id === id
        ? { kind: "tool", tool: { ...block.tool, ...patch } }
        : block,
    ),
  };
}

export function enqueueSupplement(turn: AssistantTurn, input: RunSupplement): AssistantTurn {
  const inputs = turn.supplements ?? [];
  return inputs.some((item) => item.id === input.id)
    ? turn
    : { ...turn, supplements: [...inputs, input] };
}

/** Fold Pi's ordered events. Older streams without step markers use the same blocks. */
export function applyEvent(turn: AssistantTurn, event: RunEvent): AssistantTurn {
  if (event.seq <= turn.lastSeq) return turn;
  const next = { ...turn, lastSeq: event.seq };
  if (event.type === "input.queued") return enqueueSupplement(next, event.data);
  if (event.type === "input.applied")
    return {
      ...next,
      supplements: turn.supplements?.map((input) =>
        input.id === event.data.id ? { ...input, step: Math.max(0, turn.steps.length - 1) } : input,
      ),
    };
  if (event.type === "tool.preparing")
    return { ...next, state: "streaming", preparing: event.data };
  if (
    [
      "message.completed",
      "tool.started",
      "step.started",
      "step.completed",
      "run.completed",
    ].includes(event.type)
  )
    next.preparing = undefined;
  if (event.type === "approval.requested")
    return { ...next, approvals: [...(turn.approvals ?? []), event.data] };
  if (event.type === "approval.resolved")
    return {
      ...next,
      approvals: turn.approvals?.filter((a) => a.approvalId !== event.data.approvalId),
    };
  if (event.type === "goal.advanced") return { ...next, goalNext: event.data.next };
  if (event.type === "run.completed") {
    next.approvals = [];
    next.goalPaused = event.data.error?.code === "goal_paused";
  }
  if (event.type === "tool.started") next.goalNext = undefined;
  if (event.type === "context.updated") return { ...next, usage: event.data };
  if (event.type === "run.started") return { ...next, startedAt: Date.parse(event.createdAt) };
  if (event.type === "step.started") return { ...next, steps: [...turn.steps, newStep()] };

  const current = turn.steps.at(-1);
  if (!current && event.type === "run.completed") {
    return {
      ...next,
      stopping: false,
      finishedAt: Date.parse(event.createdAt),
      state: finalState(event.data.status),
      error: event.data.error
        ? errorMessage(event.data.error.code, event.data.error.message)
        : undefined,
    };
  }
  const step = { ...(current ?? newStep()) };
  const at = Date.parse(event.createdAt);
  const endThinking = () => {
    if (step.thinkingStartedAt !== undefined && step.thinkingMs === undefined) {
      step.thinkingMs = Math.max(0, at - step.thinkingStartedAt);
    }
  };

  switch (event.type) {
    case "thinking.delta":
      next.state = "streaming";
      step.thinking += event.data.text;
      step.thinkingStartedAt ??= at;
      break;
    case "message.delta": {
      next.state = "streaming";
      endThinking();
      const last = step.blocks.at(-1);
      step.blocks =
        step.textOpen && last?.kind === "text"
          ? [...step.blocks.slice(0, -1), { kind: "text", text: last.text + event.data.text }]
          : [...step.blocks, { kind: "text", text: event.data.text }];
      step.textOpen = true;
      break;
    }
    case "message.completed":
      next.tokens = (turn.tokens ?? 0) + tokenCount(event.data.usage);
      next.requests = (turn.requests ?? 0) + 1;
      endThinking();
      // A verified final response supersedes the streamed draft, including a withdrawn claim.
      if (
        event.data.stopReason === "stop" &&
        !event.data.toolCalls.length &&
        step.blocks.every((b) => b.kind === "text")
      )
        step.blocks = event.data.text.trim() ? [{ kind: "text", text: event.data.text }] : [];
      else if (
        event.data.text.trim() &&
        !step.blocks.some((b) => b.kind === "text" && b.text.trim())
      )
        step.blocks = [...step.blocks, { kind: "text", text: event.data.text }];
      step.textOpen = false;
      break;
    case "tool.started":
      next.state = "streaming";
      endThinking();
      step.textOpen = false;
      step.blocks = [
        ...step.blocks,
        {
          kind: "tool",
          tool: {
            id: event.data.toolCallId,
            name: event.data.toolName,
            args: event.data.arguments,
            done: false,
          },
        },
      ];
      break;
    case "tool.updated":
      step.blocks = updateTool(step, event.data.toolCallId, { result: event.data.text }).blocks;
      break;
    case "tool.completed":
      step.blocks = updateTool(step, event.data.toolCallId, {
        result: event.data.text,
        isError: event.data.isError,
        durationMs: event.data.durationMs,
        done: true,
      }).blocks;
      break;
    case "step.completed":
      endThinking();
      step.textOpen = false;
      step.done = true;
      break;
    case "run.completed":
      endThinking();
      step.textOpen = false;
      step.done = true;
      next.stopping = false;
      next.finishedAt = at;
      if (event.data.error?.code === "tool_error" && hasFinalReply(turn)) {
        next.state = "succeeded";
        next.error = undefined;
        break;
      }
      next.state = finalState(event.data.status);
      next.error = event.data.error
        ? errorMessage(event.data.error.code, event.data.error.message)
        : undefined;
      break;
  }
  return { ...next, steps: [...turn.steps.slice(0, -1), step] };
}

function finalState(status: "running" | "succeeded" | "failed" | "cancelled"): ReplyState {
  return status === "running" ? "streaming" : status;
}

// Legacy tool_error can accompany a complete answer. Require text after the last tool.
export function hasFinalReply(turn: AssistantTurn) {
  const last = turn.steps.at(-1)?.blocks.at(-1);
  return last?.kind === "text" && !!last.text.trim();
}

export function errorMessage(code: string, message: string): string {
  switch (code) {
    case "model_error":
      return `模型请求失败：${message}`;
    case "goal_paused":
      return message;
    case "tool_error":
      return "本次未收到最终回复。";
    case "interrupted":
      return "服务在生成过程中重启，这次回复被中断。";
    default:
      return "生成过程中出现内部错误。";
  }
}

/** Each stored assistant message begins one Pi model step. Tool results attach by ID. */
export function turnsFromMessages(
  messages: SessionMessage[],
  pending: { runId: string; input: RunSupplement }[] = [],
): Turn[] {
  const turns: Turn[] = [];
  const replies = new Map<string, AssistantTurn>();
  const asked = new Map<string, number>();
  for (const message of messages) {
    if (message.role === "user" && !message.supplementId) {
      asked.set(message.runId, Date.parse(message.createdAt));
      turns.push({
        kind: "user",
        id: message.id,
        runId: message.runId,
        text: message.text,
        skillIds: message.skillIds ?? (message.skillId ? [message.skillId] : []),
        goal: message.goal,
        planMode: message.planMode,
        executePlanId: message.executePlanId,
        checkpointRunId: message.checkpointRunId,
      });
      continue;
    }
    let reply = replies.get(message.runId);
    if (!reply) {
      reply = {
        ...emptyReply(message.runId),
        state: "succeeded",
        startedAt: asked.get(message.runId) ?? Date.parse(message.createdAt),
      };
      replies.set(message.runId, reply);
      turns.push(reply);
    }
    if (message.role === "user") {
      (reply.supplements ??= []).push({
        id: message.supplementId!,
        text: message.text,
        step: reply.steps.length,
      });
      continue;
    }
    reply.finishedAt = Date.parse(message.createdAt);
    if (message.role === "assistant") {
      reply.tokens = (reply.tokens ?? 0) + (message.tokens ?? 0);
      reply.requests = (reply.requests ?? 0) + 1;
      const step = { ...newStep(), done: true, thinking: message.thinking };
      if (message.text) step.blocks.push({ kind: "text", text: message.text });
      for (const call of message.toolCalls) {
        step.blocks.push({
          kind: "tool",
          tool: { id: call.id, name: call.name, args: call.arguments, done: false },
        });
      }
      reply.steps.push(step);
      if (message.stopReason === "length") {
        reply.state = "failed";
        reply.error = message.text.trim()
          ? "达到输出上限，回答已截断。"
          : "思考已用完输出额度，未生成正文。请重试。";
      } else if (message.stopReason === "error") {
        reply.state = "failed";
        reply.error = "模型请求失败。";
      } else if (message.stopReason === "aborted") {
        reply.state = "cancelled";
      }
    } else {
      reply.steps = reply.steps.map((step) =>
        updateTool(step, message.toolCallId, {
          result: message.text,
          isError: message.isError,
          done: true,
        }),
      );
    }
  }
  for (const { runId, input } of pending) {
    let reply = replies.get(runId);
    if (!reply) {
      const at = turns.findIndex((t) => t.kind === "user" && t.runId === runId);
      if (at < 0) continue;
      reply = { ...emptyReply(runId), state: "cancelled", startedAt: asked.get(runId) };
      replies.set(runId, reply);
      turns.splice(at + 1, 0, reply);
    }
    if (!reply.supplements?.some((item) => item.id === input.id))
      (reply.supplements ??= []).push(input);
  }
  return turns;
}

/* ---------- Attachments ---------- */

export type Attachment = { name: string } & ({ content: string } | { fileId: string });

const ATTACHMENT =
  /\n*<attachment name="([^"]*)">\n([\s\S]*?)\n<\/attachment>|\n*<(?:session-file|office-file) id="([a-f0-9]{32})">([^<]*)<\/(?:session-file|office-file)>/g;

export function composeInput(text: string, attachments: Attachment[]): string {
  const files = attachments.map((file) => {
    if ("fileId" in file) {
      const name = file.name
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return `<session-file id="${file.fileId}">${name}</session-file>`;
    }
    return `<attachment name="${file.name.replaceAll('"', "'")}">\n${file.content}\n</attachment>`;
  });
  return [text.trim(), ...files].filter(Boolean).join("\n\n");
}

export function splitInput(input: string): { text: string; files: Attachment[] } {
  const files: Attachment[] = [];
  const text = input.replace(
    ATTACHMENT,
    (_match, name: string, content: string, id?: string, encoded?: string) => {
      if (id && encoded !== undefined) {
        files.push({
          fileId: id,
          name: encoded.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
        });
      } else {
        files.push({ name, content });
      }
      return "";
    },
  );
  return { text: text.trim(), files };
}
