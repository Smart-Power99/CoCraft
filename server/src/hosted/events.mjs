import { fail } from "./http.mjs";
import { publicRoomMessage } from "./room-view.mjs";

const connectionLimit = 6;
const backlogLimit = 16 * 1024 * 1024;

function frame(event, value, rev) {
  const id = rev === undefined ? "" : `id: ${rev}\n`;
  return `${id}event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
}

export function createEvents(messages, auth) {
  const byRoom = new Map();
  const byUser = new Map();

  function add(map, key, connection) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(connection);
  }

  function remove(map, key, connection) {
    const group = map.get(key);
    group?.delete(connection);
    if (group?.size === 0) map.delete(key);
  }

  function detach(connection) {
    clearTimeout(connection.pollTimer);
    remove(byRoom, connection.roomId, connection);
    remove(byUser, connection.userId, connection);
  }

  function end(connection, event) {
    detach(connection);
    connection.res.end(event);
  }

  function canSend(connection) {
    if (!auth.sessionActive(connection.idHash)) { end(connection); return false; }
    if (connection.authorize && !connection.authorize()) {
      end(connection, frame("revoked", { reason: "removed" }));
      return false;
    }
    return true;
  }

  function register(roomId, user, idHash, res, options) {
    if ((byUser.get(user.id)?.size ?? 0) >= connectionLimit) fail("rate_limited", "实时连接已达上限");
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store", "X-Accel-Buffering": "no",
    });
    res.write("retry: 3000\n\n");
    const connection = { roomId, userId: user.id, idHash, res, snapshotLengths: new Map(), ...options };
    add(byRoom, roomId, connection);
    add(byUser, user.id, connection);
    res.once("close", () => detach(connection));
    return connection;
  }

  function send(connection, event) {
    const { res } = connection;
    if (res.destroyed || res.writableEnded) return false;
    // The admin CLI can invalidate sessions through a separate DB connection.
    if (!canSend(connection)) return false;
    if (res.writableLength + Buffer.byteLength(event) > backlogLimit) {
      detach(connection);
      res.destroy();
      return false;
    }
    res.write(event);
    return true;
  }

  function sendInitial(connection, snapshots, edits, auto) {
    for (const { id, text, reasoning } of snapshots) {
      connection.snapshotLengths.set(id, { text: text.length, reasoning: (reasoning ?? "").length });
      send(connection, frame("snapshot", { id, text, ...(!connection.publicView && { reasoning }) }));
    }
    if (edits) send(connection, frame("work-edits", edits));
    if (auto) send(connection, frame("auto", auto));
  }

  const heartbeat = setInterval(() => {
    for (const group of byUser.values()) {
      for (const connection of group) send(connection, ": ping\n\n");
    }
  }, 20_000);
  heartbeat.unref();

  return {
    subscribe(roomId, { user, idHash }, res, after, snapshots = [], edits, branch, auto, options = {}) {
      const connection = register(roomId, user, idHash, res, options);
      const replay = branch ? [] : messages.replay(roomId, after);
      if (replay === null) return end(connection, frame("reset", { reason: "too_far_behind" }));
      if (branch) send(connection, frame("chat-branch", branch, branch.rev));
      const live = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]));
      for (const message of replay) {
        const current = { ...message, ...live.get(message.id) };
        send(connection, frame("message", connection.publicView || current.event?.startsWith("artifact.") ? publicRoomMessage(current) : current, message.rev));
      }
      sendInitial(connection, snapshots, edits, auto);
    },
    subscribeJournal(roomId, { user, idHash }, res, after, read, snapshots, edits, auto, authorize) {
      const connection = register(roomId, user, idHash, res, { journal: true, publicView: true, authorize });
      function poll(initial = false) {
        if (res.destroyed || res.writableEnded || !canSend(connection)) return;
        let batch;
        try { batch = read(after); }
        catch {
          if (canSend(connection)) end(connection, frame("reset", { reason: "room_history_unavailable" }));
          return;
        }
        if (batch === null) return end(connection, frame("reset", { reason: "room_history_unavailable" }));
        for (const event of batch) {
          if (!send(connection, frame("room-event", event, event.seq))) return;
          after = event.seq;
        }
        if (initial) sendInitial(connection, snapshots, edits, auto);
        if (!res.writableEnded && !res.destroyed) connection.pollTimer = setTimeout(poll, 100);
      }
      poll(true);
    },
    message(message, eventName = "message") {
      if (!message) return;
      const group = byRoom.get(message.roomId);
      if (!group) return;
      const event = frame(eventName, message, message.rev);
      let publicEvent;
      for (const connection of group) {
        if (connection.journal) continue;
        if (message.status !== "streaming") connection.snapshotLengths.delete(message.id);
        const publicView = connection.publicView || message.event?.startsWith("artifact.");
        if (publicView) publicEvent ??= frame(eventName, publicRoomMessage(message), message.rev);
        send(connection, publicView ? publicEvent : event);
      }
    },
    branch(roomId, branch) {
      const event = frame("chat-branch", branch, branch.rev);
      for (const connection of byRoom.get(roomId) ?? []) send(connection, event);
    },
    delta(roomId, id, field, text, offset, harness = false) {
      const event = field === "text" ? "delta" : "reasoning";
      for (const connection of byRoom.get(roomId) ?? []) {
        if ((connection.publicView && field === "reasoning") || (connection.journal && harness)) continue;
        const known = connection.snapshotLengths.get(id)?.[field] ?? 0;
        // A snapshot may already include part of the next merged delta.
        const skipped = Math.max(0, known - offset);
        const remainder = text.slice(skipped);
        if (remainder) send(connection, frame(event, { id, text: remainder, ...(connection.journal && { offset: offset + skipped }) }));
      }
    },
    workEdit(roomId, rootId, edit) {
      const event = frame("work-edit", { rootId, edit });
      for (const connection of byRoom.get(roomId) ?? []) send(connection, event);
    },
    broadcast(roomId, name, data) {
      const group = byRoom.get(roomId);
      if (!group) return;
      const event = frame(name, data);
      for (const connection of group) send(connection, event);
    },
    kick(roomId, userId, reason) {
      for (const connection of byUser.get(userId) ?? []) {
        if (connection.roomId === roomId) end(connection, frame("revoked", { reason }));
      }
    },
    closeSession(idHash) {
      for (const group of byUser.values()) {
        for (const connection of group) if (connection.idHash === idHash) end(connection);
      }
    },
    closeUserSessions(userId, keepIdHash) {
      for (const connection of byUser.get(userId) ?? []) {
        if (connection.idHash !== keepIdHash) end(connection);
      }
    },
    close() {
      clearInterval(heartbeat);
      for (const group of byUser.values()) for (const connection of group) end(connection);
    },
  };
}
