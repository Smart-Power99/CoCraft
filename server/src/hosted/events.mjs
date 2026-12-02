import { fail } from "./http.mjs";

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
    remove(byRoom, connection.roomId, connection);
    remove(byUser, connection.userId, connection);
  }

  function end(connection, event) {
    detach(connection);
    connection.res.end(event);
  }

  function send(connection, event) {
    const { res } = connection;
    if (res.destroyed || res.writableEnded) return;
    // The admin CLI can invalidate sessions through a separate DB connection.
    if (!auth.sessionActive(connection.idHash)) return end(connection);
    if (res.writableLength + Buffer.byteLength(event) > backlogLimit) {
      detach(connection);
      res.destroy();
      return;
    }
    res.write(event);
  }

  const heartbeat = setInterval(() => {
    for (const group of byUser.values()) {
      for (const connection of group) send(connection, ": ping\n\n");
    }
  }, 20_000);
  heartbeat.unref();

  return {
    subscribe(roomId, { user, idHash }, res, after, snapshots = [], edits, branch) {
      if ((byUser.get(user.id)?.size ?? 0) >= connectionLimit) fail("rate_limited", "实时连接已达上限");
      const replay = branch ? [] : messages.replay(roomId, after);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store", "X-Accel-Buffering": "no",
      });
      res.write("retry: 3000\n\n");
      if (replay === null) return res.end(frame("reset", { reason: "too_far_behind" }));

      const connection = { roomId, userId: user.id, idHash, res, snapshotLengths: new Map() };
      add(byRoom, roomId, connection);
      add(byUser, user.id, connection);
      res.once("close", () => detach(connection));
      if (branch) send(connection, frame("chat-branch", branch, branch.rev));
      // A synchronous replay and registration leaves no gap for live mutations.
      const liveText = new Map(snapshots.map(({ id, text }) => [id, text]));
      for (const message of replay) {
        const text = liveText.get(message.id);
        send(connection, frame("message", text === undefined ? message : { ...message, text }, message.rev));
      }
      for (const snapshot of snapshots) {
        connection.snapshotLengths.set(snapshot.id, snapshot.text.length);
        send(connection, frame("snapshot", snapshot));
      }
      if (edits) send(connection, frame("work-edits", edits));
    },
    message(message, eventName = "message") {
      if (!message) return;
      const group = byRoom.get(message.roomId);
      if (!group) return;
      const event = frame(eventName, message, message.rev);
      for (const connection of group) {
        if (message.status !== "streaming") connection.snapshotLengths.delete(message.id);
        send(connection, event);
      }
    },
    branch(roomId, branch) {
      const event = frame("chat-branch", branch, branch.rev);
      for (const connection of byRoom.get(roomId) ?? []) send(connection, event);
    },
    delta(roomId, id, text, offset) {
      for (const connection of byRoom.get(roomId) ?? []) {
        const known = connection.snapshotLengths.get(id) ?? 0;
        // A snapshot may already include part of the next merged delta.
        const remainder = text.slice(Math.max(0, known - offset));
        if (known <= offset + text.length) connection.snapshotLengths.delete(id);
        if (remainder) send(connection, frame("delta", { id, text: remainder }));
      }
    },
    workEdit(roomId, rootId, edit) {
      const event = frame("work-edit", { rootId, edit });
      for (const connection of byRoom.get(roomId) ?? []) send(connection, event);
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
