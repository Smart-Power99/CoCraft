import { transaction } from "./db.mjs";

const windowSize = 512;

// Triggers write only public resource references, in the transaction that wrote the source.
// The head also detects a missing tail, even if every event has been deleted.
function append(room, kind, message = "NULL") {
  return `
    INSERT INTO room_event_heads(room_id,seq) SELECT ${room},1 WHERE true
      ON CONFLICT(room_id) DO UPDATE SET seq=seq+1;
    INSERT INTO room_events(room_id,seq,kind,message_id)
      SELECT room_id,seq,'${kind}',${message} FROM room_event_heads WHERE room_id=${room};
    DELETE FROM room_events WHERE room_id=${room}
      AND seq<=(SELECT seq-${windowSize} FROM room_event_heads WHERE room_id=${room});`;
}

export function createRoomJournal(db) {
  const publicMessage = "EXISTS(SELECT 1 FROM rooms WHERE id=NEW.room_id AND private_chat=0)";
  const output = `FROM agent_runs r JOIN messages m ON m.room_id=r.room_id AND m.id=r.client_request_id
    JOIN rooms ON rooms.id=r.room_id AND rooms.private_chat=0
    WHERE r.id=NEW.run_id AND r.visibility='room' AND r.session_id=r.room_id
      AND m.kind='ai' AND m.purpose IS NULL AND m.author_id=r.actor_id
      AND json_extract(m.data,'$.execution')='harness'`;
  transaction(db, () => db.exec(`
    CREATE TABLE IF NOT EXISTS room_event_heads (
      room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK(seq>0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS room_events (
      room_id TEXT NOT NULL REFERENCES room_event_heads(room_id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK(seq>0),
      kind TEXT NOT NULL CHECK(kind IN ('message','output','auto')),
      message_id TEXT,
      PRIMARY KEY(room_id,seq),
      CHECK ((kind='auto')=(message_id IS NULL))
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS room_events_message_insert AFTER INSERT ON messages
      WHEN ${publicMessage} BEGIN ${append("NEW.room_id", "message", "NEW.id")} END;
    CREATE TRIGGER IF NOT EXISTS room_events_message_update AFTER UPDATE OF rev ON messages
      WHEN NEW.rev<>OLD.rev AND ${publicMessage} BEGIN ${append("NEW.room_id", "message", "NEW.id")} END;
    CREATE TRIGGER IF NOT EXISTS room_events_auto_update AFTER UPDATE OF auto_enabled ON rooms
      WHEN NEW.private_chat=0 AND NEW.auto_enabled<>OLD.auto_enabled BEGIN ${append("NEW.id", "auto")} END;
    CREATE TRIGGER IF NOT EXISTS room_events_output_insert AFTER INSERT ON agent_events
      WHEN NEW.type='message.delta' AND json_extract(NEW.data,'$.payload.field')='text'
        AND EXISTS(SELECT 1 ${output})
      BEGIN ${append(`(SELECT r.room_id ${output})`, "output", `(SELECT m.id ${output})`)} END;
  `));

  const head = db.prepare("SELECT seq FROM room_event_heads WHERE room_id=?");
  const rows = db.prepare("SELECT seq,kind,message_id AS messageId FROM room_events WHERE room_id=? AND seq>? ORDER BY seq LIMIT ?");
  const watermark = roomId => head.get(roomId)?.seq ?? 0;
  return {
    watermark,
    // The caller pins this read and all projections to one SQLite snapshot.
    read(roomId, after) {
      const missing = watermark(roomId) - after;
      if (missing === 0) return [];
      if (missing < 0 || missing > windowSize) return null;
      const batch = rows.all(roomId, after, missing);
      if (batch.length !== missing || batch.some((event, i) => event.seq !== after + i + 1)) return null;
      return batch;
    },
  };
}
