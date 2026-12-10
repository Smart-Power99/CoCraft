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
  RunError,
  RunEvent,
  RunEventData,
  RunEventType,
  RunStatus,
} from "@cocraft/protocol";
import type { ModelGateway } from "./model-gateway.ts";
import { isConversationMessage, textOf, toolCallsOf } from "./projection.ts";
import type { HarnessStore } from "./store.ts";

export interface RunManagerOptions {
  store: HarnessStore;
  gateway: ModelGateway;
  tools: AgentTool[];
  systemPrompt: string;
  onError?: (error: unknown, context: { runId: string }) => void;
}

export type RunEventListener = (event: RunEvent) => void;

type StopRequest = "cancel" | "shutdown";
type Outcome = { status: Exclude<RunStatus, "running">; error: RunError | null };

interface ActiveRun {
  agent: Agent;
  stop: StopRequest | null;
  done: Promise<void>;
}

/**
 * Owns the lifecycle of runs executed in this process. pi-agent-core is the only model/tool
 * loop; this class persists what the loop produces and turns it into ordered run events.
 */
export class RunManager {
  private readonly active = new Map<string, ActiveRun>();
  private readonly listeners = new Map<string, Set<RunEventListener>>();

  private readonly options: RunManagerOptions;

  constructor(options: RunManagerOptions) {
    this.options = options;
  }

  /** Create a run and start executing it in the background. */
  async startRun(input: CreateRunBody & { sessionId: string }): Promise<Run> {
    const { key, model, options } = this.options.gateway.resolve(input.model, input.options);
    const run = await this.options.store.createRun({ sessionId: input.sessionId, model: key });
    const agent = new Agent({
      initialState: {
        systemPrompt: this.options.systemPrompt,
        model,
        tools: this.options.tools,
        thinkingLevel: options.thinkingLevel,
      },
      streamFn: (model, context, streamOptions) =>
        this.options.gateway.streamFn(model, context, {
          ...streamOptions,
          maxTokens: options.maxTokens,
        }),
      sessionId: run.sessionId,
    });
    const active: ActiveRun = { agent, stop: null, done: Promise.resolve() };
    this.active.set(run.id, active);
    active.done = this.execute(run, active, input.input, options).finally(() => {
      this.active.delete(run.id);
      this.listeners.delete(run.id);
    });
    return run;
  }

  /** Request cancellation. Returns false when the run is not executing in this process. */
  cancel(runId: string): boolean {
    const active = this.active.get(runId);
    if (!active) return false;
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

  /** Resolves once the run has reached a terminal state (or immediately if not active). */
  async waitForRun(runId: string): Promise<void> {
    await this.active.get(runId)?.done;
  }

  /** Fail runs left running by a previous process. Call once at startup before serving. */
  async recoverInterruptedRuns(): Promise<string[]> {
    return this.options.store.failInterruptedRuns();
  }

  /** Abort every active run; they end as failed/interrupted. */
  async shutdown(): Promise<void> {
    for (const active of this.active.values()) {
      active.stop ??= "shutdown";
      active.agent.abort();
    }
    await Promise.allSettled([...this.active.values()].map((active) => active.done));
  }

  private async execute(
    run: Run,
    active: ActiveRun,
    input: string,
    options: ModelRunOptions,
  ): Promise<void> {
    const { store } = this.options;
    let lastSeq = 0;
    let agentEvents = Promise.resolve();
    let toolFailed = false;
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
      active.agent.state.messages = history.map((stored) => stored.message);
      active.agent.subscribe((event) => {
        // Parallel tool completions share this queue before allocating a sequence number.
        agentEvents = agentEvents.then(async () => {
          if (event.type === "tool_execution_end" && event.isError) toolFailed = true;
          await this.handleAgentEvent(run, event, emit);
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
        outcome = classifyOutcome(
          active.agent.state.messages.slice(history.length),
          active.stop,
          toolFailed,
        );
      }
    } catch (error) {
      await Promise.allSettled([agentEvents]);
      this.options.onError?.(error, { runId: run.id });
      outcome = {
        status: "failed",
        error: { code: "internal_error", message: "Run failed unexpectedly" },
      };
    }

    const final: RunEvent = {
      runId: run.id,
      seq: lastSeq + 1,
      type: "run.completed",
      data: { status: outcome.status, error: outcome.error },
      createdAt: new Date().toISOString(),
    };
    try {
      await store.completeRun({ runId: run.id, ...outcome, event: final });
      this.publish(final);
    } catch (error) {
      // The run stays "running" in storage; startup recovery marks it interrupted.
      this.options.onError?.(error, { runId: run.id });
    }
  }

  private async handleAgentEvent(
    run: Run,
    event: AgentEvent,
    emit: <T extends RunEventType>(type: T, data: RunEventData<T>) => Promise<void>,
  ): Promise<void> {
    switch (event.type) {
      case "message_update":
        if (event.assistantMessageEvent.type === "text_delta") {
          await emit("message.delta", { text: event.assistantMessageEvent.delta });
        }
        return;
      case "message_end": {
        const message = event.message;
        if (!isConversationMessage(message)) return;
        await this.options.store.appendMessage({
          sessionId: run.sessionId,
          runId: run.id,
          message,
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
      case "tool_execution_end":
        await emit("tool.completed", {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          text: textOf(event.result?.content),
          isError: event.isError,
        });
        return;
      default:
        return;
    }
  }

  private publish(event: RunEvent): void {
    for (const listener of this.listeners.get(event.runId) ?? []) listener(event);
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

function classifyOutcome(
  messages: readonly AgentMessage[],
  stop: StopRequest | null,
  toolFailed: boolean,
): Outcome {
  const last = [...messages].reverse().find((m): m is AssistantMessage => m.role === "assistant");
  if (!last) {
    return {
      status: "failed",
      error: { code: "internal_error", message: "Model produced no response" },
    };
  }
  if (last.stopReason === "aborted") return stoppedOutcome(stop ?? "cancel");
  if (last.stopReason === "error") {
    return {
      status: "failed",
      error: { code: "model_error", message: last.errorMessage ?? "Model request failed" },
    };
  }
  if (toolFailed) {
    return { status: "failed", error: { code: "tool_error", message: "A tool call failed" } };
  }
  return { status: "succeeded", error: null };
}
