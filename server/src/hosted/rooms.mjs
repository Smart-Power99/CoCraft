import { randomUUID } from "node:crypto";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { userRef } from "./messages.mjs";

export const roleName = { owner: "房主", editor: "编辑", viewer: "只读" };
export const requireOwner = room => { if (room.role !== "owner") fail("forbidden"); };
export const requireWriter = room => { if (room.role === "viewer") fail("forbidden"); };

export function roomAiSettings(room, max) {
  const aiConcurrencyMax = room.private_chat ? 1 : max;
  return { aiConcurrency: Math.min(room.ai_concurrency, aiConcurrencyMax), aiConcurrencyMax };
}

export function roomDetail({ id, name, owner_id: ownerId, created_at: createdAt, private_chat: privateChat }) {
  return { id, name, ownerId, createdAt, ...(privateChat ? { privateChat: true } : {}) };
}

const memberInfo = `SELECT u.id, u.nickname AS name, m.role, m.joined_at AS joinedAt
  FROM members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ?`;

const summaryInfo = `SELECT r.id, r.name, r.updated_at, membership.role,
    (SELECT count(*) FROM members WHERE room_id = r.id) AS member_count,
    last.kind, last.text, last.status, last.created_at, author.nickname AS author_name,
    EXISTS(SELECT 1 FROM messages m
      WHERE m.room_id = r.id AND m.seq > membership.last_read_seq
        AND m.author_id <> membership.user_id AND m.kind IN ('user', 'ai') AND m.purpose IS NULL) AS unread
  FROM members membership JOIN rooms r ON r.id = membership.room_id
  LEFT JOIN messages last ON last.id = (SELECT id FROM messages WHERE room_id = r.id AND purpose IS NULL ORDER BY seq DESC LIMIT 1)
  LEFT JOIN users author ON author.id = last.author_id
  WHERE membership.user_id = ?`;

const activeRoom = `SELECT r.*, m.role,
  (r.private_chat = 1 AND NOT EXISTS (SELECT 1 FROM room_workbenches WHERE chat_id = r.id)) AS model_chat FROM rooms r
  LEFT JOIN members m ON m.room_id = r.id AND m.user_id = ? WHERE r.id = ?`;

// AI 消息正文为空时（生成中、失败或停止得太早）给一个说法，不让列表只剩「AI：」
const emptyAiPreview = { streaming: "正在回复…", failed: "[回复失败]", stopped: "[回复已停止]" };

function toSummary(row) {
  const text = row.text?.trim() ? row.text : row.kind === "ai" ? emptyAiPreview[row.status] ?? "" : row.text ?? "";
  const preview = text.replace(/\r\n|[\r\n\u2028\u2029]/g, " ");
  const authorName = row.kind === "ai" ? "AI" : row.kind === "user" ? row.author_name : null;
  return {
    id: row.id, name: row.name, role: row.role, memberCount: row.member_count,
    lastMessage: row.kind ? {
      kind: row.kind, authorName, preview: Array.from(preview).slice(0, 80).join(""), createdAt: row.created_at,
    } : null,
    updatedAt: row.updated_at, unread: Boolean(row.unread),
  };
}

function roomName(value) {
  const name = value.trim();
  if (!name || Array.from(name).length > 40) fail("invalid_input", "房间名须为 1–40 个字符");
  return name;
}

