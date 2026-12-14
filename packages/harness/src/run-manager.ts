import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  CreateRunBody,
  ModelRunOptions,
  Run,
  RunEvent,
  RunEventData,
  RunEventType,
  SkillId,
  ToolCallSummary,
} from "@cocraft/protocol";
import { RunServiceUnavailableError } from "./errors.ts";
import type { ModelGateway } from "./model-gateway.ts";
import { isConversationMessage, textOf, toolCallsOf } from "./projection.ts";
import { configuredSkillPrompt, resolveSkill, type Skill } from "./skills.ts";
import type { HarnessStore, RunCompletion } from "./store.ts";

export interface RunManagerOptions {
  store: HarnessStore;
  gateway: () => ModelGateway;
  tools: AgentTool[];
  resolveSkill?: (id: string) => Skill | undefined;
  toolsForRun?: (run: Run, acceptsImages: boolean, skillId?: string) => AgentTool[];
  systemPrompt: string;
  onError?: (error: unknown, context: { runId: string }) => void;
}

export type RunEventListener = (event: RunEvent) => void;

type StopRequest = "cancel" | "shutdown";
type Outcome = Omit<RunCompletion, "runId">;

interface ActiveRun {
  agent: Agent;
  stop: StopRequest | null;
  done: Promise<void>;
  settling: boolean;
}

/**
 * Owns the lifecycle of runs executed in this process. pi-agent-core is the only model/tool
 * loop; this class persists what the loop produces and turns it into ordered run events.
 */
export class RunManager {
  private readonly active = new Map<string, ActiveRun>();
  private readonly listeners = new Map<string, Set<RunEventListener>>();
  private readonly admissions = new Set<Promise<Run>>();
  private readonly pendingCompletions = new Map<string, RunCompletion>();
  private closing?: Promise<void>;

  private readonly options: RunManagerOptions;

  constructor(options: RunManagerOptions) {
    this.options = options;
  }

  /** Create a run and start executing it in the background. */
  async startRun(input: CreateRunBody & { sessionId: string }): Promise<Run> {
    if (this.closing) throw new RunServiceUnavailableError("Server is shutting down");

    const admission = this.admit(input);
    this.admissions.add(admission);
    try {
      return await admission;
    } finally {
      this.admissions.delete(admission);
    }
  }

  private async admit(input: CreateRunBody & { sessionId: string }): Promise<Run> {
    const skill =
      input.skillId && this.options.resolveSkill
        ? this.options.resolveSkill(input.skillId)
        : resolveSkill(input.skillId);
    if (input.skillId && !skill) throw new RunServiceUnavailableError("技能不可用");
    const gateway = this.options.gateway();
    const { key, model, options } = gateway.resolve(input.model, input.options);
    const previous = this.pendingCompletions.get(input.sessionId);
    if (previous && !(await this.persistCompletion(input.sessionId, previous))) {
      throw new RunServiceUnavailableError(
        "The previous run is waiting for its final state to be saved",
      );
    }

    const run = await this.options.store.createRun({ sessionId: input.sessionId, model: key });
    const agent = new Agent({
      initialState: {
        systemPrompt: configuredSkillPrompt(this.options.systemPrompt, skill),
        model,
        tools: [
          ...this.options.tools,
          ...(this.options.toolsForRun?.(run, model.input.includes("image"), input.skillId) ?? []),
        ].filter((tool) => !skill || skill.tools.includes(tool.name)),
        thinkingLevel: options.thinkingLevel,
      },
      streamFn: (model, context, streamOptions) =>
        gateway.streamFn(model, context, {
          ...streamOptions,
          maxTokens: options.maxTokens,
        }),
      sessionId: run.sessionId,
    });
    const active: ActiveRun = {
      agent,
      stop: this.closing ? "shutdown" : null,
      done: Promise.resolve(),
      settling: false,
    };
    this.active.set(run.id, active);
    active.done = this.execute(run, active, input.input, options, input.skillId).finally(() => {
      this.active.delete(run.id);
      this.listeners.delete(run.id);
    });
    return run;
  }

  /** Request cancellation. Returns false when the run is not executing in this process. */
  cancel(runId: string): boolean {
    const active = this.active.get(runId);
    if (!active || active.settling) return false;
    active.stop ??= "cancel";
    active.agent.abort();
    return true;
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }

