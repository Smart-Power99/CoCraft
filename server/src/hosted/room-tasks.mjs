import { randomUUID } from "node:crypto";
import { z } from "zod";
import { json } from "../shared/http.mjs";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { requireWriter } from "./rooms.mjs";

// 建造任务是房间业务对象：状态由成员命令推进，与 Run 状态无关；一个任务可关联多个 Run 与作品版本。
const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const createInput = z.strictObject({
  clientId, title: z.string().trim().min(1).max(120),
  baseVersionId: z.uuid().optional(), claim: z.boolean().optional(),
});
const expectedRevision = z.int().min(1);
const commandInput = z.strictObject({
  action: z.enum(["claim", "release", "join", "leave", "feedback", "resume", "complete", "cancel", "reopen"]),
  expectedRevision,
});
const linkInput = z.strictObject({ kind: z.enum(["version", "run"]), id: z.uuid(), expectedRevision });

const active = ["open", "in_progress", "needs_feedback"];
// to=undefined 表示状态不变；manage 表示只允许发起人、负责人或房主执行。
const commands = {
  claim: { from: active, text: "领取了任务" },
  release: { from: ["in_progress", "needs_feedback"], to: "open", text: "交还了任务" },
  join: { from: active, text: "参与了任务" },
  leave: { from: active, text: "退出了任务" },
  feedback: { from: ["in_progress"], to: "needs_feedback", text: "请大家反馈任务", manage: true },
  resume: { from: ["needs_feedback"], to: "in_progress", text: "继续推进任务", manage: true, participant: true },
  complete: { from: active, to: "done", text: "完成了任务", manage: true },
  cancel: { from: active, to: "cancelled", text: "取消了任务", manage: true },
  reopen: { from: ["done", "cancelled"], to: "open", text: "重新打开了任务", manage: true },
};