export function createRooms(db, messages) {
  const membership = db.prepare(activeRoom);
  const oneSummary = db.prepare(summaryInfo + " AND r.id = ?");
  const allSummaries = db.prepare(summaryInfo + " AND r.private_chat = 0 ORDER BY r.updated_at DESC, r.rowid DESC");
  const chats = db.prepare(`SELECT id, name FROM rooms WHERE owner_id = ? AND private_chat = 1
    AND NOT EXISTS (SELECT 1 FROM room_workbenches WHERE chat_id = rooms.id) ORDER BY updated_at DESC, rowid DESC`);
  const findWorkbench = db.prepare("SELECT chat_id AS id FROM room_workbenches WHERE room_id = ? AND user_id = ?");
  const workbenchParent = db.prepare("SELECT room_id AS roomId FROM room_workbenches WHERE chat_id = ? AND user_id = ?");
  const readDraft = db.prepare("SELECT text, base_id AS baseId, revision FROM room_workbench_drafts WHERE chat_id = ?");
  const writeDraft = db.prepare(`INSERT INTO room_workbench_drafts(chat_id, text, base_id, revision) VALUES (?, ?, ?, 1)
    ON CONFLICT(chat_id) DO UPDATE SET text = excluded.text, base_id = excluded.base_id, revision = revision + 1`);
  const linkWorkbench = db.prepare("INSERT INTO room_workbenches VALUES (?, ?, ?)");
  const insertChat = db.prepare("INSERT INTO rooms (id, name, owner_id, created_at, updated_at, private_chat) VALUES (?,?,?,?,?,1)");
  const getMember = db.prepare(memberInfo + " AND m.user_id = ?");
  const listMembers = db.prepare(memberInfo + " ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.joined_at, m.user_id");
  const insertMember = db.prepare("INSERT INTO members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)");
  const saveSettings = db.prepare("UPDATE rooms SET name = ?, ai_concurrency = ? WHERE id = ?");
  const goalChanges = db.prepare(`SELECT id,seq,data,created_at FROM messages
    WHERE room_id=? AND kind='system' AND event='room.goal_changed' AND seq<=?
    ORDER BY seq DESC LIMIT ?`);

  function requireMember(roomId, userId) {
    const room = membership.get(userId, roomId);
    if (!room || (room.private_chat && room.owner_id !== userId)) fail("not_found", "没有找到这条对话或房间");
    if (!room.role) fail("not_member");
    return room;
  }

  function system(roomId, by, event, text, data) {
    return messages.add(roomId, { kind: "system", authorId: by.id, text, event, data });
  }

  function changedGoal(row) {
    const { goal: text, by: editedBy } = JSON.parse(row.data);
    return { id: row.id, revision: row.seq, text, editedBy, editedAt: row.created_at };
  }

  function goal(roomId, through = Number.MAX_SAFE_INTEGER) {
    const row = goalChanges.get(roomId, through, 1);
    return row ? changedGoal(row) : { revision: 0, text: "" };
  }

  function appendGoal(roomId, user, text) {
    const by = userRef(user.id, user.nickname);
    return system(roomId, by, "room.goal_changed", text ? "更新了共同目标" : "清空了共同目标", { by, goal: text });
  }

  function member(roomId, userId) {
    const row = getMember.get(roomId, userId);
    if (!row) fail("not_found", "没有找到这位房间成员");
    return { ...row };
  }

  function createChat(user) {
    const id = randomUUID();
    const time = now();
    const name = "新对话";
    insertChat.run(id, name, user.id, time, time);
    insertMember.run(id, user.id, "owner", time);
    return { id, name };
  }

  return {
    requireMember,
    list: userId => allSummaries.all(userId).map(toSummary),
    chats: userId => chats.all(userId),
    createChat: user => transaction(db, () => createChat(user)),
    getWorkbench: (roomId, userId) => findWorkbench.get(roomId, userId) ?? null,
    getWorkbenchDraft: chatId => readDraft.get(chatId),
    saveWorkbenchDraft(roomId, userId, { text, baseId, revision }) {
      return transaction(db, () => {
        requireMember(roomId, userId);
        const chat = findWorkbench.get(roomId, userId);
        if (!chat) fail("not_found", "请先打开个人工作区");
        const saved = readDraft.get(chat.id);
        if (saved?.text === text && saved.baseId === baseId) return saved;
        if ((saved?.revision ?? 0) !== revision) fail("conflict", "另一个页面已保存新版。请先复制当前修改，再刷新查看新版。");
        writeDraft.run(chat.id, text, baseId);
        return readDraft.get(chat.id);
      });
    },
    workbenchRoom: (chatId, userId) => workbenchParent.get(chatId, userId)?.roomId,
    openWorkbench(roomId, user) {
      return transaction(db, () => {
        const existing = findWorkbench.get(roomId, user.id);
        if (existing) return existing;
        const { id } = createChat(user);
        linkWorkbench.run(roomId, user.id, id);
        return { id };
      });
    },
    members: roomId => listMembers.all(roomId).map(row => ({ ...row })),
    create(user, value, initialGoal) {
      const name = roomName(value);
      return transaction(db, () => {
        const id = randomUUID();
        const time = now();
        db.prepare("INSERT INTO rooms (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .run(id, name, user.id, time, time);
        insertMember.run(id, user.id, "owner", time);
        const by = userRef(user.id, user.nickname);
        const changes = [system(id, by, "room.created", `${by.name} 创建了房间`, { by })];
        if (initialGoal) changes.push(appendGoal(id, user, initialGoal));
        return { room: toSummary(oneSummary.get(user.id, id)), changes };
      });
    },
    goal,
    goalHistory(roomId, before = Number.MAX_SAFE_INTEGER) {
      const history = goalChanges.all(roomId, before - 1, 21).map(changedGoal);
      const page = history.slice(0, 20);
      return { history: page, nextBefore: history.length > page.length ? page.at(-1).revision : null };
    },
    setGoal(roomId, user, { text, expectedRevision }) {
      return transaction(db, () => {
        const room = requireMember(roomId, user.id);
        if (room.private_chat) fail("not_found");
        requireOwner(room);
        const current = goal(roomId);
        if (current.revision !== expectedRevision) fail("goal_changed", undefined, { current });
        if (current.text === text) return { goal: current };
        const message = appendGoal(roomId, user, text);
        return { message, goal: goal(roomId) };
      });
    },
    update(room, user, input) {
      requireOwner(room);
      const name = input.name === undefined ? room.name : roomName(input.name);
      const aiConcurrency = input.aiConcurrency ?? room.ai_concurrency;
      const rename = name !== room.name;
      const changeConcurrency = aiConcurrency !== room.ai_concurrency;
      if (!rename && !changeConcurrency) return { room, changes: [] };
      return transaction(db, () => {
        saveSettings.run(name, aiConcurrency, room.id);
        const by = userRef(user.id, user.nickname);
        const changes = [];
        if (rename) changes.push(system(room.id, by, "room.renamed", `${by.name} 将房间改名为「${name}」`, { by, name }));
        if (changeConcurrency) changes.push(system(room.id, by, "room.ai_concurrency_changed",
          `${by.name} 将 AI 同时回答数设为 ${aiConcurrency}`, { by, aiConcurrency }));
        return { room: { ...room, name, ai_concurrency: aiConcurrency }, changes };
      });
    },
    markRead(room, userId, seq) {
      db.prepare("UPDATE members SET last_read_seq = max(last_read_seq, ?) WHERE room_id = ? AND user_id = ?")
        .run(Math.min(seq, room.seq), room.id, userId);
    },
    addMember(roomId, user, invitedBy, role) {
      insertMember.run(roomId, user.id, role, now());
      const joined = userRef(user.id, user.nickname);
      return system(roomId, joined, "member.joined", `${joined.name} 加入了房间`, { user: joined, invitedBy, role });
    },
    changeRole(room, user, requestedId, role) {
      requireOwner(room);
      const target = member(room.id, requestedId);
      if (target.role === "owner") fail("forbidden");
      if (target.role === role) return { member: target };
      return transaction(db, () => {
        db.prepare("UPDATE members SET role = ? WHERE room_id = ? AND user_id = ?").run(role, room.id, requestedId);
        const by = userRef(user.id, user.nickname);
        const changed = userRef(target.id, target.name);
        const message = system(room.id, by, "member.role_changed", `${by.name} 将 ${target.name} 的角色改为${roleName[role]}`,
          { user: changed, by, role });
        return { member: { ...target, role }, message };
      });
    },
    remove(room, user, requestedId) {
      const leaving = requestedId === user.id;
      if (leaving && room.role === "owner") fail("owner_cannot_leave");
      if (!leaving) requireOwner(room);
      const target = member(room.id, requestedId);
      return transaction(db, () => {
        db.prepare("DELETE FROM members WHERE room_id = ? AND user_id = ?").run(room.id, requestedId);
        const by = userRef(user.id, user.nickname);
        const removed = userRef(target.id, target.name);
        return leaving
          ? { reason: "left", message: system(room.id, by, "member.left", `${by.name} 离开了房间`, { user: removed }) }
          : { reason: "removed", message: system(room.id, by, "member.removed", `${by.name} 将 ${target.name} 移出了房间`,
            { user: removed, by }) };
      });
    },
  };
}
