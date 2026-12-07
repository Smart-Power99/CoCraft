import { z } from "zod";
import { json } from "../shared/http.mjs";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { createLiveEdits } from "./live-edits.mjs";
import { rateLimit } from "./limits.mjs";
import { publicRoomMessage } from "./room-view.mjs";
import { requireWriter } from "./rooms.mjs";
import { tokenHash } from "./secrets.mjs";
import { sameApprovalResource } from "../harness/tools/approval-access.mjs";

const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const submit = z.object({
  clientId, text: z.string().trim().min(1).max(4000),
  sourceId: z.uuid().optional(), baseId: z.uuid().optional(),
});
const confirm = z.object({ messageId: z.uuid() });
const empty = z.object({});
const workBodyLimit = 192 * 1024;
const workText = z.string().trim().min(1).max(30_000);
const draftInput = z.object({ clientId, draftId: z.uuid().optional(), text: workText.optional(), baseId: z.uuid().optional() })
  .refine(value => value.draftId || value.text);
const liveStart = z.object({ id: clientId, baseId: z.uuid() });
const liveUpdate = z.object({ text: z.string().max(30_000), cursor: z.int().min(0).max(30_000), revision: z.int().min(1) });
const livePublish = z.object({ clientId, text: workText });
const workMarkers = /^ {0,3}(?:(`{3,}|~{3,})([^\r\n]*)|#{1,3}[ \t]+([^\r\n]+))(?:\r?\n|$)/gm;
const autoAuthor = "CoCraft AI";
const operationKinds = new Map([
  ["work.adopted", "adopt"],
  ["work.unadopted", "unadopt"],
  ["work.auto", "auto"],
  ["work.auto.undone", "undo"],
  ["work.exported", "export"],
]);

function workHeading(markdown) {
  let fence = null;
  for (const match of markdown.matchAll(workMarkers)) {
    const [, marker, info, heading] = match;
    if (fence) {
      if (marker?.startsWith(fence) && !info.trim()) fence = null;
    } else if (marker) {
      fence = marker;
    } else {
      const title = heading.replace(/[ \t]+#+[ \t]*$/, "").trim();
      if (title) return { title, start: match.index, end: match.index + match[0].length };
    }
  }
  return null;
}

const shorten = (text, limit) => Array.from(text).slice(0, limit).join("");

function workTitle(markdown, fallback, heading = workHeading(markdown)) {
  return shorten(heading?.title ?? fallback, 80);
}

function workAttribution(origin, author) {
  return origin === "auto" ? { origin, author: autoAuthor } : { origin: "manual", author };
}

export function createRoomContent({ db, rooms, messages, events, ai }) {
  const takeSubmission = rateLimit(20, 60_000);
  const takeEdit = rateLimit(500, 60_000);
  const liveEdits = createLiveEdits(db, events);
  const operations = db.prepare(`
    SELECT m.id, m.kind, m.status, m.error_message AS error, m.event, m.created_at AS createdAt,
      CASE WHEN m.kind='ai' THEN COALESCE(t.text,m.text) ELSE m.text END AS text,
      t.reply_to AS sourceId,
      json_extract(t.data, '$.baseId') AS baseId, json_extract(t.data, '$.draftFingerprint') IS NOT NULL AS submitted,
      u.nickname AS author,
      CASE WHEN m.kind='ai' AND m.status='done' THEN m.id ELSE version.id END AS resultId
    FROM messages m LEFT JOIN users u ON u.id=m.author_id
    LEFT JOIN messages version ON version.room_id=m.room_id AND version.id=m.reply_to
      AND m.event IN ('work.adopted','work.unadopted','work.auto','work.auto.undone')
    LEFT JOIN messages t ON t.room_id=m.room_id
      AND t.id=CASE WHEN m.kind='ai' THEN m.reply_to ELSE version.reply_to END
    WHERE m.room_id=? AND (
      (m.kind='ai' AND m.purpose='operation' AND json_extract(t.data, '$.origin') IS NOT 'auto')
      OR (m.kind='system' AND (m.purpose='operation' OR m.event IN ('work.auto','work.auto.undone')))
    )
    ORDER BY m.seq DESC LIMIT 100`);
  const confirmed = db.prepare(`
    SELECT m.id, m.text, c.work_root AS workRoot, trigger.text AS title,
      u.nickname AS confirmedBy, c.created_at AS confirmedAt
    FROM room_confirmations c JOIN messages m ON m.room_id=c.room_id AND m.id=c.message_id
    JOIN users u ON u.id=c.confirmed_by
    LEFT JOIN messages trigger ON trigger.room_id=m.room_id AND trigger.id=m.reply_to AND c.work_root IS NOT NULL
    WHERE c.room_id=? ORDER BY c.created_at DESC, c.rowid DESC`);
  const adopted = db.prepare(`SELECT work_root AS rootId, message_id AS versionId FROM room_confirmations
    WHERE room_id=? AND work_root IS NOT NULL ORDER BY work_root`);
  const adoptedHead = db.prepare("SELECT message_id AS versionId FROM room_confirmations WHERE room_id=? AND work_root=?");
  const activeUser = db.prepare("SELECT id,nickname FROM users WHERE id=?");
  const hasConfirmation = db.prepare("SELECT 1 FROM room_confirmations WHERE room_id=? AND message_id=?");
  const deleteConfirmation = db.prepare(`DELETE FROM room_confirmations
    WHERE room_id=? AND message_id=? RETURNING work_root AS workRoot`);
  const sourceByNumber = db.prepare(`SELECT id FROM messages WHERE room_id=? AND seq=?
    AND purpose IS NULL AND kind IN ('user','ai')`);
  const workRoot = db.prepare(`WITH RECURSIVE chain(id, parent) AS (
    SELECT m.id, json_extract(t.data, '$.baseId')
      FROM messages m JOIN messages t ON t.room_id=m.room_id AND t.id=m.reply_to
      WHERE m.room_id=$roomId AND m.id=$versionId
    UNION
    SELECT m.id, json_extract(t.data, '$.baseId')
      FROM chain JOIN messages m ON m.id=chain.parent
      JOIN messages t ON t.room_id=m.room_id AND t.id=m.reply_to
      WHERE m.room_id=$roomId
  ) SELECT id FROM chain WHERE parent IS NULL`);
  const versionTree = `WITH RECURSIVE links AS MATERIALIZED (
    SELECT m.id, m.seq, json_extract(t.data, '$.baseId') AS baseId
    FROM messages m JOIN messages t ON t.room_id=m.room_id AND t.id=m.reply_to
    WHERE m.room_id=$roomId AND m.purpose='operation' AND m.kind='ai' AND m.status='done'
  ), tree(id, seq, rootId) AS (
    SELECT id, seq, id FROM links WHERE ($rootId IS NULL AND baseId IS NULL) OR id=$rootId
    UNION ALL
    SELECT child.id, child.seq, parent.rootId FROM tree parent JOIN links child ON child.baseId=parent.id
  )`;
  const stageVersions = db.prepare(`${versionTree}, ranked AS (
    SELECT tree.*, c.message_id IS NOT NULL AS adopted, c.created_at AS adoptedAt, c.confirmed_by,
      count(*) OVER (PARTITION BY tree.rootId) AS versionCount,
      max(tree.seq) OVER (PARTITION BY tree.rootId) AS latestSeq
    FROM tree LEFT JOIN room_confirmations c ON c.room_id=$roomId AND c.message_id=tree.id
  ), cards AS (
    SELECT * FROM ranked WHERE adopted OR seq=latestSeq ORDER BY adopted DESC, seq DESC LIMIT 12
  )
  SELECT cards.id, cards.rootId, cards.adopted, cards.versionCount, cards.adoptedAt, byUser.nickname AS adoptedBy,
    m.text, m.created_at AS createdAt, t.text AS fallbackTitle,
    json_extract(t.data, '$.origin') AS origin, COALESCE(author.nickname, '') AS author
  FROM cards JOIN messages m ON m.id=cards.id JOIN messages t ON t.id=m.reply_to
  LEFT JOIN users author ON author.id=COALESCE(m.author_id,t.author_id)
  LEFT JOIN users byUser ON byUser.id=cards.confirmed_by
  ORDER BY cards.adopted DESC, cards.seq DESC`);
  const workVersions = db.prepare(`${versionTree}
    SELECT m.id, m.created_at AS createdAt, json_extract(t.data, '$.origin') AS origin,
      COALESCE(u.nickname, '') AS author, c.message_id IS NOT NULL AS adopted
    FROM (SELECT id, seq FROM tree ORDER BY seq DESC LIMIT 50) version
    JOIN messages m ON m.id=version.id JOIN messages t ON t.id=m.reply_to
    LEFT JOIN users u ON u.id=COALESCE(m.author_id,t.author_id)
    LEFT JOIN room_confirmations c ON c.room_id=m.room_id AND c.message_id=m.id
    ORDER BY version.seq DESC`);
  const publishedResult = db.prepare("SELECT id FROM messages WHERE room_id=? AND reply_to=? AND purpose='operation' AND kind='ai'");
  const candidates = db.prepare(`${versionTree}
    SELECT tree.id,tree.rootId FROM tree JOIN links ON links.id=tree.id
    LEFT JOIN room_confirmations c ON c.room_id=$roomId AND c.work_root=tree.rootId
    WHERE tree.id IS NOT c.message_id AND links.baseId IS c.message_id
    ORDER BY tree.seq DESC LIMIT 12`);

  function discussion(roomId, id) {
    const item = messages.get(roomId, id);
    if (!item || item.purpose || item.kind === "system") fail("not_found", "没有找到这条讨论消息");
    return item;
  }

  function work(roomId, id) {
    const result = messages.get(roomId, id);
    if (result?.purpose !== "operation" || result.kind !== "ai" || result.status !== "done") {
      fail("not_found", "没有找到这个作品版本");
    }
    const trigger = messages.get(roomId, result.replyTo);
    if (!trigger) fail("not_found", "没有找到这个作品版本");
    const baseId = trigger.data?.baseId ?? null;
    return {
      id, title: workTitle(result.text, trigger.text), text: result.text, baseId,
      ...workAttribution(trigger.data?.origin, result.author?.name ?? trigger.author?.name ?? ""),
      createdAt: result.createdAt, adopted: Boolean(hasConfirmation.get(roomId, id)),
    };
  }

  function workRootId(roomId, versionId) {
    const root = workRoot.get({ roomId, versionId });
    if (!root) fail("not_found", "没有找到这份作品");
    return root.id;
  }

  function workDetails(roomId, id, includeContext) {
    const version = work(roomId, id);
    const rootId = workRootId(roomId, id);
    const versions = workVersions.all({ roomId, rootId }).map(({ id, createdAt, origin, author, adopted }) => ({
      id, createdAt, ...workAttribution(origin, author), adopted: Boolean(adopted),
    }));
    const result = { ...version, versions, autoUndo: version.origin === "auto" && version.adopted };
    if (!includeContext) return result;
    const currentHead = adoptedHead.get(roomId, rootId)?.versionId ?? null;
    return { ...result, rootId, ...(id !== currentHead && version.baseId !== currentHead && { staleBase: true }) };
  }

  function stage(roomId) {
    const works = stageVersions.all({ roomId, rootId: null }).map(row => {
      const { id, rootId, text, fallbackTitle, origin, author, createdAt, adoptedAt, adoptedBy, versionCount } = row;
      const heading = workHeading(text);
      const body = heading ? text.slice(0, heading.start) + text.slice(heading.end) : text;
      const adopted = Boolean(row.adopted);
      return {
        id, rootId, title: workTitle(text, fallbackTitle, heading), ...workAttribution(origin, author),
        adopted, preview: shorten(body.trim(), 2400), ...(adopted && { text }),
        createdAt, adoptedAt, adoptedBy, versionCount,
      };
    });
    const pending = operations.all(roomId).filter(item => item.status === "streaming")
      .map(({ id, text, author }) => ({ id, title: text, author }));
    return { works, pending };
  }

  function duplicateVersion(room, user, clientId, fingerprint) {
    const existing = messages.existing(room.id, user.id, clientId);
    if (!existing) return null;
    if (existing.data?.draftFingerprint !== fingerprint) fail("invalid_input", "这次提交编号已被使用");
    return publishedResult.get(room.id, existing.id).id;
  }

  function publishVersion(room, user, { clientId, text, baseId, fallbackTitle, draftFingerprint, checkTarget }) {
    const outcome = transaction(db, () => {
      const duplicate = duplicateVersion(room, user, clientId, draftFingerprint);
      if (duplicate) return { id: duplicate, duplicate: true };
      checkTarget?.();
      takeSubmission(`${user.id}:${room.id}`);
      const title = workTitle(text, fallbackTitle);
      const trigger = messages.add(room.id, {
        kind: "user", authorId: user.id, purpose: "operation", clientId, text: title,
        data: { draftFingerprint, baseId },
      });
      const version = messages.add(room.id, {
        kind: "ai", authorId: user.id, purpose: "operation", status: "done",
        text, replyTo: trigger.id,
      });
      const announcement = messages.add(room.id, {
        kind: "system", authorId: user.id, event: "work.submitted", replyTo: version.id,
        text: `${user.nickname} 提交了「${title}」`,
      });
      return { id: version.id, trigger, version, announcement };
    });
    if (outcome.version) {
      events.message(outcome.trigger);
      events.message(outcome.version);
      events.message(outcome.announcement);
    }
    return outcome;
  }

  function publishDraft(room, user, input) {
    const { clientId, draftId } = input;
    const chat = rooms.getWorkbench(room.id, user.id);
    if (!chat) fail("not_found", "请先打开你的工作区");
    const draft = draftId && messages.get(chat.id, draftId);
    if (draftId && (draft?.kind !== "ai" || draft.status !== "done")) fail("not_found", "没有找到可以提交的个人草稿");
    const fixedBase = ai.workspaceDraftBase(draft, user.id);
    if (fixedBase && input.baseId && input.baseId !== fixedBase) fail("stale_base", "草稿的基线已固定，请从新版本接续后发布。");
    const baseId = fixedBase ?? input.baseId;
    const text = input.text ?? draft.text;
    if (text.length > 30_000) fail("invalid_input", "草稿过长，请缩短内容再发布");
    const fallbackTitle = baseId ? work(room.id, baseId).title : "个人草稿";
    const draftFingerprint = tokenHash(JSON.stringify([draftId, baseId, text]));
    return publishVersion(room, user, { clientId, text, baseId, fallbackTitle, draftFingerprint });
  }

  function notes(roomId) {
    const latest = messages.latestPurpose(roomId, "notes");
    const note = messages.latestPurpose(roomId, "notes", "done");
    const ids = new Set();
    const text = note?.text.replace(/\[\[#(\d{1,15})\]\]/g, (_full, key) => {
      const found = sourceByNumber.get(roomId, Number(key));
      if (found && ids.size < 20) ids.add(found.id);
      return "";
    });
    return {
      latest: latest ? { status: latest.status, error: latest.error?.message ?? null } : null,
      note: note ? { text, sources: Array.from(ids, id => {
        const { author, text, kind } = discussion(roomId, id);
        return { id, author: kind === "ai" ? "AI" : author?.name, text: text.slice(0, 400) };
      }) } : null,
      confirmed: confirmed.all(roomId).map(({ id, text, title, workRoot, confirmedBy, confirmedAt }) => ({
        id, text: workRoot ? workTitle(text, title ?? text) : text, work: Boolean(workRoot), confirmedBy, confirmedAt,
      })),
    };
  }

  function record(room, user, id, checkTarget) {
    const item = messages.get(room.id, id);
    const version = item?.purpose === "operation" ? work(room.id, id) : null;
    if (!version && discussion(room.id, id).kind !== "user") fail("invalid_input", "请选择成员发出的消息");
    const root = version ? workRootId(room.id, id) : null;
    const event = transaction(db, () => {
      checkTarget?.();
      if (hasConfirmation.get(room.id, id)) return null;
      if (root) db.prepare("DELETE FROM room_confirmations WHERE room_id=? AND work_root=?").run(room.id, root);
      db.prepare("INSERT INTO room_confirmations (room_id,message_id,confirmed_by,work_root,created_at) VALUES (?,?,?,?,?)")
        .run(room.id, id, user.id, root, now());
      return messages.add(room.id, {
        kind: "system", authorId: user.id, purpose: version ? "operation" : "notes",
        event: version ? "work.adopted" : "notes.confirmed", replyTo: id,
        text: version ? `${user.nickname} 采用了「${version.title}」` : "",
      });
    });
    if (event) events.message(event);
  }

  function removeConfirmation(room, user, id) {
    const event = transaction(db, () => {
      const removed = deleteConfirmation.get(room.id, id);
      if (!removed) return null;
      const version = removed.workRoot ? work(room.id, id) : null;
      return messages.add(room.id, {
        kind: "system", authorId: user.id, purpose: version ? "operation" : "notes",
        event: version ? "work.unadopted" : "notes.unconfirmed", replyTo: id,
        text: version ? `${user.nickname} 取消采用「${version.title}」` : `${user.nickname} 取消了一条结论`,
      });
    });
    if (event) events.message(event);
  }

  async function serve(action, { req, res, body, access, initial, publicView }) {
    const { method } = req;
    const roomId = initial.room.id;
    if (action === "stage" && method === "GET") return json(res, 200, stage(roomId));
    if (publicView && action === "progress" && method === "GET") return json(res, 200, transaction(db, () => {
      const { user } = access();
      const scope = { roomId, sessionId: roomId, actorId: user.id, visibility: "room" };
      const facts = progress(scope);
      return { ...facts, pendingCandidates: candidates.all({ roomId, rootId: null })
        .map(({ id, rootId }) => ({ id, rootId, title: work(roomId, id).title })) };
    }));
    if (action === "works" && method === "POST") {
      const input = await body(draftInput, workBodyLimit);
      const { room, user } = access();
      requireWriter(room);
      const result = publishDraft(room, user, input);
      return json(res, result.duplicate ? 200 : 201, { id: result.id });
    }
    if (action === "live-edits" && method === "POST") {
      const { id, baseId } = await body(liveStart);
      const { room, user } = access();
      requireWriter(room);
      const base = work(room.id, baseId);
      if (base.text.length > 30_000) fail("invalid_input", "作品过长，请先缩短再实时编辑");
      return json(res, 200, liveEdits.begin(room.id, user, id, workRootId(room.id, baseId), base));
    }
    const editPath = /^live-edits\/([A-Za-z0-9_-]{8,64})(\/publish)?$/.exec(action ?? "");
    if (editPath) {
      const [, id, publish] = editPath;
      if (!publish && method === "PATCH") {
        const input = await body(liveUpdate, workBodyLimit);
        const { room, user } = access();
        requireWriter(room);
        takeEdit(`${user.id}:${room.id}`);
        liveEdits.update(room.id, user, id, input);
        return res.writeHead(204).end();
      }
      if (!publish && method === "DELETE") {
        await body(empty);
        const { room, user } = access();
        liveEdits.end(liveEdits.get(room.id, user.id, id));
        return res.writeHead(204).end();
      }
      if (publish && method === "POST") {
        const { text, clientId } = await body(livePublish, workBodyLimit);
        const { room, user } = access();
        requireWriter(room);
        const draftFingerprint = tokenHash(JSON.stringify(["live", id, text]));
        const duplicate = duplicateVersion(room, user, clientId, draftFingerprint);
        if (duplicate) return json(res, 200, { id: duplicate });
        const edit = liveEdits.get(room.id, user.id, id);
        const result = publishVersion(room, user, {
          clientId, text, baseId: edit.baseId, fallbackTitle: edit.title, draftFingerprint,
        });
        liveEdits.end(edit);
        return json(res, 201, { id: result.id });
      }
    }
    if (action === "operations") {
      if (method === "GET") return json(res, 200, { operations: operations.all(roomId).map(item => ({
        ...item, status: item.status ?? "done",
        author: item.event === "work.auto" ? autoAuthor : item.author,
        kind: operationKinds.get(item.event) ?? (item.submitted ? "submit" : item.baseId ? "revise" : "generate"),
      })) });
      if (method === "POST") {
        const { sourceId, baseId, ...input } = await body(submit);
        const { room, user } = access();
        requireWriter(room);
        if (sourceId) discussion(room.id, sourceId);
        if (baseId) work(room.id, baseId);
        const result = ai.post(room, user, input, { purpose: "operation", sourceId, baseId });
        return json(res, result.duplicate ? 200 : 202, {});
      }
    }
    if (action === "notes") {
      if (method === "GET") return json(res, 200, notes(roomId));
      if (method === "POST") {
        const input = await body(z.object({ clientId }));
        const { room, user } = access();
        const result = ai.post(room, user, { ...input, text: "更新聊天笔记" }, { purpose: "notes" });
        return json(res, result.duplicate ? 200 : 202, {});
      }
    }
    if (action === "ai-proposals/approve" && method === "POST") {
      const { messageId } = await body(confirm);
      const { room, user } = access();
      requireWriter(room);
      const proposal = discussion(room.id, messageId);
      const action = proposal.data?.proposal;
      if (proposal.kind !== "ai" || proposal.status !== "done" || !action) fail("not_found", "没有找到这项操作建议");
      if (action.baseId) work(room.id, action.baseId);
      const result = ai.post(room, user, { clientId: `approve-${messageId}`, text: action.text }, {
        purpose: action.kind === "notes" ? "notes" : "operation", sourceId: messageId, baseId: action.baseId, proposal,
      });
      const message = messages.get(room.id, messageId);
      return json(res, result.duplicate ? 200 : 202, { message: publicView ? publicRoomMessage(message) : message });
    }
    if (action === "confirmations" && method === "POST") {
      const { messageId } = await body(confirm);
      const { room, user } = access();
      requireWriter(room);
      record(room, user, messageId);
      return res.writeHead(204).end();
    }
    const confirmationId = /^confirmations\/([^/]+)$/.exec(action ?? "")?.[1];
    if (confirmationId && method === "DELETE") {
      const { room, user } = access();
      requireWriter(room);
      removeConfirmation(room, user, confirmationId);
      return res.writeHead(204).end();
    }
    if (action === "export" && method === "POST") {
      await body(empty);
      const { room, user } = access();
      const { content, event } = transaction(db, () => {
        const rows = confirmed.all(room.id);
        if (!rows.length) fail("invalid_input", "确认事项或采用作品后即可导出");
        const content = [`# ${room.name.replace(/\s+/g, " ")}`, ...rows.map(row => row.text)].join("\n\n---\n\n");
        return { content, event: messages.add(room.id, {
          kind: "system", authorId: user.id, purpose: "operation", event: "work.exported", text: `导出 ${rows.length} 项`,
        }) };
      });
      events.message(event);
      return json(res, 200, { content });
    }
    const item = /^(works|source)\/([^/]+)$/.exec(action ?? "");
    if (item && method === "GET") {
      if (item[1] === "works") return json(res, 200, workDetails(roomId, item[2], publicView));
      const message = discussion(roomId, item[2]);
      return json(res, 200, publicView ? publicRoomMessage(message) : message);
    }
    fail("not_found");
  }
  function scopedRoom(scope, write) {
    if (!scope.roomId) fail("not_found");
    if (write && (scope.visibility !== "private" || rooms.workbenchRoom(scope.sessionId, scope.actorId) !== scope.roomId)) {
      fail("forbidden");
    }
    const room = rooms.requireMember(scope.roomId, scope.actorId);
    if (room.private_chat) fail("forbidden");
    if (scope.visibility === "room" && scope.sessionId !== room.id) fail("forbidden");
    if (write) {
      requireWriter(room);
      if (write === "adopt" && room.role !== "owner") fail("forbidden");
    }
    return room;
  }

  function progress(scope, pins) {
    const room = scopedRoom(scope);
    if (scope.visibility === "private" && rooms.workbenchRoom(scope.sessionId, scope.actorId) !== room.id) fail("forbidden");
    const revision = pins?.revision ?? room.seq;
    const goalIds = pins?.goalIds ?? confirmed.all(room.id).filter(row => !row.workRoot).slice(0, 8).map(row => row.id);
    const taskIds = pins?.taskIds ?? operations.all(room.id).filter(row => row.status === "streaming").slice(0, 8).map(row => row.id);
    const heads = pins?.heads ?? adopted.all(room.id).slice(0, 12);
    return {
      roomId: room.id, revision,
      goals: goalIds.map(id => ({ id, text: shorten(discussion(room.id, id).text, 500) })),
      tasks: taskIds.map(id => {
        const result = messages.get(room.id, id);
        const request = result?.purpose === "operation" && result.kind === "ai" && messages.get(room.id, result.replyTo);
        if (!request || request.kind !== "user") fail("not_found");
        return { id, sourceId: request.id, text: shorten(request.text, 300), status: "pending" };
      }),
      adopted: heads.map(({ rootId, versionId }) => ({ rootId, versionId, title: work(room.id, versionId).title })),
    };
  }

  function target(scope, action, args) {
    const room = scopedRoom(scope, action);
    const versionId = action === "adopt" ? args.versionId : args.baseId;
    if (!versionId) {
      if (action === "adopt" || args.expectedHead !== null) fail("head_changed");
      return { kind: "room", id: room.id, revision: room.seq, expectedHeadVersionId: null };
    }
    work(room.id, versionId);
    const version = messages.get(room.id, versionId);
    const root = workRootId(room.id, versionId);
    const head = adoptedHead.get(room.id, root)?.versionId ?? null;
    if (head !== args.expectedHead) fail("head_changed");
    if (action === "adopt") {
      const source = messages.get(room.id, version.replyTo);
      if ((source.data?.baseId ?? null) !== head || head === versionId) fail("stale_base");
    }
    return { kind: "artifact", id: root, versionId, revision: version.seq, expectedHeadVersionId: head };
  }

  return { serve, liveEdits, adoptedVersions: roomId => adopted.all(roomId),
    readContextFacts: progress,
    compareContext(scope, anchor) {
      const current = progress(scope);
      const goalChanged = JSON.stringify(current.goals.map(goal => goal.id)) !== JSON.stringify(anchor.goalIds);
      const heads = current.adopted.map(({ rootId, versionId }) => ({ rootId, versionId }));
      const versionChanged = JSON.stringify(heads) !== JSON.stringify(anchor.heads);
      return goalChanged || versionChanged ? { goalChanged, versionChanged } : null;
    },
    readContextWorks(scope, pins) {
      const room = scopedRoom(scope);
      const versions = pins ?? stageVersions.all({ roomId: room.id, rootId: null })
        .map(row => ({ id: row.id, adopted: Boolean(row.adopted) }));
      return versions.map(({ id, adopted }) => ({ id, adopted, title: work(room.id, id).title,
        artifactId: workRootId(room.id, id) }));
    },
    readVersionForMember(roomId, actorId, versionId) {
      if (rooms.requireMember(roomId, actorId).private_chat) fail("forbidden");
      const { title, text } = work(roomId, versionId);
      return { artifactId: workRootId(roomId, versionId), versionId, title, text };
    },
    readSharedGoal(scope) {
      const room = scopedRoom(scope);
      return { roomId: room.id, name: room.name,
        confirmed: confirmed.all(room.id).filter(item => !item.workRoot).slice(0, 8).map(item => item.text.slice(0, 500)),
        adopted: adopted.all(room.id).slice(0, 12) };
    },
    toolRoom(scope, action) { return scopedRoom(scope, action); },
    toolTarget: target,
    toolCandidate(scope, args, toolCallId, approved) {
      const room = scopedRoom(scope, "publish");
      const user = activeUser.get(scope.actorId);
      const draftFingerprint = tokenHash(JSON.stringify([args.baseId, args.expectedHead, args.text]));
      const result = publishVersion(room, user, { clientId: `tool-${toolCallId}`, text: args.text,
        baseId: args.baseId, fallbackTitle: "共创候选", draftFingerprint, checkTarget() {
          if (!approved || !sameApprovalResource(approved, target(scope, "publish", args))) fail("head_changed");
        } });
      return { roomId: room.id, artifactId: workRootId(room.id, result.id), versionId: result.id };
    },
    toolAdopt(scope, args, approved) {
      const room = scopedRoom(scope, "adopt");
      const user = activeUser.get(scope.actorId);
      record(room, user, args.versionId, () => {
        if (!approved || !sameApprovalResource(approved, target(scope, "adopt", args))) fail("head_changed");
      });
      return { roomId: room.id, artifactId: workRootId(room.id, args.versionId), versionId: args.versionId };
    },
  };
}
