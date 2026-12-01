import { randomUUID } from "node:crypto";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { userRef } from "./messages.mjs";

export const roleName = { owner: "房主", editor: "编辑", viewer: "只读" };
export const requireOwner = room => { if (room.role !== "owner") fail("forbidden"); };
export const requireWriter = room => { if (room.role === "viewer") fail("forbidden"); };

export function roomDetail({ id, name, owner_id: ownerId, created_at: createdAt }) {
  return { id, name, ownerId, createdAt };
}

const memberInfo = `SELECT u.id, u.nickname AS name, m.role, m.joined_at AS joinedAt
  FROM members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ?`;

const summaryInfo = `SELECT r.id, r.name, r.updated_at, membership.role,
    (SELECT count(*) FROM members WHERE room_id = r.id) AS member_count,
    last.kind, last.text, last.status, last.created_at, author.nickname AS author_name,
    EXISTS(SELECT 1 FROM messages m
      WHERE m.room_id = r.id AND m.seq > membership.last_read_seq
        AND m.author_id <> membership.user_id AND m.kind IN ('user', 'ai')) AS unread
  FROM members membership JOIN rooms r ON r.id = membership.room_id
  LEFT JOIN messages last ON last.id = (SELECT id FROM messages WHERE room_id = r.id ORDER BY seq DESC LIMIT 1)
  LEFT JOIN users author ON author.id = last.author_id
  WHERE membership.user_id = ?`;

const activeRoom = `SELECT r.*, m.role FROM rooms r
  LEFT JOIN members m ON m.room_id = r.id AND m.user_id = ? WHERE r.id = ?`;

// AI \u6d88\u606f\u6b63\u6587\u4e3a\u7a7a\u65f6\uff08\u751f\u6210\u4e2d\u3001\u5931\u8d25\u6216\u505c\u6b62\u5f97\u592a\u65e9\uff09\u7ed9\u4e00\u4e2a\u8bf4\u6cd5\uff0c\u4e0d\u8ba9\u5217\u8868\u53ea\u5269\u300cAI\uff1a\u300d
const emptyAiPreview = { streaming: "\u6b63\u5728\u56de\u590d\u2026", failed: "[\u56de\u590d\u5931\u8d25]", stopped: "[\u56de\u590d\u5df2\u505c\u6b62]" };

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
  const allSummaries = db.prepare(summaryInfo + " ORDER BY r.updated_at DESC, r.rowid DESC");
  const getMember = db.prepare(memberInfo + " AND m.user_id = ?");
  const listMembers = db.prepare(memberInfo + " ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.joined_at, m.user_id");
  const insertMember = db.prepare("INSERT INTO members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)");
  const rename = db.prepare("UPDATE rooms SET name = ? WHERE id = ?");
  const switchAuto = db.prepare("UPDATE rooms SET auto_organize = ?, auto_seq = seq WHERE id = ?");

  function requireMember(roomId, userId) {
    const room = membership.get(userId, roomId);
    if (!room) fail("not_found", "没有找到这个房间");
    if (!room.role) fail("not_member");
    return room;
  }

  function system(roomId, by, event, text, data) {
    return messages.add(roomId, { kind: "system", authorId: by.id, text, event, data });
  }

  function member(roomId, userId) {
    const row = getMember.get(roomId, userId);
    if (!row) fail("not_found", "没有找到这位房间成员");
    return { ...row };
  }

  return {
    requireMember,
    list: userId => allSummaries.all(userId).map(toSummary),
    members: roomId => listMembers.all(roomId).map(row => ({ ...row })),
    create(user, value) {
      const name = roomName(value);
      return transaction(db, () => {
        const id = randomUUID();
        const time = now();
        db.prepare("INSERT INTO rooms (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .run(id, name, user.id, time, time);
        insertMember.run(id, user.id, "owner", time);
        const by = userRef(user.id, user.nickname);
        const message = system(id, by, "room.created", `${by.name} 创建了房间`, { by });
        return { room: toSummary(oneSummary.get(user.id, id)), message };
      });
    },
    update(roomId, user, input) {
      return transaction(db, () => {
        const room = requireMember(roomId, user.id);
        requireOwner(room);
        const name = input.name === undefined ? room.name : roomName(input.name);
        const { autoOrganize } = input;
        const autoChanged = autoOrganize !== undefined && autoOrganize !== Boolean(room.auto_organize);
        const by = userRef(user.id, user.nickname);
        const timeline = [];
        if (name !== room.name) {
          rename.run(name, roomId);
          timeline.push(system(roomId, by, "room.renamed", `${by.name} 将房间改名为「${name}」`, { by, name }));
        }
        if (autoChanged) {
          // A settings change starts a new boundary for automatic edits.
          switchAuto.run(Number(autoOrganize), roomId);
          const action = autoOrganize ? "打开" : "关闭";
          timeline.push(system(roomId, by, "room.auto_organize_changed", `${by.name} ${action}了自动整理`, { by, autoOrganize }));
        }
        return { room: roomDetail({ ...room, name }), timeline, autoChanged };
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
