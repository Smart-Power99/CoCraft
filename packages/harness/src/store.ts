import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  ActionOutcome,
  FileOpinion,
  FileReviewRequest,
  Checkpoint,
  Run,
  RunError,
  RunEvent,
  RunStatus,
  SkillId,
} from "@cocraft/protocol";

export interface StoredMessage {
  id: string;
  runId: string;
  message: AgentMessage & {
    supplementId?: string;
    goal?: string;
    advanceGoal?: boolean;
    goalTokenBudget?: number;
    skillId?: SkillId;
    skillIds?: SkillId[];
    planMode?: boolean;
    executePlanId?: string;
    checkpointRunId?: string;
  };
  createdAt: Date;
}

export interface RunCompletion {
  runId: string;
  status: Exclude<RunStatus, "running">;
  error: RunError | null;
}

export type RunCompletedEvent = Extract<RunEvent, { type: "run.completed" }>;

/**
 * Persistence port of the Harness. Implementations must make each method atomic and
 * raise SessionNotFoundError / SessionBusyError from createRun.
 */
export interface HarnessStore {
  /** Create a running run. At most one run per session may be running. */
  createRun(input: {
    sessionId: string;
    model: string;
    recovery?: { parent: string; actor: string };
  }): Promise<Run>;
  reviewMaterial(run: Run, request: FileReviewRequest, signal?: AbortSignal): Promise<string>;
  recordReview(run: Run, request: FileReviewRequest, opinion: FileOpinion): Promise<void>;
  inspectOutputs(
    run: Run,
    criteria: Checkpoint["criteria"],
    signal?: AbortSignal,
  ): Promise<NonNullable<Checkpoint["review"]>>;
  verifyOutputs(run: Run): Promise<boolean>;
  progress(
    id: string,
    includeComplete?: boolean,
  ): Promise<
    (Checkpoint & { outcomes: ActionOutcome[]; files: { id: string; name: string }[] }) | undefined
  >;
  getRun(runId: string): Promise<Run | null>;
  listMessages(sessionId: string): Promise<StoredMessage[]>;
  appendMessage(input: {
    sessionId: string;
    runId: string;
    message: StoredMessage["message"];
  }): Promise<void>;
  appendEvent(event: RunEvent): Promise<void>;
  listEvents(runId: string, afterSeq: number): Promise<RunEvent[]>;
  /** Commit the terminal state and its next event atomically, or return the already committed event. */
  completeRun(input: RunCompletion): Promise<RunCompletedEvent>;
  /**
   * Fail every run still marked running, each with a final `run.completed` event.
   * Only valid while no process is executing runs (single-instance startup).
   */
  runningRuns(): Promise<Run[]>;
  failInterruptedRuns(keep?: ReadonlySet<string>): Promise<string[]>;
}
