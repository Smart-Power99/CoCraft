import {
  textOf,
  SessionBusyError,
  SessionNotFoundError,
  type HarnessStore,
  type RunCompletedEvent,
  type RunCompletion,
  type StoredMessage,
} from "@cocraft/harness";
import type { AccountMemory, Run, RunEvent, Session, SessionContext } from "@cocraft/protocol";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { and, asc, desc, eq, gt, isNull, max, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { consolidate } from "../project-memory.ts";
import * as schema from "./schema.ts";
import { runEvents, runs, sessionMessages, sessions } from "./schema.ts";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

const UNIQUE_VIOLATION = "23505";

export class PostgresStore implements HarnessStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async createSession(input: { title?: string }, ownerId?: string): Promise<Session> {
    const [row] = await this.db
      .insert(sessions)
      .values({ title: input.title ?? null, ownerId: ownerId ?? null })
      .returning();
    return toSession({ ...row!, updatedAt: row!.createdAt });
  }

  async getSession(sessionId: string): Promise<Session | null> {
    const [row] = await this.sessionQuery().where(eq(sessions.id, sessionId));
    return row ? toSession(row) : null;
  }

  /** Sessions ordered by their latest activity, newest first. */
  async listSessions(limit: number, ownerId?: string): Promise<Session[]> {
    const rows = await this.sessionQuery()
      .where(ownerId ? eq(sessions.ownerId, ownerId) : undefined)
      .orderBy(desc(sql`updated_at`), desc(sessions.id))
      .limit(limit);
    return rows.map(toSession);
  }

  async renameSession(sessionId: string, title: string): Promise<Session> {
    const [row] = await this.db
      .update(sessions)
      .set({ title })
      .where(eq(sessions.id, sessionId))
      .returning({ id: sessions.id });
    if (!row) throw new SessionNotFoundError(sessionId);
    return (await this.getSession(sessionId))!;
  }

  /** Name an untitled session; an existing title is kept. */
  async titleIfUntitled(sessionId: string, title: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ title })
      .where(and(eq(sessions.id, sessionId), isNull(sessions.title)));
  }

  /** Delete a session and its runs, events and messages. A running session cannot be deleted. */
  async deleteSession(sessionId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [session] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .for("update");
      if (!session) throw new SessionNotFoundError(sessionId);
      const owned = await tx
        .select({ id: runs.id, status: runs.status })
        .from(runs)
        .where(eq(runs.sessionId, sessionId))
        .for("update");
      if (owned.some((run) => run.status === "running")) throw new SessionBusyError(sessionId);
      for (const run of owned) await tx.delete(runEvents).where(eq(runEvents.runId, run.id));
      await tx.delete(sessionMessages).where(eq(sessionMessages.sessionId, sessionId));
      await tx.delete(runs).where(eq(runs.sessionId, sessionId));
      await tx.delete(sessions).where(eq(sessions.id, sessionId));
    });
  }

  private sessionQuery() {
    const latest = this.db
      .select({ sessionId: runs.sessionId, at: max(runs.createdAt).as("latest_run_at") })
      .from(runs)
      .groupBy(runs.sessionId)
      .as("latest");
    return this.db
      .select({
        id: sessions.id,
        title: sessions.title,
        projectId: sessions.projectId,
        projectName: schema.projects.name,
        createdAt: sessions.createdAt,
        updatedAt: sql<Date>`coalesce(${latest.at}, ${sessions.createdAt})`
          .mapWith(sessions.createdAt)
          .as("updated_at"),
      })
      .from(sessions)
      .leftJoin(
        schema.projects,
        and(
          eq(sessions.projectId, schema.projects.id),
          eq(sessions.ownerId, schema.projects.ownerId),
        ),
      )
      .leftJoin(latest, eq(latest.sessionId, sessions.id))
      .$dynamic();
  }

  async projectFor(ownerId: string, sessionId: string) {
    const p = schema.projects;
    const [row] = await this.db
      .select({
        id: p.id,
        name: p.name,
        notes: p.notes,
        autoNotes: p.autoNotes,
        autoEnabled: p.autoEnabled,
      })
      .from(sessions)
      .innerJoin(p, eq(p.id, sessions.projectId))
      .where(
        and(eq(sessions.ownerId, ownerId), eq(p.ownerId, ownerId), eq(sessions.id, sessionId)),
      );
    return row;
  }
  async accountMemory(accountId: string): Promise<AccountMemory> {
    const t = schema.accountMemories;
    const [row] = await this.db
      .select({ enabled: t.enabled, memory: t.memory, revision: t.revision })
      .from(t)
      .where(eq(t.accountId, accountId));
    return row ?? { enabled: false, memory: "", revision: 0 };
  }
  async saveAccountMemory(accountId: string, data: AccountMemory) {
    const t = schema.accountMemories;
    const next = { enabled: data.enabled, memory: data.memory.trim(), revision: data.revision + 1 };
    const [row] =
      data.revision === 0
        ? await this.db
            .insert(t)
            .values({ ...next, accountId })
            .onConflictDoNothing()
            .returning()
        : await this.db
            .update(t)
            .set(next)
            .where(and(eq(t.accountId, accountId), eq(t.revision, data.revision)))
            .returning();
    return row ? next : null;
  }

  async context(sessionId: string): Promise<SessionContext> {
    const [row] = await this.db
      .select()
      .from(schema.sessionContexts)
      .where(eq(schema.sessionContexts.sessionId, sessionId));
    if (!row) return { rules: "", memory: "", policy: "standard", revision: 0 };
    return { rules: row.rules, memory: row.memory, policy: row.policy, revision: row.revision };
  }
  async saveContext(sessionId: string, context: SessionContext) {
    const table = schema.sessionContexts;
    const next = { ...context, revision: context.revision + 1 };
    const [row] =
      context.revision === 0
        ? await this.db
            .insert(table)
            .values({ ...next, sessionId })
            .onConflictDoNothing()
            .returning()
        : await this.db
            .update(table)
            .set(next)
            .where(and(eq(table.sessionId, sessionId), eq(table.revision, context.revision)))
            .returning();
    return row ? next : null;
  }

  async ownsActiveRun(actorId: string, run: Run) {
    const [row] = await this.db
      .select({ id: runs.id })
      .from(runs)
      .innerJoin(sessions, eq(sessions.id, runs.sessionId))
      .where(
        and(
          eq(runs.id, run.id),
          eq(runs.status, "running"),
          eq(sessions.id, run.sessionId),
          eq(sessions.ownerId, actorId),
        ),
      );
    return !!row;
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
    return rows.map(projectEvent);
  }

  async completeRun(input: RunCompletion): Promise<RunCompletedEvent> {
    return this.db.transaction(async (tx) => {
      const [run] = await tx
        .select({ status: runs.status, sessionId: runs.sessionId })
        .from(runs)
        .where(eq(runs.id, input.runId))
        .for("update");
      if (!run) throw new Error(`Run ${input.runId} does not exist`);
      const last = await lastEvent(tx, input.runId);
      if (run.status === "running" && input.status === "succeeded") {
        const p = schema.projects,
          m = sessionMessages;
        const [row] = await tx
          .select({ id: p.id, notes: p.notes, auto: p.autoNotes, message: m.message })
          .from(sessions)
          .innerJoin(p, and(eq(sessions.projectId, p.id), eq(sessions.ownerId, p.ownerId)))
          .innerJoin(m, eq(m.sessionId, sessions.id))
          .where(
            and(
              eq(sessions.id, run.sessionId),
              eq(p.autoEnabled, true),
              eq(m.runId, input.runId),
              sql`${m.message}->>'role' = 'user'`,
            ),
          )
          .orderBy(asc(m.id))
          .limit(1)
          .for("update", { of: p });
        if (row?.message.role === "user") {
          const autoNotes = consolidate(row.auto, row.notes, textOf(row.message.content));
          if (autoNotes !== row.auto)
            await tx
              .update(p)
              .set({ autoNotes, revision: sql`${p.revision}+1` })
              .where(eq(p.id, row.id));
        }
      }
      if (run.status === "running") return writeCompletion(tx, input, last?.seq ?? 0);
      if (last?.type !== "run.completed")
        throw new Error(`Run ${input.runId} is missing its terminal event`);
      return projectEvent(last) as RunCompletedEvent;
    });
  }

  async runningRuns() {
    return (await this.db.select().from(runs).where(eq(runs.status, "running"))).map(toRun);
  }

  async failInterruptedRuns(keep: ReadonlySet<string> = new Set()): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      const running = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(eq(runs.status, "running"))
        .for("update");
      const stopped = running.filter((r) => !keep.has(r.id));
      for (const { id } of stopped) {
        const last = await lastEvent(tx, id);
        await writeCompletion(
          tx,
          {
            runId: id,
            status: "failed",
            error: { code: "interrupted", message: "Server stopped during the run" },
          },
          last?.seq ?? 0,
        );
      }
      return stopped.map((row) => row.id);
    });
  }
}

