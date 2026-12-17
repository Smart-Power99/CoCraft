import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { and, inArray, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { HarnessError, lastCheckpoint } from "@cocraft/harness";
import type { Workspace } from "@cocraft/protocol";
import type { Database } from "./db/store.ts";
import { projects, sessions, officeFiles, sessionMessages as messages, runs } from "./db/schema.ts";
import type { SessionFiles } from "./session-files.ts";

const id = Type.String({ format: "uuid" });
const name = Type.String({ minLength: 1, maxLength: 80, pattern: "\\S" });
const params = Type.Object({ id });
const fields = {
  id: projects.id,
  name: projects.name,
  revision: projects.revision,
  notes: projects.notes,
  autoNotes: projects.autoNotes,
  autoEnabled: projects.autoEnabled,
};
const missing = () => new HarnessError("project_not_found", "找不到这个项目或项目资料。");
const conflict = () =>
  new HarnessError("project_conflict", "项目已更新或对话已加入其他项目，请重新打开。");

export function registerProjects(app: FastifyInstance, db: Database, files?: SessionFiles) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const owned = (owner: string, p: string) => and(eq(projects.id, p), eq(projects.ownerId, owner));
  const member = (owner: string, p: string) =>
    and(eq(sessions.ownerId, owner), eq(sessions.projectId, p));
  async function project(owner: string, p: string) {
    const [row] = await db.select(fields).from(projects).where(owned(owner, p));
    if (!row) throw missing();
    return row;
  }
  api.get("/projects", async (req) =>
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.ownerId, req.account!.id))
      .orderBy(desc(projects.createdAt)),
  );
  api.post("/projects", { schema: { body: Type.Object({ name }) } }, async (req) => {
    const [row] = await db
      .insert(projects)
      .values({ name: req.body.name.trim(), ownerId: req.account!.id })
      .returning(fields);
    return row!;
  });
  api.patch("/projects/:id", { schema: { params, body: Type.Object({ name }) } }, async (req) => {
    const [row] = await db
      .update(projects)
      .set({ name: req.body.name.trim(), revision: sql`${projects.revision}+1` })
      .where(owned(req.account!.id, req.params.id))
      .returning({ id: projects.id, name: projects.name });
    if (!row) throw missing();
    return row;
  });
  api.delete("/projects/:id", { schema: { params } }, async (req, reply) => {
    // sessions.project_id uses ON DELETE SET NULL. Files remain attached to their chats.
    const [row] = await db
      .delete(projects)
      .where(owned(req.account!.id, req.params.id))
      .returning({ id: projects.id });
    if (!row) throw missing();
    return reply.code(204).send();
  });
  api.put(
    "/projects/:id",
    {
      schema: {
        params,
        body: Type.Object({
          name,
          notes: Type.String({ maxLength: 24000 }),
          autoEnabled: Type.Optional(Type.Boolean()),
          clearAuto: Type.Optional(Type.Boolean()),
          revision: Type.Integer({ minimum: 0 }),
        }),
      },
    },
    async (req) => {
      const { name, notes, revision } = req.body;
      const [row] = await db
        .update(projects)
        .set({
          name: name.trim(),
          notes,
          autoEnabled: req.body.autoEnabled,
          ...(req.body.clearAuto ? { autoNotes: [] } : {}),
          revision: revision + 1,
        })
        .where(and(owned(req.account!.id, req.params.id), eq(projects.revision, revision)))
        .returning(fields);
      if (!row) throw conflict();
      return row;
    },
  );
  api.post(
    "/projects/:id/sessions",
    { schema: { params, body: Type.Object({ sessionId: Type.Optional(id) }) } },
    async (req) => {
      const ownerId = req.account!.id,
        projectId = req.params.id;
      await project(ownerId, projectId);
      const [row] = req.body.sessionId
        ? await db
            .update(sessions)
            .set({ projectId })
            .where(
              and(
                eq(sessions.id, req.body.sessionId),
                eq(sessions.ownerId, ownerId),
                isNull(sessions.projectId),
              ),
            )
            .returning({ id: sessions.id })
        : await db.insert(sessions).values({ ownerId, projectId }).returning({ id: sessions.id });
      if (!row) throw conflict();
      return row;
    },
  );
  api.post(
    "/projects/:id/copy",
    {
      schema: {
        params,
        body: Type.Object({ from: id, to: id, fileId: Type.String({ pattern: "^[a-f0-9]{32}$" }) }),
      },
    },
    async (req) => {
      const { from, to, fileId } = req.body;
      const scope = member(req.account!.id, req.params.id);
      if (!files || from === to) throw missing();
      const rows = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(scope, inArray(sessions.id, [from, to])));
      if (rows.length !== 2) throw missing();
      return files.copy(from, to, fileId);
    },
  );
  api.get("/projects/:id", { schema: { params } }, async (req): Promise<Workspace> => {
    const owner = req.account!.id,
      p = req.params.id,
      scope = member(owner, p);
    const info = await project(owner, p);
    const chats = await db
      .select({ id: sessions.id, title: sessions.title })
      .from(sessions)
      .where(scope)
      .orderBy(desc(sessions.createdAt));
    const assets = await db
      .select({ sessionId: sessions.id, name: officeFiles.name, id: officeFiles.id })
      .from(officeFiles)
      .innerJoin(sessions, eq(sessions.id, officeFiles.sessionId))
      .where(scope)
      .orderBy(desc(officeFiles.createdAt))
      .limit(200);
    const rows = await db
      .select({
        id: messages.id,
        sessionId: messages.sessionId,
        runId: messages.runId,
        message: messages.message,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .innerJoin(sessions, eq(sessions.id, messages.sessionId))
      .innerJoin(runs, eq(runs.id, messages.runId))
      .where(
        and(
          scope,
          ne(runs.status, "running"),
          sql`${messages.message}->>'role' = 'toolResult' and ${messages.message}->>'toolName' = 'update_tasks' and ${messages.message}->>'isError'='false'`,
        ),
      )
      .orderBy(desc(messages.id))
      .limit(200);
    const seen = new Set<string>();
    const parents = rows.length
      ? await db
          .select({ id: sql<string>`${messages.message}->>'checkpointRunId'` })
          .from(messages)
          .where(
            and(
              inArray(
                messages.runId,
                rows.map((r) => r.runId),
              ),
              sql`${messages.message}->>'role'='user'`,
            ),
          )
      : [];
    const replaced = new Set(parents.map((r) => r.id));
    const checkpoints: Workspace["checkpoints"] = [];
    for (const row of rows) {
      if (seen.has(row.runId) || replaced.has(row.runId)) continue;
      seen.add(row.runId);
      const snapshot = lastCheckpoint([{ ...row, id: String(row.id) }], row.runId);
      if (snapshot)
        checkpoints.push({
          runId: row.runId,
          sessionId: row.sessionId,
          goal: snapshot.goal,
          remaining: snapshot.tasks.filter((t) => t.status !== "done").map((t) => t.title),
        });
    }
    return { ...info, sessions: chats, files: assets, checkpoints };
  });
}