  /** Listen to events of an active run as they are committed. No-op for inactive runs. */
  subscribe(runId: string, listener: RunEventListener): () => void {
    if (!this.active.has(runId)) return () => {};
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** Wait for local execution and its immediate terminal-write attempts. */
  async waitForRun(runId: string): Promise<void> {
    await this.active.get(runId)?.done;
  }

  /** Fail runs left running by a previous process. Call once at startup before serving. */
  async recoverInterruptedRuns(): Promise<string[]> {
    return this.options.store.failInterruptedRuns();
  }

  /** Stop admission, abort running work, and wait for requests already creating a run. */
  shutdown(): Promise<void> {
    return (this.closing ??= this.stopRuns());
  }

  private async stopRuns(): Promise<void> {
    for (const active of this.active.values()) {
      if (active.settling) continue;
      active.stop ??= "shutdown";
      active.agent.abort();
    }
    await Promise.allSettled(this.admissions);
    await Promise.allSettled([...this.active.values()].map((active) => active.done));
  }

  private async execute(
    run: Run,
    active: ActiveRun,
    input: string,
    options: ModelRunOptions,
    skillId: SkillId | undefined,
  ): Promise<void> {
    const { store } = this.options;
    let lastSeq = 0;
    let agentEvents = Promise.resolve();
    const emit = async <T extends RunEventType>(type: T, data: RunEventData<T>) => {
      const event = {
        runId: run.id,
        seq: lastSeq + 1,
        type,
        data,
        createdAt: new Date().toISOString(),
      } as RunEvent;
      await store.appendEvent(event);
      lastSeq = event.seq;
      this.publish(event);
    };

    let outcome: Outcome;
    try {
      await emit("run.started", {
        model: run.model,
        ...(Object.keys(options).length > 0 ? { options } : {}),
      });
      const history = await store.listMessages(run.sessionId);
      // Pi seeds the system prompt in the first message; retain it when restoring chat history.
      active.agent.state.messages = [
        ...active.agent.state.messages,
        ...history.map((stored) => stored.message),
      ];
      const historySize = active.agent.state.messages.length;
      active.agent.subscribe((event) => {
        // Parallel tool completions share this queue before allocating a sequence number.
        agentEvents = agentEvents.then(async () => {
          await this.handleAgentEvent(run, event, emit, skillId);
        });
        return agentEvents;
      });
      if (active.stop) {
        // Stopped before the loop started: abort() had nothing to abort yet.
        outcome = stoppedOutcome(active.stop);
      } else {
        await active.agent.prompt(input);
        // Pi can surface a listener rejection as an assistant error. Check the original queue.
        await agentEvents;
        outcome = classifyOutcome(active.agent.state.messages.slice(historySize), active.stop);
      }
    } catch (error) {
      await Promise.allSettled([agentEvents]);
      this.options.onError?.(error, { runId: run.id });
      outcome = {
        status: "failed",
        error: { code: "internal_error", message: "Run failed unexpectedly" },
      };
    }

    active.settling = true;
    const completion = { runId: run.id, ...outcome };
    this.pendingCompletions.set(run.sessionId, completion);
    for (const waitMs of [0, 25, 100]) {
      if (waitMs) await delay(waitMs);
      if (await this.persistCompletion(run.sessionId, completion)) break;
    }
  }

  private async persistCompletion(sessionId: string, completion: RunCompletion): Promise<boolean> {
    if (this.pendingCompletions.get(sessionId) !== completion) return true;
    try {
      const event = await this.options.store.completeRun(completion);
      if (this.pendingCompletions.get(sessionId) === completion) {
        this.pendingCompletions.delete(sessionId);
        this.publish(event);
      }
      return true;
    } catch (error) {
      this.options.onError?.(error, { runId: completion.runId });
      return false;
    }
  }

  private async handleAgentEvent(
    run: Run,
    event: AgentEvent,
    emit: <T extends RunEventType>(type: T, data: RunEventData<T>) => Promise<void>,
    skillId: SkillId | undefined,
  ): Promise<void> {
    switch (event.type) {
      case "turn_start":
        await emit("step.started", {});
        return;
      case "turn_end":
        await emit("step.completed", {});
        return;
      case "message_update":
        if (event.assistantMessageEvent.type === "text_delta") {
          await emit("message.delta", { text: event.assistantMessageEvent.delta });
        } else if (event.assistantMessageEvent.type === "thinking_delta") {
          await emit("thinking.delta", { text: event.assistantMessageEvent.delta });
        }
        return;
      case "message_end": {
        const message = event.message;
        if (!isConversationMessage(message)) return;
        await this.options.store.appendMessage({
          sessionId: run.sessionId,
          runId: run.id,
          message: message.role === "user" && skillId ? { ...message, skillId } : message,
        });
        if (message.role === "assistant") {
          await emit("message.completed", {
            text: textOf(message.content),
            toolCalls: toolCallsOf(message),
            stopReason: message.stopReason,
            usage: {
              input: message.usage.input,
              output: message.usage.output,
              cacheRead: message.usage.cacheRead,
              cacheWrite: message.usage.cacheWrite,
            },
          });
        }
        return;
      }
      case "tool_execution_start":
        await emit("tool.started", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          arguments: event.args,
        });
        return;
      case "tool_execution_update": {
        const text = textOf(event.partialResult?.content);
        if (text) await emit("tool.updated", { toolCallId: event.toolCallId, text });
        return;
      }
      case "tool_execution_end":
        await emit("tool.completed", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          text: textOf(event.result?.content),
          isError: event.isError,
          ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
        });
        return;
      default:
        return;
    }
  }

  private publish(event: RunEvent): void {
    const listeners = this.listeners.get(event.runId);
    for (const listener of listeners ?? []) {
      try {
        listener(event);
      } catch (error) {
        listeners?.delete(listener);
        this.options.onError?.(error, { runId: event.runId });
      }
    }
  }
}

