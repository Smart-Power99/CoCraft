import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { and, inArray, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { HarnessError } from "@cocraft/harness";
import type { Workspace } from "@cocraft/protocol";
import type { Database } from "./db/store.ts";
import { projects, sessions, officeFiles, runs } from "./db/schema.ts";
import { SessionFiles } from "./session-files.ts";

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
        body: Type.Object({
          from: id,
          to: id,
          create: Type.Optional(Type.Boolean()),
          images: Type.Optional(
            Type.Array(
              Type.Object({
                ref: Type.String({ minLength: 1, maxLength: 180 }),
                id: Type.String({ pattern: "^[a-f0-9]{32}$" }),
              }),
              { maxItems: 64 },
            ),
          ),
          fileId: Type.String({ pattern: "^[a-f0-9]{32}$" }),
        }),
      },
    },
    async (req) => {
      const from = req.body.from.toLowerCase(),
        to = req.body.to.toLowerCase(),
        fileId = req.body.fileId;
      const scope = member(req.account!.id, req.params.id);
      if (!files || from === to) throw missing();
      return db.transaction(async (tx) => {
        const ownerId = req.account!.id,
          projectId = req.params.id;
        const [projectRow] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(owned(ownerId, projectId))
          .for("share");
        if (!projectRow) throw missing();
        let created = false;
        if (req.body.create) {
          const [row] = await tx
            .insert(sessions)
            .values({ id: to, ownerId, projectId })
            .onConflictDoNothing()
            .returning({ id: sessions.id });
          created = !!row;
        }
        const rows = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(scope, inArray(sessions.id, [from, to])))
          .orderBy(sessions.id)
          .for("update");
        if (rows.length !== 2) throw missing();
        const scoped = new SessionFiles(tx);
        if (
          req.body.create &&
          !created &&
          !(await scoped.list(to)).some(
            (f) => f.source?.sessionId === from && f.source.fileId === fileId,
          )
        )
          throw conflict();
        const copied = await scoped.copy(from, to, fileId, req.body.images ?? []);
        if (created)
          await tx
            .update(sessions)
            .set({ title: copied.name.slice(0, 80) })
            .where(eq(sessions.id, to));
        return copied;
      });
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
      .select({
        sessionId: sessions.id,
        name: officeFiles.name,
        id: officeFiles.id,
        parentId: officeFiles.parentId,
      })
      .from(officeFiles)
      .innerJoin(sessions, eq(sessions.id, officeFiles.sessionId))
      .where(scope)
      .orderBy(desc(officeFiles.createdAt))
      .limit(200);
    const rows = await db
      .select({
        runId: runs.id,
        sessionId: runs.sessionId,
        snapshot: runs.checkpoint,
        outcomes: runs.outcomes,
        artifacts: runs.artifacts,
        status: runs.status,
      })
      .from(runs)
      .innerJoin(sessions, eq(sessions.id, runs.sessionId))
      .where(
        and(
          scope,
          ne(runs.status, "running"),
          sql`${runs.checkpoint} is not null and not exists (select 1 from runs child where child.parent_run_id = ${runs.id})`,
        ),
      )
      .orderBy(desc(runs.createdAt));
    const checkpoints: Workspace["checkpoints"] = [];
    for (const { runId, sessionId, snapshot, artifacts, status, outcomes } of rows) {
      const uncertain = [
        ...new Set(
          Object.values(outcomes)
            .filter((o) => o.state === "unknown")
            .map((o) => o.task || o.tool),
        ),
      ];
      const remaining = snapshot?.tasks.filter((t) => t.status !== "done").map((t) => t.title);
      if (snapshot && remaining?.length)
        checkpoints.push({
          runId,
          sessionId,
          goal: snapshot.goal,
          remaining,
          ...(uncertain.length ? { uncertain } : {}),
          ...(artifacts.length ? { files: artifacts.map((f) => f.name) } : {}),
          ...(status === "succeeded" ? {} : { recoveryStatus: status }),
        });
    }
    return { ...info, sessions: chats, files: assets, checkpoints };
  });
}
