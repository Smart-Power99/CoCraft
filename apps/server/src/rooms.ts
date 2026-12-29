import type { FastifyInstance, FastifyReply } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Type from "typebox";
import { and, eq, desc, sql, isNotNull, isNull, getTableColumns } from "drizzle-orm";
import { isSessionImage, sessionFileMime } from "@cocraft/protocol";
import { rooms, members, items, accounts, sessions, officeFiles } from "./db/schema.ts";
import type { Database } from "./db/store.ts";
import { readFilePreview } from "./attachment-preview.ts";

const id = Type.String({ format: "uuid" }),
  params = Type.Object({ id }),
  item = Type.Object({ id, key: id });
const label = Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" });
const coordinate = Type.Integer({ minimum: -1000000, maximum: 1000000 });
const body = Type.String({ minLength: 1, maxLength: 100000, pattern: "\\S" });
const missing = (reply: FastifyReply) =>
  reply.code(404).send({ error: { message: "房间、邀请或内容不可用。" } });
const summary = {
  id: rooms.id,
  name: rooms.name,
  revision: rooms.revision,
  ownerId: rooms.ownerId,
};
const { bytes, ...metadata } = getTableColumns(items);

export function registerRooms(app: FastifyInstance, db: Database) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const membership = (uid: string) => and(eq(members.roomId, rooms.id), eq(members.accountId, uid));
  async function access(r: string, uid: string) {
    const [row] = await db
      .select({ ...summary, sessionId: members.sessionId })
      .from(rooms)
      .innerJoin(members, membership(uid))
      .where(eq(rooms.id, r));
    return row;
  }
  async function ownedFile(author: string, session: string, file: string) {
    return (
      await db
        .select({
          title: officeFiles.name,
          kind: officeFiles.kind,
          bytes: officeFiles.bytes,
        })
        .from(officeFiles)
        .innerJoin(sessions, eq(sessions.id, officeFiles.sessionId))
        .where(
          and(eq(sessions.ownerId, author), eq(sessions.id, session), eq(officeFiles.id, file)),
        )
    )[0];
  }
  const bump = (tx: Pick<Database, "update">, r: string) =>
    tx
      .update(rooms)
      .set({ revision: sql`${rooms.revision}+1` })
      .where(eq(rooms.id, r));
  api.get("/rooms", (req) =>
    db
      .select({ ...summary, sessionId: members.sessionId, sessionTitle: sessions.title })
      .from(rooms)
      .innerJoin(members, membership(req.account!.id))
      .leftJoin(
        sessions,
        and(eq(members.sessionId, sessions.id), eq(sessions.ownerId, req.account!.id)),
      )
      .orderBy(desc(rooms.createdAt)),
  );
  // One private AI thread per membership. Never include this key in the people list.
  api.post(
    "/rooms/:id/session",
    { schema: { params, body: Type.Object({ previous: Type.Optional(id) }) } },
    async (req, reply) => {
      const owner = req.account!.id;
      const where = and(eq(members.accountId, owner), eq(members.roomId, req.params.id));
      const session = await db.transaction(async (tx) => {
        const [member] = await tx.select().from(members).where(where).for("update");
        if (!member) return;
        if (member.sessionId) return member.sessionId;
        let key = req.body.previous;
        if (key) {
          const [owned] = await tx
            .select({ id: sessions.id })
            .from(sessions)
            .where(
              and(eq(sessions.id, key), eq(sessions.ownerId, owner), isNull(sessions.projectId)),
            )
            .for("update");
          if (!owned) return;
          const [bound] = await tx
            .select({ id: members.roomId })
            .from(members)
            .where(eq(members.sessionId, key));
          if (bound) return;
        } else {
          const [row] = await tx
            .insert(sessions)
            .values({ ownerId: owner })
            .returning({ id: sessions.id });
          key = row!.id;
        }
        await tx.update(members).set({ sessionId: key }).where(where);
        return key;
      });
      return session ? { id: session } : missing(reply);
    },
  );
  api.post("/rooms", { schema: { body: Type.Object({ name: label }) } }, (req) =>
    db.transaction(async (tx) => {
      const ownerId = req.account!.id;
      const [r] = await tx
        .insert(rooms)
        .values({ name: req.body.name.trim(), ownerId })
        .returning(summary);
      await tx.insert(members).values({ roomId: r!.id, accountId: ownerId });
      return r!;
    }),
  );
  api.post("/rooms/join", { schema: { body: Type.Object({ invite: id }) } }, async (req, reply) => {
    const r = await db.transaction(async (tx) => {
      const [room] = await tx
        .select(summary)
        .from(rooms)
        .where(eq(rooms.invite, req.body.invite))
        .for("update");
      if (!room) return;
      const added = await tx
        .insert(members)
        .values({ roomId: room.id, accountId: req.account!.id })
        .onConflictDoNothing()
        .returning();
      if (added.length) await bump(tx, room.id);
      return room;
    });
    return r ?? missing(reply);
  });
  api.post(
    "/rooms/:id/invite",
    { schema: { params, body: Type.Object({ rotate: Type.Boolean() }) } },
    async (req, reply) => {
      const where = and(eq(rooms.id, req.params.id), eq(rooms.ownerId, req.account!.id)),
        fields = { invite: rooms.invite };
      const [r] = req.body.rotate
        ? await db
            .update(rooms)
            .set({ invite: sql`gen_random_uuid()` })
            .where(where)
            .returning(fields)
        : await db.select(fields).from(rooms).where(where);
      return r ?? missing(reply);
    },
  );
  api.get(
    "/rooms/:id",
    { schema: { params, querystring: Type.Object({ revision: Type.Optional(Type.Integer()) }) } },
    async (req, reply) => {
      const r = await access(req.params.id, req.account!.id);
      if (!r) return missing(reply);
      if (r.revision === req.query.revision) return reply.code(204).send();
      const people = await db
        .select({ id: accounts.id, name: accounts.username })
        .from(members)
        .innerJoin(accounts, eq(accounts.id, members.accountId))
        .where(eq(members.roomId, r.id))
        .orderBy(accounts.username);
      const timeline = (board: boolean) =>
        db
          .select(metadata)
          .from(items)
          .where(and(eq(items.roomId, r.id), board ? isNotNull(items.title) : isNull(items.title)))
          .orderBy(desc(items.createdAt), items.id);
      const cards = await timeline(true);
      const messages = await timeline(false).limit(200);
      return { ...r, people, cards: cards.reverse(), messages: messages.reverse() };
    },
  );
  api.post(
    "/rooms/:id/items",
    {
      schema: {
        params,
        body: Type.Union([
          Type.Object({ type: Type.Literal("chat"), body }),
          Type.Object({
            type: Type.Literal("chat-image"),
            body: Type.String({ maxLength: 10000 }),
            session: id,
            file: Type.String({ maxLength: 256 }),
          }),
          Type.Object({ type: Type.Literal("note"), title: label, body }),
          Type.Object({
            type: Type.Literal("file"),
            publishId: Type.Optional(Type.String({ pattern: "^[a-f0-9]{32}$" })),
            session: id,
            file: Type.String({ maxLength: 256 }),
          }),
        ]),
      },
    },
    async (req, reply) => {
      const author = req.account!.id,
        roomId = req.params.id,
        b = req.body;
      if (!(await access(roomId, author))) return missing(reply);
      // Copy only the selected file. No private session identifiers or access grants leave this route.
      const attached = b.type === "file" || b.type === "chat-image";
      const file = attached ? await ownedFile(author, b.session, b.file) : undefined;
      if (attached && !file) return missing(reply);
      const image = b.type === "chat-image";
      if (image && (!file || !isSessionImage(file.kind))) return missing(reply);
      const publishId = b.type === "file" ? b.publishId : undefined;
      const result = await db.transaction(async (tx) => {
        // Serialize slot allocation. A replay must not bump the room revision.
        await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, roomId)).for("update");
        // Keep hidden cards' slots reserved. Counting rows would stack new files after deletions.
        const occupied =
          b.type === "chat" || image
            ? []
            : await tx
                .select({ x: items.x, y: items.y })
                .from(items)
                .where(and(eq(items.roomId, roomId), isNotNull(items.title)));
        let n = 0;
        while (
          occupied.some(
            (i) =>
              Math.abs(i.x - (n % 3) * 316) < 284 && Math.abs(i.y - Math.floor(n / 3) * 242) < 208,
          )
        )
          n++;
        const [row] = await tx
          .insert(items)
          .values({
            id: publishId,
            roomId,
            author,
            body: b.type === "file" ? "" : b.body,
            title: b.type === "note" ? b.title : b.type === "file" ? file!.title : null,
            kind: file?.kind,
            bytes: file?.bytes,
            onCanvas: b.type === "file" || b.type === "note",
            x: (n % 3) * 316,
            y: Math.floor(n / 3) * 242,
          })
          .onConflictDoNothing({ target: items.id })
          .returning(metadata);
        if (row) {
          await bump(tx, roomId);
          return row;
        }
        if (!publishId || !file) return;
        // A retry can use a new temporary upload. Never return a different
        // author's card or treat a changed snapshot as an earlier success.
        const [same] = await tx
          .select(metadata)
          .from(items)
          .where(
            and(
              eq(items.id, publishId),
              eq(items.roomId, roomId),
              eq(items.author, author),
              eq(items.kind, file.kind),
              eq(items.title, file.title),
              eq(items.bytes, file.bytes),
            ),
          );
        return same;
      });
      return result ?? conflict(reply);
    },
  );
  const conflict = (reply: FastifyReply) =>
    reply.code(409).send({ error: { message: "内容已更新或删除，请刷新后重试。" } });
  const editable = (roomId: string, key: string, version: number, author?: string) =>
    and(
      eq(items.roomId, roomId),
      eq(items.id, key),
      isNotNull(items.title),
      eq(items.version, version),
      author ? eq(items.author, author) : undefined,
    );
  const version = Type.Integer({ minimum: 0 });
  api.patch(
    "/rooms/:id/items/:key",
    {
      schema: {
        params: item,
        body: Type.Union([
          Type.Object({ x: coordinate, y: coordinate, version }, { additionalProperties: false }),
          Type.Object({ onCanvas: Type.Boolean(), version }, { additionalProperties: false }),
        ]),
      },
    },
    async (req, reply) => {
      const { id, key } = req.params,
        uid = req.account!.id;
      const room = await access(id, uid);
      if (!room) return missing(reply);
      const data = req.body,
        change = "onCanvas" in data;
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(items)
          .set({
            ...(change ? { onCanvas: data.onCanvas } : { x: data.x, y: data.y }),
            version: data.version + 1,
          })
          .where(
            and(
              editable(id, key, data.version, change && room.ownerId !== uid ? uid : undefined),
              eq(items.onCanvas, change ? !data.onCanvas : true),
            ),
          )
          .returning(metadata);
        if (updated) await bump(tx, id);
        return updated;
      });
      return row ?? conflict(reply);
    },
  );
  api.put(
    "/rooms/:id/items/:key/content",
    {
      schema: {
        params: item,
        body: Type.Union([
          Type.Object({ version, title: label, body }, { additionalProperties: false }),
          Type.Object(
            { version, session: id, file: Type.String({ maxLength: 256 }) },
            { additionalProperties: false },
          ),
        ]),
      },
    },
    async (req, reply) => {
      const { id, key } = req.params,
        uid = req.account!.id;
      const room = await access(id, uid);
      if (!room) return missing(reply);
      const data = req.body;
      const file = "session" in data ? await ownedFile(uid, data.session, data.file) : undefined;
      if (!file && "session" in data) return missing(reply);
      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(items)
          .set({
            ...("body" in data
              ? { title: data.title.trim(), body: data.body }
              : { bytes: file!.bytes }),
            version: data.version + 1,
          })
          .where(
            and(
              editable(id, key, data.version, room.ownerId === uid ? undefined : uid),
              file ? eq(items.kind, file.kind) : isNull(items.kind),
            ),
          )
          .returning(metadata);
        if (updated) await bump(tx, id);
        return updated;
      });
      return row ?? conflict(reply);
    },
  );
  api.delete(
    "/rooms/:id/items/:key",
    { schema: { params: item, querystring: Type.Object({ version }) } },
    async (req, reply) => {
      const { id, key } = req.params,
        uid = req.account!.id;
      const room = await access(id, uid);
      if (!room) return missing(reply);
      const deleted = await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(items)
          .where(editable(id, key, req.query.version, room.ownerId === uid ? undefined : uid))
          .returning({ id: items.id });
        if (removed) await bump(tx, id);
        return removed;
      });
      if (!deleted) return conflict(reply);
      return reply.code(204).send();
    },
  );
  api.get(
    "/rooms/:id/items/:key",
    {
      schema: {
        params: item,
        querystring: Type.Object({
          page: Type.Optional(Type.Integer({ minimum: 1 })),
          v: Type.Optional(version),
        }),
      },
    },
    async (req, reply) => {
      const { id, key } = req.params;
      if (!(await access(id, req.account!.id))) return missing(reply);
      const [f] = await db
        .select({ bytes, kind: items.kind, title: items.title })
        .from(items)
        .where(and(eq(items.id, key), eq(items.roomId, id)));
      if (!f?.bytes || !f.kind || (!f.title && !isSessionImage(f.kind))) return missing(reply);
      reply.header("Cache-Control", "no-store");
      if (req.query.page) {
        try {
          return await readFilePreview({ kind: f.kind, bytes: f.bytes }, req.query.page);
        } catch {
          return reply.code(422).send({ error: { message: "无法预览，请下载原件。" } });
        }
      }
      const mime = sessionFileMime[f.kind];
      reply
        .header("X-Content-Type-Options", "nosniff")
        .header(
          "Content-Disposition",
          (mime.startsWith("image/") ? "inline" : "attachment") +
            "; filename*=UTF-8''" +
            encodeURIComponent(f.title ?? "chat-" + key + "." + f.kind).replaceAll("'", "%27"),
        );
      return reply.type(mime).send(f.bytes);
    },
  );
}