async function lastEvent(db: Database, runId: string) {
  const [last] = await db
    .select()
    .from(runEvents)
    .where(eq(runEvents.runId, runId))
    .orderBy(desc(runEvents.seq))
    .limit(1);
  return last;
}

/** Caller holds the run row lock. Derive the sequence from durable events, including unacknowledged writes. */
async function writeCompletion(
  db: Database,
  input: RunCompletion,
  lastSeq: number,
): Promise<RunCompletedEvent> {
  const finishedAt = new Date();
  const event: RunCompletedEvent = {
    runId: input.runId,
    seq: lastSeq + 1,
    type: "run.completed",
    data: { status: input.status, error: input.error },
    createdAt: finishedAt.toISOString(),
  };
  await db
    .update(runs)
    .set({ status: input.status, error: input.error, finishedAt })
    .where(eq(runs.id, input.runId));
  await db.insert(runEvents).values(toEventRow(event));
  return event;
}

function projectEvent(row: typeof runEvents.$inferSelect): RunEvent {
  return { ...row, createdAt: row.createdAt.toISOString() } as RunEvent;
}

function toSession(
  row: Omit<typeof sessions.$inferSelect, "ownerId"> & {
    updatedAt: Date;
    projectName?: string | null;
  },
): Session {
  return {
    id: row.id,
    title: row.title,
    ...(row.projectName ? { projectName: row.projectName } : {}),
    ...(row.projectId ? { projectId: row.projectId } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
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
