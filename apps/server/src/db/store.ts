import {
  SessionBusyError,
  SessionNotFoundError,
  type HarnessStore,
  type StoredMessage,
} from "@cocraft/harness";
import type { Run, RunError, RunEvent, RunStatus, Session } from "@cocraft/protocol";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { and, asc, eq, gt, max } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.ts";
import { runEvents, runs, sessionMessages, sessions } from "./schema.ts";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

const UNIQUE_VIOLATION = "23505";

export class PostgresStore implements HarnessStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async createSession(input: { title?: string }): Promise<Session> {
    const [row] = await this.db
      .insert(sessions)
      .values({ title: input.title ?? null })
      .returning();
    return toSession(row!);
  }

  async getSession(sessionId: string): Promise<Session | null> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.id, sessionId));
    return row ? toSession(row) : null;
  }

  async createRun(input: { sessionId: string; model: string }): Promise<Run> {
    if (!(await this.getSession(input.sessionId))) throw new SessionNotFoundError(input.sessionId);
    try {
      const [row] = await this.db
        .insert(runs)
        .values({ sessionId: input.sessionId, model: input.model, status: "running" })
        .returning();
      return toRun(row!);
    } catch (error) {
      if (pgErrorCode(error) === UNIQUE_VIOLATION) throw new SessionBusyError(input.sessionId);
      throw error;
    }
  }

  async getRun(runId: string): Promise<Run | null> {
    const [row] = await this.db.select().from(runs).where(eq(runs.id, runId));
    return row ? toRun(row) : null;
  }

  async listMessages(sessionId: string): Promise<StoredMessage[]> {
    const rows = await this.db
      .select()
      .from(sessionMessages)
      .where(eq(sessionMessages.sessionId, sessionId))
      .orderBy(asc(sessionMessages.id));
    return rows.map((row) => ({
      id: String(row.id),
      runId: row.runId,
      message: row.message,
      createdAt: row.createdAt,
    }));
  }

  async appendMessage(input: {
    sessionId: string;
    runId: string;
    message: AgentMessage;
  }): Promise<void> {
    await this.db.insert(sessionMessages).values(input);
  }

  async appendEvent(event: RunEvent): Promise<void> {
    await this.db.insert(runEvents).values(toEventRow(event));
  }

  async listEvents(runId: string, afterSeq: number): Promise<RunEvent[]> {
    const rows = await this.db
      .select()
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
      .orderBy(asc(runEvents.seq));
    return rows.map(
      (row) =>
        ({
          runId: row.runId,
          seq: row.seq,
          type: row.type,
          data: row.data,
          createdAt: row.createdAt.toISOString(),
        }) as RunEvent,
    );
  }

  async completeRun(input: {
    runId: string;
    status: Exclude<RunStatus, "running">;
    error: RunError | null;
    event: RunEvent;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(runs)
        .set({ status: input.status, error: input.error, finishedAt: new Date() })
        .where(and(eq(runs.id, input.runId), eq(runs.status, "running")))
        .returning({ id: runs.id });
      if (updated.length === 0) throw new Error(`Run ${input.runId} is not running`);
      await tx.insert(runEvents).values(toEventRow(input.event));
    });
  }

  async failInterruptedRuns(): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const running = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(eq(runs.status, "running"))
        .for("update");
      const error: RunError = { code: "interrupted", message: "Server stopped during the run" };
      for (const { id } of running) {
        const [last] = await tx
          .select({ seq: max(runEvents.seq) })
          .from(runEvents)
          .where(eq(runEvents.runId, id));
        await tx
          .update(runs)
          .set({ status: "failed", error, finishedAt: new Date() })
          .where(eq(runs.id, id));
        await tx.insert(runEvents).values({
          runId: id,
          seq: (last?.seq ?? 0) + 1,
          type: "run.completed",
          data: { status: "failed", error },
        });
      }
      return running.map((row) => row.id);
    });
  }
}

function toSession(row: typeof sessions.$inferSelect): Session {
  return { id: row.id, title: row.title, createdAt: row.createdAt.toISOString() };
}

function toRun(row: typeof runs.$inferSelect): Run {
  return {
    id: row.id,
    sessionId: row.sessionId,
    status: row.status,
    model: row.model,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toEventRow(event: RunEvent): typeof runEvents.$inferInsert {
  return {
    runId: event.runId,
    seq: event.seq,
    type: event.type,
    data: event.data,
    createdAt: new Date(event.createdAt),
  };
}

function pgErrorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error || isRecord(current);) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
