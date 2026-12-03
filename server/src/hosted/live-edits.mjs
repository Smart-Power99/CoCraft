import { fail } from "./http.mjs";

const leaseMs = 45_000;

function location(text, cursor) {
  const lines = text.split("\n");
  const index = text.slice(0, Math.min(cursor, text.length)).split("\n").length - 1;
  const section = lines.slice(0, index + 1).reverse().find(line => /^#{1,6}\s+\S/.test(line));
  return {
    line: index + 1,
    section: section?.replace(/^#{1,6}\s+/, "").trim().slice(0, 100) ?? "",
    preview: lines.slice(Math.max(0, index - 1), index + 3).join("\n").slice(0, 900),
  };
}

export function createLiveEdits(db, events) {
  const leases = new Map();
  const member = db.prepare("SELECT role FROM members WHERE room_id = ? AND user_id = ?");
  const status = ({ rootId, baseId, author, line, section, preview }) => ({ rootId, baseId, author, line, section, preview });

  function end(edit) {
    leases.delete(edit.id);
    events.workEdit(edit.roomId, edit.rootId, null);
  }

  function sweep() {
    const time = Date.now();
    for (const edit of leases.values()) {
      const role = member.get(edit.roomId, edit.userId)?.role;
      if (edit.expiresAt <= time || !role || role === "viewer") end(edit);
    }
  }

  const timer = setInterval(sweep, 5_000);
  timer.unref();

  function owned(roomId, userId, id) {
    sweep();
    const edit = leases.get(id);
    if (!edit || edit.roomId !== roomId || edit.userId !== userId) fail("work_edit_expired");
    return edit;
  }

  function reply(edit) {
    return { id: edit.id, title: edit.title, text: edit.text, baseId: edit.baseId, revision: edit.revision };
  }

  return {
    list(roomId) {
      sweep();
      return [...leases.values()].filter(edit => edit.roomId === roomId).map(status);
    },
    begin(roomId, user, id, rootId, work) {
      sweep();
      const existing = leases.get(id);
      if (existing) {
        if (existing.roomId !== roomId || existing.userId !== user.id || existing.baseId !== work.id) fail("work_edit_busy");
        existing.expiresAt = Date.now() + leaseMs;
        return reply(existing);
      }
      for (const edit of leases.values()) {
        if (edit.roomId === roomId && edit.rootId === rootId) fail("work_edit_busy", `${edit.author} 正在直接编辑这份作品`);
      }
      const edit = {
        id, roomId, rootId, userId: user.id, author: user.nickname, baseId: work.id, text: work.text, title: work.title,
        revision: 0, expiresAt: Date.now() + leaseMs, ...location(work.text, 0),
      };
      leases.set(id, edit);
      events.workEdit(roomId, rootId, status(edit));
      return reply(edit);
    },
    update(roomId, user, id, { text, cursor, revision }) {
      const edit = owned(roomId, user.id, id);
      edit.expiresAt = Date.now() + leaseMs;
      if (revision <= edit.revision) return;
      const next = location(text, cursor);
      const changed = next.line !== edit.line || next.section !== edit.section || next.preview !== edit.preview ||
        user.nickname !== edit.author;
      Object.assign(edit, next, { text, revision, author: user.nickname });
      if (changed) events.workEdit(roomId, edit.rootId, status(edit));
    },
    revokeWriter(roomId, userId) {
      for (const edit of leases.values()) if (edit.roomId === roomId && edit.userId === userId) end(edit);
    },
    get: owned,
    end,
    close() { clearInterval(timer); },
  };
}
