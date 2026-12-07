import { z } from "zod";
import { json } from "../shared/http.mjs";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { createRoomArtifacts } from "./room-artifacts.mjs";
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
const adoptInput = confirm.extend({ expectedHeadVersionId: z.uuid().nullable().optional(), replaceStale: z.literal(true).optional() });
const empty = z.object({});
const workBodyLimit = 192 * 1024;
const workText = z.string().trim().min(1).max(30_000);
const draftInput = z.object({
  clientId, draftId: z.uuid().optional(), text: workText.optional(), baseId: z.uuid().optional(), direct: z.never().optional(),
})
  .refine(value => value.draftId || value.text);
const directInput = z.strictObject({ clientId, text: workText, baseId: z.uuid().optional(), direct: z.literal(true) });
const feedbackInput = z.strictObject({ clientId, text: z.string().trim().min(1).max(1500) });
const renameInput = z.strictObject({ clientId, title: z.string().trim().min(1).max(80) });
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
  ["work.feedback", "feedback"],
  ["work.renamed", "rename"],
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

function changedLines(before, after) {
  const remaining = new Map();
  for (const line of before.split("\n")) remaining.set(line, (remaining.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of after.split("\n")) {
    const count = remaining.get(line) ?? 0;
    if (count > 1) remaining.set(line, count - 1);
    else if (count === 1) remaining.delete(line);
    else added++;
  }
  return { added, removed: [...remaining.values()].reduce((sum, count) => sum + count, 0) };
}

function workTitle(markdown, fallback, heading = workHeading(markdown)) {
  return shorten(heading?.title ?? fallback, 80);
}

function workAttribution(origin, author) {
  return origin === "auto" ? { origin, author: autoAuthor } : { origin: "manual", author };
}

export function createRoomContent({ db, rooms, messages, events, ai, tasks, storage, artifactWrites }) {
  const artifacts = createRoomArtifacts(db, storage);
  const takeSubmission = rateLimit(20, 60_000);
  const takeEdit = rateLimit(500, 60_000);
  const liveEdits = createLiveEdits(db, events);
  const operations = db.prepare(`
    SELECT m.id, m.kind, m.status, m.error_message AS error, m.event, m.created_at AS createdAt,
      CASE WHEN m.kind='ai' THEN COALESCE(t.text,m.text) ELSE m.text END AS text,
      t.reply_to AS sourceId,
      json_extract(t.data, '$.baseId') AS baseId, json_extract(t.data, '$.draftFingerprint') IS NOT NULL AS submitted,
      u.nickname AS author, json_extract(t.data, '$.aiAssisted')=1 AS aiAssisted,
      CASE WHEN m.kind='ai' AND m.status='done' THEN m.id ELSE version.id END AS resultId
    FROM messages m LEFT JOIN users u ON u.id=m.author_id
    LEFT JOIN messages version ON version.room_id=m.room_id AND version.id=m.reply_to
      AND m.event IN ('work.adopted','work.unadopted','work.auto','work.auto.undone','work.feedback','work.renamed')
    LEFT JOIN messages t ON t.room_id=m.room_id
      AND t.id=CASE WHEN m.kind='ai' THEN m.reply_to ELSE version.reply_to END
    WHERE m.room_id=? AND (
      (m.kind='ai' AND m.purpose='operation' AND json_extract(t.data, '$.origin') IS NOT 'auto')
      OR (m.kind='system' AND ((m.purpose='operation' AND m.event NOT IN ('artifact.created','artifact.updated'))
        OR m.event IN ('work.auto','work.auto.undone')))
    )
    ORDER BY m.seq DESC LIMIT 100`);
  const renamedTitle = db.prepare(`SELECT json_extract(data, '$.title') AS title FROM messages
    WHERE room_id=? AND event='work.renamed' AND json_extract(data, '$.artifactId')=? ORDER BY seq DESC LIMIT 1`);
  const versionFeedback = db.prepare(`SELECT m.id, m.text, m.created_at AS createdAt, u.nickname AS author
    FROM messages m JOIN users u ON u.id=m.author_id
    WHERE m.room_id=? AND m.reply_to=? AND m.event='work.feedback' ORDER BY m.seq DESC LIMIT 50`);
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
    SELECT tree.*, c.message_id IS tree.id AS adopted, c.created_at AS adoptedAt, c.confirmed_by,
      links.baseId IS c.message_id AS basedOnHead,
      count(*) OVER (PARTITION BY tree.rootId) AS versionCount,
      max(tree.seq) OVER (PARTITION BY tree.rootId) AS latestSeq
    FROM tree JOIN links ON links.id=tree.id
    LEFT JOIN room_confirmations c ON c.room_id=$roomId AND c.work_root=tree.rootId
  ), cards AS (
    SELECT * FROM ranked WHERE adopted OR seq=latestSeq OR ($includeCandidates AND basedOnHead)
    ORDER BY adopted DESC, seq DESC LIMIT 12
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
      id, title: renamedTitle.get(roomId, workRootId(roomId, id))?.title ?? workTitle(result.text, trigger.text), text: result.text, baseId,
      ...workAttribution(trigger.data?.origin, result.author?.name ?? trigger.author?.name ?? ""),
      createdAt: result.createdAt, adopted: Boolean(hasConfirmation.get(roomId, id)),
      aiAssisted: trigger.data?.origin === "auto" || trigger.data?.aiAssisted === true || !trigger.data?.draftFingerprint,
    };
  }

  function workRootId(roomId, versionId) {
    const root = workRoot.get({ roomId, versionId });
    if (!root) fail("not_found", "没有找到这份作品");
    return root.id;
  }

  function workDetails(roomId, id, includeContext) {
    const { aiAssisted, ...version } = work(roomId, id);
    const rootId = workRootId(roomId, id);
    const versions = workVersions.all({ roomId, rootId }).map(({ id, createdAt, origin, author, adopted }) => ({
      id, createdAt, ...workAttribution(origin, author), adopted: Boolean(adopted),
    }));
    const artifact = artifacts.find(roomId, id);
    const result = { ...version, versions, autoUndo: version.origin === "auto" && version.adopted,
      ...(artifact && { artifact: { id: artifact.id, ownerId: artifact.ownerId, scope: { visibility: "room", roomId },
        runId: artifact.source === "room_run" ? artifact.runId : null, mimeType: artifact.mimeType, checksum: artifact.checksum,
        size: artifact.size, createdAt: artifact.createdAt, source: artifact.source,
        publiclyShared: artifacts.isShared(roomId, id), downloadUrl: `/api/rooms/${roomId}/works/${id}/download` }, parentVersionId: version.baseId, baseVersionId: version.baseId,
      changeSummary: artifact.changeSummary && JSON.parse(artifact.changeSummary) }) };
    if (!includeContext) return result;
    const currentHead = adoptedHead.get(roomId, rootId)?.versionId ?? null;
    const change = baseChange(roomId, version);
    return { ...result, rootId, headId: currentHead, aiAssisted, change, feedback: versionFeedback.all(roomId, id).reverse(),
      ...(currentHead && id !== currentHead && version.baseId !== currentHead && { staleBase: true }) };
  }

  function stage(roomId, includeCandidates = false) {
    const works = stageVersions.all({ roomId, rootId: null, includeCandidates: Number(includeCandidates) }).map(row => {
      const { id, rootId, text, fallbackTitle, origin, author, createdAt, adoptedAt, adoptedBy, versionCount } = row;
      const heading = workHeading(text);
      const body = heading ? text.slice(0, heading.start) + text.slice(heading.end) : text;
      const adopted = Boolean(row.adopted);
      return {
        id, rootId, title: renamedTitle.get(roomId, rootId)?.title ?? workTitle(text, fallbackTitle, heading), ...workAttribution(origin, author),
        adopted, preview: shorten(body.trim(), 2400), ...(adopted && { text }),
        createdAt, adoptedAt: adopted ? adoptedAt : null, adoptedBy: adopted ? adoptedBy : null, versionCount,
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

  async function publishVersion(room, user, { clientId, text, baseId, fallbackTitle, draftFingerprint, aiAssisted,
    source = "member", runId, access, checkTarget }) {
    const duplicate = duplicateVersion(room, user, clientId, draftFingerprint);
    if (duplicate) return { id: duplicate, duplicate: true };
    checkTarget?.();
    takeSubmission(`${user.id}:${room.id}`);
    const artifact = artifactWrites ? await artifacts.store({ roomId: room.id, ownerId: user.id,
      requestId: `${clientId}:${draftFingerprint}`, source, runId, text,
      changeSummary: baseId ? changedLines(work(room.id, baseId).text, text) : null }) : null;
    const outcome = transaction(db, () => {
      requireWriter(access ? access().room : rooms.requireMember(room.id, user.id));
      const duplicate = duplicateVersion(room, user, clientId, draftFingerprint);
      if (duplicate) return { id: duplicate, duplicate: true };
      checkTarget?.();
      const title = workTitle(text, fallbackTitle);
      const trigger = messages.add(room.id, {
        kind: "user", authorId: user.id, purpose: "operation", clientId, text: title,
        data: { draftFingerprint, baseId, ...(aiAssisted && { aiAssisted: true }) },
      });
      const version = messages.add(room.id, {
        kind: "ai", authorId: user.id, purpose: "operation", status: "done",
        text, replyTo: trigger.id,
      });
      if (artifact) artifacts.link(version.id, artifact);
      const artifactEvent = artifact && artifactEventMessage(room, user, version, artifact);
      const announcement = messages.add(room.id, {
        kind: "system", authorId: user.id, event: "work.submitted", replyTo: version.id,
        text: `${user.nickname} 提交了「${title}」`,
      });
      return { id: version.id, trigger, version, announcement, artifactEvent };
    });
    if (outcome.version) {
      events.message(outcome.trigger);
      events.message(outcome.version);
      if (outcome.artifactEvent) events.message(outcome.artifactEvent);
      events.message(outcome.announcement);
    }
    return outcome;
  }

  function publishDraft(room, user, input, access) {
    const { clientId, draftId } = input;
    const chat = rooms.getWorkbench(room.id, user.id);
    if (!chat) fail("not_found", "请先打开你的工作区");
    const draft = draftId && messages.get(chat.id, draftId);
    if (draftId && (draft?.kind !== "ai" || draft.status !== "done")) fail("not_found", "没有找到可以提交的个人草稿");
    const run = ai.workspaceDraftRun(draft, user.id);
    const fixedBase = run?.input.baseVersionId;
    if (fixedBase && input.baseId && input.baseId !== fixedBase) fail("stale_base", "草稿的基线已固定，请从新版本接续后发布。");
    const baseId = fixedBase ?? input.baseId;
    const text = input.text ?? draft.text;
    if (text.length > 30_000) fail("invalid_input", "草稿过长，请缩短内容再发布");
    const fallbackTitle = baseId ? work(room.id, baseId).title : "个人草稿";
    const draftFingerprint = tokenHash(JSON.stringify([draftId, baseId, text]));
    return publishVersion(room, user, { clientId, text, baseId, fallbackTitle, draftFingerprint, access,
      aiAssisted: Boolean(draft), source: draft ? "workspace_draft" : "member", runId: run?.id });
  }

  function baseChange(roomId, version) {
    if (!version.baseId) return null;
    const base = work(roomId, version.baseId);
    return { baseTitle: base.title, ...changedLines(base.text, version.text) };
  }

  function recentContributions(roomId) {
    return operations.all(roomId).filter(item => item.resultId && item.event !== "work.renamed").slice(0, 5).map(item => {
      const version = work(roomId, item.resultId);
      return { id: item.id, versionId: version.id, title: version.title, author: item.event === "work.auto" ? autoAuthor : item.author,
        createdAt: item.createdAt, aiAssisted: version.aiAssisted,
        kind: operationKinds.get(item.event) ?? (version.baseId ? "revise" : item.submitted ? "submit" : "generate"),
        change: item.event ? null : baseChange(roomId, version), ...(item.event === "work.feedback" && { text: item.text }) };
    });
  }

  function renameWork(room, user, versionId, { clientId, title }) {
    const version = work(room.id, versionId);
    const artifactId = workRootId(room.id, versionId);
    const existing = messages.existing(room.id, user.id, clientId);
    if (existing) {
      if (existing.event !== "work.renamed" || existing.replyTo !== versionId
        || existing.data?.artifactId !== artifactId || existing.data?.title !== title) fail("invalid_input", "这次提交编号已被使用");
      return { title, duplicate: true };
    }
    if (version.title === title) return { title, duplicate: true };
    const message = transaction(db, () => messages.add(room.id, {
      kind: "system", authorId: user.id, clientId, purpose: "operation", event: "work.renamed", replyTo: versionId,
      text: `${user.nickname} 将作品名称改为「${title}」`, data: { artifactId, versionId, title },
    }));
    events.message(message);
    return { title, duplicate: false };
  }

  function addFeedback(room, user, versionId, { clientId, text }) {
    const outcome = transaction(db, () => {
      work(room.id, versionId);
      const existing = messages.existing(room.id, user.id, clientId);
      if (existing) {
        if (existing.event !== "work.feedback" || existing.replyTo !== versionId || existing.text !== text) fail("invalid_input");
        return { message: existing, duplicate: true };
      }
      takeSubmission(`${user.id}:${room.id}`);
      const message = messages.add(room.id, { kind: "system", event: "work.feedback", authorId: user.id,
        clientId, text, replyTo: versionId, purpose: "operation" });
      return { message, duplicate: false };
    });
    if (!outcome.duplicate) events.message(outcome.message);
    return outcome;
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
      const previousAdoptedId = root ? adoptedHead.get(room.id, root)?.versionId : undefined;
      if (root) db.prepare("DELETE FROM room_confirmations WHERE room_id=? AND work_root=?").run(room.id, root);
      db.prepare("INSERT INTO room_confirmations (room_id,message_id,confirmed_by,work_root,created_at) VALUES (?,?,?,?,?)")
        .run(room.id, id, user.id, root, now());
      return messages.add(room.id, {
        kind: "system", authorId: user.id, purpose: version ? "operation" : "notes",
        event: version ? "work.adopted" : "notes.confirmed", replyTo: id,
        text: version ? `${user.nickname} 采用了「${version.title}」` : "",
        ...(previousAdoptedId && { data: { previousAdoptedId } }),
      });
    });
    if (event) events.message(event);
  }

  // Harness 模式下的采用是 CAS：调用方必须声明看到的共同版本；基线落后时需显式替换。
  function checkAdopt(roomId, versionId, expectedHeadVersionId, replaceStale) {
    const version = work(roomId, versionId);
    const head = adoptedHead.get(roomId, workRootId(roomId, versionId))?.versionId ?? null;
    if (head === versionId) return;
    if (expectedHeadVersionId === undefined) fail("invalid_input", "请刷新作品后再采用");
    const details = { head: head && { id: head, title: work(roomId, head).title }, candidate: { id: versionId } };
    if (head !== expectedHeadVersionId) fail("head_changed", "共同版本刚刚更新，你的候选已保留，请核对后再采用", details);
    if (head && version.baseId !== head && !replaceStale) fail("stale_base", "这个候选不是基于当前共同版本，确认替换后才能采用", details);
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
    if (action === "stage" && method === "GET") return json(res, 200, publicView
      ? transaction(db, () => ({ ...stage(roomId, true), goal: rooms.goal(roomId), tasks: tasks.list(roomId) })) : stage(roomId));
    if (publicView && action === "progress" && method === "GET") return json(res, 200, transaction(db, () => {
      const { user } = access();
      const scope = { roomId, sessionId: roomId, actorId: user.id, visibility: "room" };
      const facts = progress(scope);
      return { ...facts, pendingCandidates: candidates.all({ roomId, rootId: null })
        .map(({ id, rootId }) => ({ id, rootId, title: work(roomId, id).title })),
        contributions: recentContributions(roomId), buildTasks: tasks.list(roomId).filter(task =>
          task.status !== "done" && task.status !== "cancelled").slice(0, 8) };
    }));
    if (action === "works" && method === "POST") {
      const input = await body(publicView ? z.union([directInput, draftInput.strict()]) : draftInput, workBodyLimit);
      const { room, user } = access();
      requireWriter(room);
      const result = input.direct
        ? await publishVersion(room, user, { ...input, access, fallbackTitle: input.baseId ? work(room.id, input.baseId).title : "人工贡献",
          draftFingerprint: tokenHash(JSON.stringify(["direct", input.baseId, input.text])) })
        : await publishDraft(room, user, input, access);
      return json(res, result.duplicate ? 200 : 201, { id: result.id });
    }
    const feedbackVersion = publicView && /^works\/([^/]+)\/feedback$/.exec(action ?? "")?.[1];
    if (feedbackVersion && method === "POST") {
      const input = await body(feedbackInput);
      const { room, user } = access();
      requireWriter(room);
      const result = addFeedback(room, user, feedbackVersion, input);
      return json(res, result.duplicate ? 200 : 201, { id: result.message.id });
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
        const result = await publishVersion(room, user, {
          clientId, text, baseId: edit.baseId, fallbackTitle: edit.title, draftFingerprint, access, source: "live_edit",
          checkTarget: () => { liveEdits.get(room.id, user.id, id); },
        });
        liveEdits.end(edit);
        return json(res, 201, { id: result.id });
      }
    }
    if (action === "operations") {
      if (method === "GET") return json(res, 200, { operations: operations.all(roomId)
        .filter(item => publicView || item.event !== "work.feedback").map(({ aiAssisted, ...item }) => ({
        ...item, status: item.status ?? "done",
        author: item.event === "work.auto" ? autoAuthor : item.author,
        ...(publicView && { aiAssisted: item.event === "work.auto" || Boolean(aiAssisted)
          || (item.status === "done" && !item.event && !item.submitted) }),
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
      const { messageId, expectedHeadVersionId, replaceStale } = await body(publicView ? adoptInput : confirm);
      const { room, user } = access();
      requireWriter(room);
      const adopting = publicView && messages.get(room.id, messageId)?.purpose === "operation";
      record(room, user, messageId, adopting ? () => checkAdopt(room.id, messageId, expectedHeadVersionId, replaceStale) : undefined);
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
    const renameId = /^works\/([0-9a-f-]+)$/.exec(action ?? "")?.[1];
    if (renameId && method === "PATCH") {
      const input = await body(renameInput);
      const { room, user } = access();
      requireWriter(room);
      return json(res, 200, renameWork(room, user, renameId, input));
    }
    const shareId = /^works\/([0-9a-f-]+)\/share$/.exec(action ?? "")?.[1];
    if (shareId && method === "POST") {
      await body(empty);
      const { room, user } = access();
      requireWriter(room);
      work(roomId, shareId);
      const token = artifacts.share(roomId, shareId, user.id);
      if (!token) fail("not_found");
      return json(res, 201, { url: `/api/shared/artifacts/${token}` });
    }
    if (shareId && method === "DELETE") {
      await body(empty);
      const { room } = access();
      requireWriter(room);
      work(roomId, shareId);
      artifacts.revokeShare(roomId, shareId);
      return res.writeHead(204).end();
    }
    const downloadId = /^works\/([0-9a-f-]+)\/download$/.exec(action ?? "")?.[1];
    if (downloadId && method === "GET") {
      work(roomId, downloadId);
      const artifact = artifacts.find(roomId, downloadId);
      if (!artifact) fail("not_found", "这个版本没有独立的作品文件");
      return artifacts.download(res, artifact, access);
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
    const sharedGoal = rooms.goal(room.id, revision);
    const goalIds = pins?.goalIds ?? confirmed.all(room.id).filter(row => !row.workRoot).slice(0, 8).map(row => row.id);
    const taskIds = pins?.taskIds ?? operations.all(room.id).filter(row => row.status === "streaming").slice(0, 8).map(row => row.id);
    const heads = pins?.heads ?? adopted.all(room.id).slice(0, 12);
    return {
      roomId: room.id, revision, ...(sharedGoal.text && { sharedGoal: { text: sharedGoal.text, revision: sharedGoal.revision } }),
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

  function artifactEventMessage(room, user, version, artifact) {
    const triggerId = messages.get(room.id, version.id)?.replyTo;
    const baseId = triggerId && messages.get(room.id, triggerId)?.data?.baseId;
    return messages.add(room.id, { kind: "system", authorId: user.id, purpose: "operation",
      replyTo: version.id, event: baseId ? "artifact.updated" : "artifact.created",
      data: { artifactId: workRootId(room.id, version.id), versionId: version.id, sourceMessageId: triggerId,
        runId: artifact.runId } });
  }

  function runArtifactInput(version, runId, text) {
    const baseId = messages.get(version.roomId, version.replyTo)?.data?.baseId;
    return { roomId: version.roomId, ownerId: version.author.id, requestId: version.id, source: "room_run", runId, text,
      changeSummary: baseId ? changedLines(work(version.roomId, baseId).text, text) : null };
  }

  return { serve, liveEdits, adoptedVersions: roomId => adopted.all(roomId),
    downloadSharedArtifact(token, res) {
      const artifact = artifacts.findShared(token);
      if (!artifact) fail("not_found", "分享链接无效或已撤销");
      return artifacts.download(res, artifact, () => {
        if (!artifacts.findShared(token)) fail("not_found", "分享链接无效或已撤销");
      });
    },
    async stageRunArtifact(version, runId, text) {
      requireWriter(rooms.requireMember(version.roomId, version.author.id));
      await artifacts.store(runArtifactInput(version, runId, text));
    },
    linkRunArtifact(version, runId, text) {
      // The completed Run certifies that the object was stored before its terminal commit.
      if (version.data?.artifactOutput !== true || artifacts.find(version.roomId, version.id)) return null;
      const artifact = artifacts.describe(runArtifactInput(version, runId, text));
      artifacts.link(version.id, artifact);
      const user = activeUser.get(version.author.id);
      return artifactEventMessage({ id: version.roomId }, user, version, artifact);
    },
    versionSummary(roomId, versionId) {
      const { id, title, author, origin, adopted, createdAt } = work(roomId, versionId);
      return { id, rootId: workRootId(roomId, versionId), title, author, origin, adopted, createdAt };
    },
    readContextFacts: progress,
    compareContext(scope, anchor) {
      const current = progress(scope);
      const goalChanged = rooms.goal(scope.roomId, current.revision).revision !== rooms.goal(scope.roomId, anchor.revision).revision
        || JSON.stringify(current.goals.map(goal => goal.id)) !== JSON.stringify(anchor.goalIds);
      const heads = current.adopted.map(({ rootId, versionId }) => ({ rootId, versionId }));
      const versionChanged = JSON.stringify(heads) !== JSON.stringify(anchor.heads);
      return goalChanged || versionChanged ? { goalChanged, versionChanged } : null;
    },
    readContextWorks(scope, pins) {
      const room = scopedRoom(scope);
      const versions = pins ?? stageVersions.all({ roomId: room.id, rootId: null, includeCandidates: 0 })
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
    async toolCandidate(scope, args, { toolCallId, runId, signal }, approved) {
      const room = scopedRoom(scope, "publish");
      const user = activeUser.get(scope.actorId);
      const draftFingerprint = tokenHash(JSON.stringify([args.baseId, args.expectedHead, args.text]));
      const result = await publishVersion(room, user, { clientId: `tool-${toolCallId}`, text: args.text,
        baseId: args.baseId, fallbackTitle: "共创候选", draftFingerprint, aiAssisted: true, source: "approved_tool", runId, checkTarget() {
          signal.throwIfAborted();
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
