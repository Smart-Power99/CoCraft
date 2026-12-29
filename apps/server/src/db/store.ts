import {
  HarnessError,
  loadedSkillIds,
  textOf,
  SessionBusyError,
  SessionNotFoundError,
  type HarnessStore,
  type RunCompletedEvent,
  type RunCompletion,
  type StoredMessage,
} from "@cocraft/harness";
import { Checkpoint, sessionFileLimits } from "@cocraft/protocol";
import Value from "typebox/value";
import type { AccountMemory, Run, RunEvent, Session, SessionContext } from "@cocraft/protocol";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { inArray, and, asc, desc, eq, gt, isNull, max, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { FileReviewRequest, FileOpinion } from "@cocraft/protocol";
import { inspectOutputs, reviewMaterial, recordReview } from "../verification.ts";
import { trackAction } from "./actions.ts";
import { sessionTitle } from "../session-title.ts";
import { consolidate } from "../project-memory.ts";
import * as schema from "./schema.ts";
import {
  officeFiles,
  sessionContexts,
  runEvents,
  runs,
  sessionMessages,
  sessions,
} from "./schema.ts";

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
  async listSessions(limit: number, ownerId?: string, offset = 0): Promise<Session[]> {
    const rows = await this.sessionQuery()
      .where(
        and(
          ownerId ? eq(sessions.ownerId, ownerId) : undefined,
          sql`not exists (select 1 from room_members m where m.session_id = ${sessions.id})`,
        ),
      )
      .orderBy(desc(sql`updated_at`), desc(sessions.id))
      .limit(limit)
      .offset(offset);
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
      .select({
        sessionId: runs.sessionId,
        at: max(runs.createdAt).as("latest_run_at"),
        running: sql<boolean>`bool_or(${runs.status} = 'running')`.as("is_running"),
      })
      .from(runs)
      .groupBy(runs.sessionId)
      .as("latest");
    return this.db
      .select({
        id: sessions.id,
        title: sessions.title,
        // During the first run, show the topic without claiming the manual title field.
        opening: sql<AgentMessage | null>`case when ${sessions.title} is null then (
          select sm.message from session_messages sm where sm.session_id = ${sessions.id}
          and sm.message->>'role' = 'user' order by sm.id limit 1
        ) end`,
        projectId: sessions.projectId,
        projectName: schema.projects.name,
        running: latest.running,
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
  async agentRoster(accountId: string) {
    const t = schema.accountAgents;
    const [data] = await this.db
      .select({ agents: t.agents, revision: t.revision })
      .from(t)
      .where(eq(t.accountId, accountId));
    return data ?? { agents: [], revision: 0 };
  }
  async saveAgentRoster(accountId: string, data: import("@cocraft/protocol").AgentRoster) {
    const t = schema.accountAgents;
    const next = { agents: data.agents, revision: data.revision + 1 };
    const [saved] =
      data.revision === 0
        ? await this.db
            .insert(t)
            .values({ accountId, ...next })
            .onConflictDoNothing()
            .returning()
        : await this.db
            .update(t)
            .set(next)
            .where(and(eq(t.accountId, accountId), eq(t.revision, data.revision)))
            .returning();
    return saved ? next : null;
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

  track<T>(run: Run, tool: string, external: boolean, execute: () => Promise<T>) {
    return trackAction(this.db, run, tool, external, execute);
  }

  reviewMaterial(run: Run, request: FileReviewRequest, signal?: AbortSignal) {
    return reviewMaterial(this.db, run, request, signal);
  }
  recordReview(run: Run, request: FileReviewRequest, opinion: FileOpinion) {
    return recordReview(this.db, run, request, opinion);
  }
  async inspectOutputs(run: Run, criteria: Checkpoint["criteria"], signal?: AbortSignal) {
    return inspectOutputs(this.db, run, criteria, signal);
  }

  async verifyOutputs(run: Run) {
    // One consistent database snapshot. Never load artifact bytes into the model context.
    const [result] = await this.db
      .select({
        valid: sql<boolean>`not exists (
      select 1 from jsonb_array_elements(${runs.artifacts}) ref
      where not exists (select 1 from office_files f where f.session_id=${runs.sessionId}
        and f.id=ref->>'id' and f.name=ref->>'name' and encode(sha256(f.bytes),'hex')=ref->>'digest')
    )`,
      })
      .from(runs)
      .where(and(eq(runs.id, run.id), eq(runs.sessionId, run.sessionId)));
    return result?.valid === true;
  }

  async progress(id: string, includeComplete = false) {
    const [row] = await this.db.select().from(runs).where(eq(runs.id, id));
    if (
      row &&
      Value.Check(Checkpoint, row.checkpoint) &&
      (includeComplete || row.checkpoint.tasks.some((t) => t.status !== "done"))
    )
      return {
        ...row.checkpoint,
        outcomes: Object.values(row.outcomes),
        files: row.artifacts.map(({ id, name }) => ({ id, name })),
      };
  }

  async createRun(input: Parameters<HarnessStore["createRun"]>[0]): Promise<Run> {
    if (!(await this.getSession(input.sessionId))) throw new SessionNotFoundError(input.sessionId);
    try {
      return await this.db.transaction(async (tx) => {
        const { sessionId, model, recovery } = input;
        const parent = recovery ? await claimCheckpoint(tx, sessionId, recovery) : undefined;
        const [row] = await tx
          .insert(runs)
          .values({
            sessionId,
            model,
            status: "running",
            parentRunId: parent?.id,
            checkpoint: parent?.checkpoint,
            artifacts: parent?.artifacts,
            outcomes: parent?.outcomes,
          })
          .returning();
        return toRun(row!);
      });
    } catch (error) {
      if (pgErrorCode(error) === UNIQUE_VIOLATION) throw new SessionBusyError(input.sessionId);
      throw error;
    }
  }

  async getRun(runId: string): Promise<Run | null> {
    const [row] = await this.db.select().from(runs).where(eq(runs.id, runId));
    return row ? toRun(row) : null;
  }

  async recentRequests(sessionId: string, limit: number) {
    const rows = await this.db
      .select({ message: sessionMessages.message, runId: sessionMessages.runId })
      .from(sessionMessages)
      .where(
        and(
          eq(sessionMessages.sessionId, sessionId),
          sql`${sessionMessages.message}->>'role'='user' AND ${sessionMessages.message}->>'supplementId' IS NULL`,
        ),
      )
      .orderBy(desc(sessionMessages.id))
      .limit(limit);
    if (!rows.length) return [];
    const loaded = await this.db
      .select({ run: sessionMessages.runId, message: sessionMessages.message })
      .from(sessionMessages)
      .where(
        and(
          eq(sessionMessages.sessionId, sessionId),
          inArray(
            sessionMessages.runId,
            rows.map((row) => row.runId),
          ),
          sql`${sessionMessages.message}->>'role'='toolResult' AND ${sessionMessages.message}->>'toolName'='load_skill'`,
        ),
      )
      .orderBy(desc(sessionMessages.id))
      .limit(32);
    const used = new Map<string, string[]>();
    for (const { run, message } of loaded) {
      const skill = loadedSkillIds(message);
      if (skill.length) used.set(run, [...new Set([...(used.get(run) ?? []), ...skill])]);
    }
    return rows.flatMap((row) => {
      const message = row.message as StoredMessage["message"];
      return message.role === "user"
        ? [
            {
              runId: row.runId,
              text: textOf(message.content),
              isolated: Boolean(
                message.planMode ||
                message.advanceGoal ||
                message.checkpointRunId ||
                message.executePlanId,
              ),
              skills:
                message.skillIds ??
                (message.skillId ? [message.skillId] : (used.get(row.runId) ?? [])),
            },
          ]
        : [];
    });
  }

  // Read only receipts, never the full delta stream, to recover undelivered text after a stop.
  async queuedInputs(sessionId: string) {
    const rows = await this.db
      .select({ runId: runEvents.runId, data: runEvents.data })
      .from(runEvents)
      .innerJoin(runs, eq(runs.id, runEvents.runId))
      .where(and(eq(runs.sessionId, sessionId), eq(runEvents.type, "input.queued")))
      .orderBy(asc(runEvents.runId), asc(runEvents.seq));
    return rows.map((row) => ({
      runId: row.runId,
      input: row.data as import("@cocraft/protocol").RunSupplement,
    }));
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
    const m = input.message;
    if (m.role !== "toolResult" || m.toolName !== "update_tasks" || m.isError) {
      await this.db.insert(sessionMessages).values(input);
      return;
    }
    const snapshot: unknown = JSON.parse(textOf(m.content));
    if (!Value.Check(Checkpoint, snapshot)) throw new Error("任务清单格式无效");
    await this.db.transaction(async (tx) => {
      await tx.insert(sessionMessages).values(input);
      const [current] = await tx
        .select({ previous: runs.checkpoint })
        .from(runs)
        .where(eq(runs.id, input.runId))
        .for("update");
      const previous = current?.previous;
      await tx
        .update(runs)
        .set({
          checkpoint: { ...snapshot, agreements: snapshot.agreements ?? previous?.agreements },
        })
        .where(eq(runs.id, input.runId));
    });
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
        const [opening] = await tx
          .select({ message: m.message })
          .from(sessions)
          .innerJoin(m, eq(m.sessionId, sessions.id))
          .where(
            and(
              eq(sessions.id, run.sessionId),
              isNull(sessions.title),
              sql`${m.message}->>'role' = 'user'`,
            ),
          )
          .orderBy(asc(m.id))
          .limit(1);
        if (opening?.message.role === "user") {
          const [lastReply] = await tx
            .select({ message: m.message })
            .from(m)
            .where(
              and(
                eq(m.sessionId, run.sessionId),
                eq(m.runId, input.runId),
                sql`${m.message}->>'role' = 'assistant'`,
              ),
            )
            .orderBy(desc(m.id))
            .limit(1);
          const answer =
            lastReply?.message.role === "assistant" ? textOf(lastReply.message.content) : "";
          const title = sessionTitle(textOf(opening.message.content), answer);
          await tx
            .update(sessions)
            .set({ title })
            .where(and(eq(sessions.id, run.sessionId), isNull(sessions.title)));
        }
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
    opening?: AgentMessage | null;
    running?: boolean | null;
    projectName?: string | null;
  },
): Session {
  return {
    id: row.id,
    title:
      row.title ??
      (row.opening?.role === "user" ? sessionTitle(textOf(row.opening.content)) : null),
    ...(row.running ? { running: true } : {}),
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

// Lock the parent before checking its successor. Imports and admission commit together.
async function claimCheckpoint(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  sessionId: string,
  recovery: NonNullable<Parameters<HarnessStore["createRun"]>[0]["recovery"]>,
) {
  const unavailable = (message = "任务已被接手或不再可用。") =>
    new HarnessError("checkpoint_unavailable", message);
  const [source] = await tx.select().from(runs).where(eq(runs.id, recovery.parent)).for("update");
  if (
    !source?.checkpoint ||
    source.status === "running" ||
    !source.checkpoint.tasks.some((t) => t.status !== "done")
  )
    throw unavailable();
  const scope = await tx
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.ownerId, recovery.actor),
        inArray(sessions.id, [sessionId, source.sessionId]),
      ),
    )
    .orderBy(sessions.id)
    .for("update");
  const dest = scope.find((s) => s.id === sessionId);
  const origin = scope.find((s) => s.id === source.sessionId);
  if (
    !dest ||
    !origin ||
    (dest.id !== origin.id && (!dest.projectId || dest.projectId !== origin.projectId))
  )
    throw unavailable();
  if ((await tx.select({ id: runs.id }).from(runs).where(eq(runs.parentRunId, source.id))).length)
    throw unavailable();
  if (source.artifacts.length) {
    const [context] = await tx
      .select()
      .from(sessionContexts)
      .where(eq(sessionContexts.sessionId, sessionId))
      .for("update");
    const existing = await tx
      .select({ id: officeFiles.id, size: officeFiles.size })
      .from(officeFiles)
      .where(eq(officeFiles.sessionId, sessionId));
    let count = existing.length,
      size = existing.reduce((n, f) => n + f.size, 0);
    for (const ref of source.artifacts) {
      const match = and(
        eq(officeFiles.id, ref.id),
        eq(officeFiles.name, ref.name),
        sql`encode(sha256(${officeFiles.bytes}),'hex')=${ref.digest}`,
      );
      const [file] = await tx
        .select({ size: officeFiles.size })
        .from(officeFiles)
        .where(and(eq(officeFiles.sessionId, origin.id), match))
        .for("share");
      if (!file) throw unavailable("成果缺失或已变更，请核对原对话：" + ref.name);
      if (existing.some((f) => f.id === ref.id)) {
        if (
          !(
            await tx
              .select({ id: officeFiles.id })
              .from(officeFiles)
              .where(and(eq(officeFiles.sessionId, sessionId), match))
              .for("share")
          ).length
        )
          throw unavailable("目标对话的成果版本冲突：" + ref.name);
        continue;
      }
      if (context?.policy === "readonly") throw unavailable("只读对话无法导入任务成果。");
      size += file.size;
      if (++count > sessionFileLimits.maxFiles || size > sessionFileLimits.maxBytes)
        throw unavailable("对话附件空间不足。");
      // Copy in PostgreSQL so large artifacts never leave the database.
      await tx.execute(sql`insert into office_files (session_id,id,name,kind,size,bytes)
                select ${sessionId},id,name,kind,size,bytes from office_files
                where session_id=${origin.id} and id=${ref.id}`);
    }
  }

  return source;
}