function stoppedOutcome(stop: StopRequest): Outcome {
  return stop === "shutdown"
    ? {
        status: "failed",
        error: { code: "interrupted", message: "Server shut down during the run" },
      }
    : { status: "cancelled", error: null };
}

function classifyOutcome(messages: readonly AgentMessage[], stop: StopRequest | null): Outcome {
  if (stop) return stoppedOutcome(stop);
  const last = [...messages].reverse().find((m): m is AssistantMessage => m.role === "assistant");
  if (!last) {
    return {
      status: "failed",
      error: { code: "internal_error", message: "Model produced no response" },
    };
  }
  if (last.stopReason === "aborted") return stoppedOutcome("cancel");
  if (last.stopReason === "error") {
    return {
      status: "failed",
      error: { code: "model_error", message: last.errorMessage ?? "Model request failed" },
    };
  }
  if (hasUnresolvedToolFailure(messages)) {
    return { status: "failed", error: { code: "tool_error", message: "A tool call failed" } };
  }
  return { status: "succeeded", error: null };
}

const attachmentReadTools = new Set(["read_attachment", "view_attachment"]);
type ToolAttempt = ToolCallSummary & { step: number };

function hasUnresolvedToolFailure(messages: readonly AgentMessage[]) {
  const attempts = new Map<string, ToolAttempt>();
  const unresolved = new Map<string, ToolAttempt | undefined>();
  let step = 0;
  for (const message of messages) {
    if (message.role === "assistant") {
      step++;
      for (const call of toolCallsOf(message)) attempts.set(call.id, { ...call, step });
    }
    if (message.role !== "toolResult") continue;
    const attempt = attempts.get(message.toolCallId);
    if (message.isError) {
      unresolved.set(message.toolCallId, attempt);
      continue;
    }
    if (!attempt || !attachmentReadTools.has(attempt.name)) continue;
    const details: unknown = message.details;
    if (!details || typeof details !== "object" || !("attachment" in details)) continue;
    const file = details.attachment;
    if (
      !file ||
      typeof file !== "object" ||
      !("id" in file) ||
      typeof file.id !== "string" ||
      !("name" in file) ||
      typeof file.name !== "string"
    )
      continue;
    for (const [id, prior] of unresolved) {
      if (prior && isRecoveredAttachmentRead(prior, attempt, file.id, file.name)) {
        unresolved.delete(id);
      }
    }
  }
  return unresolved.size > 0;
}

function isRecoveredAttachmentRead(
  prior: ToolAttempt,
  retry: ToolAttempt,
  fileId: string,
  filename: string,
) {
  if (prior.step >= retry.step || prior.name !== retry.name) return false;
  if (!prior.arguments || typeof prior.arguments !== "object" || !("fileId" in prior.arguments))
    return false;
  if (!retry.arguments || typeof retry.arguments !== "object" || !("fileId" in retry.arguments))
    return false;
  const { fileId: priorReference, ...priorOptions } = prior.arguments;
  const retryOptions = { ...retry.arguments, fileId: undefined };
  const reference = typeof priorReference === "string" ? priorReference.trim() : "";
  const defaults =
    retry.name === "view_attachment" ? { page: 1 } : { page: 1, offset: 0, source: false };
  return (
    (reference === filename || reference.toLowerCase() === fileId) &&
    isDeepStrictEqual(
      { ...defaults, ...priorOptions, fileId: undefined },
      { ...defaults, ...retryOptions },
    )
  );
}