export function createRoomTasks({ db, rooms, messages, events, works }) {
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS room_tasks (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms(id),
      title TEXT NOT NULL,
      created_by TEXT NOT NULL REFERENCES users(id),
      client_id TEXT NOT NULL,
      assignee_id TEXT REFERENCES users(id),
      work_root TEXT REFERENCES messages(id),
      base_version_id TEXT REFERENCES messages(id),
      status TEXT NOT NULL CHECK(status IN ('open','in_progress','needs_feedback','done','cancelled')),
      revision INTEGER NOT NULL CHECK(revision>=1),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(room_id, created_by, client_id),
      CHECK((work_root IS NULL)=(base_version_id IS NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS room_tasks_by_room ON room_tasks(room_id, updated_at);
    CREATE TABLE IF NOT EXISTS room_task_members (
      task_id TEXT NOT NULL REFERENCES room_tasks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      joined_at TEXT NOT NULL,
      PRIMARY KEY(task_id, user_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS room_task_links (
      task_id TEXT NOT NULL REFERENCES room_tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('version','run')),
      ref_id TEXT NOT NULL,
      linked_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      PRIMARY KEY(task_id, kind, ref_id)
    ) STRICT;
  `));

  const taskColumns = `SELECT t.id, t.room_id AS roomId, t.title, t.status, t.revision, t.client_id AS clientId,
    t.work_root AS rootId, t.base_version_id AS baseVersionId, t.created_at AS createdAt, t.updated_at AS updatedAt,
    t.created_by AS creatorId, creator.nickname AS creatorName, t.assignee_id AS assigneeId, assignee.nickname AS assigneeName
    FROM room_tasks t JOIN users creator ON creator.id=t.created_by LEFT JOIN users assignee ON assignee.id=t.assignee_id`;
  const listTasks = db.prepare(`${taskColumns} WHERE t.room_id=?
    ORDER BY t.status IN ('done','cancelled'), t.updated_at DESC, t.rowid DESC LIMIT 50`);
  const getTask = db.prepare(`${taskColumns} WHERE t.room_id=? AND t.id=?`);
  const tasksForMember = db.prepare(`SELECT t.id, t.title, t.status, r.id AS roomId, r.name AS roomName
    FROM members m JOIN rooms r ON r.id=m.room_id AND r.private_chat=0
    JOIN room_tasks t ON t.room_id=r.id
    WHERE m.user_id=?1 AND m.role<>'viewer' AND t.status IN ('open','in_progress','needs_feedback')
      AND (t.created_by=?1 OR t.assignee_id=?1 OR EXISTS (
        SELECT 1 FROM room_task_members tm WHERE tm.task_id=t.id AND tm.user_id=?1
      ))
    ORDER BY t.updated_at DESC, t.rowid DESC LIMIT 12`);
  const byClient = db.prepare("SELECT id FROM room_tasks WHERE room_id=? AND created_by=? AND client_id=?");
  const creationAction = db.prepare(`SELECT json_extract(data,'$.taskAction') AS action FROM messages
    WHERE room_id=? AND event='task.created' AND json_extract(data,'$.taskId')=?`);
  const taskMembers = db.prepare(`SELECT u.id, u.nickname AS name FROM room_task_members m JOIN users u ON u.id=m.user_id
    WHERE m.task_id=? ORDER BY m.joined_at, m.rowid`);
  const taskLinks = db.prepare(`SELECT l.kind, l.ref_id AS id, l.created_at AS linkedAt, u.nickname AS linkedBy
    FROM room_task_links l JOIN users u ON u.id=l.linked_by WHERE l.task_id=? ORDER BY l.created_at, l.rowid`);
  const publicRun = db.prepare(`SELECT r.status, u.nickname AS actor FROM agent_runs r JOIN users u ON u.id=r.actor_id
    WHERE r.id=? AND r.room_id=? AND r.visibility='room' AND r.session_id=r.room_id`);
  const update = db.prepare(`UPDATE room_tasks SET status=?, assignee_id=?, revision=revision+1, updated_at=?
    WHERE id=? AND revision=?`);
  const touch = db.prepare("UPDATE room_tasks SET revision=revision+1, updated_at=? WHERE id=? AND revision=?");
  const join = db.prepare("INSERT OR IGNORE INTO room_task_members (task_id,user_id,joined_at) VALUES (?,?,?)");
  const leave = db.prepare("DELETE FROM room_task_members WHERE task_id=? AND user_id=?");
  const isMember = db.prepare("SELECT 1 FROM room_task_members WHERE task_id=? AND user_id=?");
  const link = db.prepare("INSERT OR IGNORE INTO room_task_links (task_id,kind,ref_id,linked_by,created_at) VALUES (?,?,?,?,?)");

  function view(row) {
    const links = taskLinks.all(row.id).map(({ kind, id, linkedAt, linkedBy }) => {
      if (kind === "version") {
        const { title, author, origin, adopted, createdAt } = works.versionSummary(row.roomId, id);
        return { kind, id, title, author, origin, adopted, createdAt, linkedAt, linkedBy };
      }
      const run = publicRun.get(id, row.roomId);
      return { kind, id, status: run?.status ?? null, author: run?.actor ?? "", linkedAt, linkedBy };
    });
    return {
      id: row.id, title: row.title, status: row.status, revision: row.revision,
      createdBy: { id: row.creatorId, name: row.creatorName },
      assignee: row.assigneeId ? { id: row.assigneeId, name: row.assigneeName } : null,
      participants: taskMembers.all(row.id).map(member => ({ ...member })),
      base: row.baseVersionId
        ? { versionId: row.baseVersionId, rootId: row.rootId, title: works.versionSummary(row.roomId, row.baseVersionId).title }
        : null,
      links, createdAt: row.createdAt, updatedAt: row.updatedAt,
    };
  }

  function load(roomId, taskId) {
    const row = getTask.get(roomId, taskId);
    if (!row) fail("not_found", "没有找到这项任务");
    return row;
  }

  function announce(room, user, row, event, text, extra = {}) {
    return messages.add(room.id, {
      kind: "system", authorId: user.id, event, text: `${user.nickname} ${text}「${row.title}」`,
      data: { taskId: row.id, title: row.title, ...extra },
    });
  }

  function mutate(room, user, taskId, revision, change) {
    const outcome = transaction(db, () => {
      const fresh = rooms.requireMember(room.id, user.id);
      requireWriter(fresh);
      const row = load(room.id, taskId);
      if (row.revision !== revision) fail("task_changed", undefined, { task: view(row) });
      const message = change(fresh, row);
      return { message, task: view(load(room.id, taskId)) };
    });
    events.message(outcome.message);
    return outcome.task;
  }

  function command(room, user, taskId, { action, expectedRevision: revision }) {
    const rule = commands[action];
    return mutate(room, user, taskId, revision, (fresh, row) => {
      if (!rule.from.includes(row.status)) fail("task_state");
      const assignee = row.assigneeId;
      if (rule.manage && ![row.creatorId, assignee].includes(user.id) && fresh.role !== "owner"
        && !(rule.participant && isMember.get(row.id, user.id))) fail("forbidden");
      let nextAssignee = assignee;
      if (action === "claim") {
        if (assignee && assignee !== user.id) fail("task_taken", undefined, { task: view(row) });
        if (assignee === user.id) fail("task_state", "你已经领取了这项任务");
        nextAssignee = user.id;
      }
      if (action === "release") {
        if (!assignee) fail("task_state", "这项任务还没有人领取");
        if (assignee !== user.id && fresh.role !== "owner") fail("forbidden");
        nextAssignee = null;
      }
      if (action === "reopen") nextAssignee = null;
      if (action === "join") {
        if (isMember.get(row.id, user.id)) fail("task_state", "你已经在参与这项任务");
        join.run(row.id, user.id, now());
      }
      if (action === "leave" && !leave.run(row.id, user.id).changes) fail("task_state", "你没有参与这项任务");
      const status = rule.to ?? (action === "claim" && row.status === "open" ? "in_progress" : row.status);
      update.run(status, nextAssignee, now(), row.id, row.revision);
      return announce(fresh, user, row, "task.changed", rule.text, { taskAction: action, taskStatus: status });
    });
  }

  function linkTarget(room, user, taskId, { kind, id, expectedRevision: revision }) {
    return mutate(room, user, taskId, revision, (fresh, row) => {
      if (row.status === "cancelled") fail("task_state");
      let label;
      if (kind === "version") label = works.versionSummary(room.id, id).title;
      else {
        const run = publicRun.get(id, room.id);
        if (!run) fail("not_found", "没有找到这个房间里的 AI 请求");
        label = `${run.actor} 的 AI 请求`;
      }
      if (!link.run(row.id, kind, id, user.id, now()).changes) fail("task_state", "这项成果已经关联到任务");
      touch.run(now(), row.id, row.revision);
      return announce(fresh, user, row, "task.linked", `把「${label}」关联到任务`,
        { taskAction: "link", linkKind: kind, ...(kind === "version" && { versionId: id }) });
    });
  }

  function create(room, user, { clientId: requestId, title, baseVersionId, claim }) {
    const outcome = transaction(db, () => {
      const fresh = rooms.requireMember(room.id, user.id);
      requireWriter(fresh);
      const existing = byClient.get(room.id, user.id, requestId);
      if (existing) {
        const row = load(room.id, existing.id);
        const started = creationAction.get(room.id, row.id)?.action === "start";
        if (row.title !== title || row.baseVersionId !== (baseVersionId ?? null) || started !== Boolean(claim)) {
          fail("invalid_input", "这次提交编号已被使用");
        }
        return { task: view(row), duplicate: true };
      }
      const rootId = baseVersionId ? works.versionSummary(room.id, baseVersionId).rootId : null;
      const id = randomUUID();
      const time = now();
      db.prepare(`INSERT INTO room_tasks (id,room_id,title,created_by,client_id,assignee_id,work_root,base_version_id,status,
        revision,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`)
        .run(id, room.id, title, user.id, requestId, claim ? user.id : null, rootId, baseVersionId ?? null,
          claim ? "in_progress" : "open", time, time);
      const row = load(room.id, id);
      const message = announce(fresh, user, row, "task.created", claim ? "开始了任务" : "创建了任务",
        { taskAction: claim ? "start" : "create", taskStatus: row.status });
      return { task: view(row), message };
    });
    if (outcome.message) events.message(outcome.message);
    return outcome;
  }

  return {
    list: roomId => listTasks.all(roomId).map(view),
    forMember: actorId => tasksForMember.all(actorId),
    async serve(action, { req, res, body, access }) {
      const { method } = req;
      if (action === "tasks" && method === "POST") {
        const input = await body(createInput);
        const { room, user } = access();
        const result = create(room, user, input);
        return json(res, result.duplicate ? 200 : 201, { task: result.task });
      }
      const detail = /^tasks\/([^/]+)$/.exec(action);
      if (detail && method === "GET") {
        const { room } = access();
        return json(res, 200, transaction(db, () => ({ task: view(load(room.id, detail[1])) })));
      }
      const path = /^tasks\/([0-9a-f-]{36})\/(commands|links)$/i.exec(action);
      if (path && method === "POST") {
        const [, taskId, kind] = path;
        const input = await body(kind === "commands" ? commandInput : linkInput);
        const { room, user } = access();
        const task = kind === "commands" ? command(room, user, taskId, input) : linkTarget(room, user, taskId, input);
        return json(res, 200, { task });
      }
      fail("not_found");
    },
  };
}
