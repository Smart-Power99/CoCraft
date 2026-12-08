import { activeRunViews, readSnapshot } from "./run-views.mjs";
import { z } from "zod";
import { json } from "../shared/http.mjs";
import { postInput } from "./ai.mjs";
import { credentialsInput } from "./auth.mjs";
import { fail } from "./http.mjs";
import { publicRoomMessage } from "./room-view.mjs";
import { roomAiSettings, roomDetail } from "./rooms.mjs";

const goalText = z.string().trim().max(500);
const roomInput = z.object({ name: z.string() });
const roomWithGoal = roomInput.extend({ goal: goalText.optional() });
const updateGoal = z.strictObject({ text: goalText, expectedRevision: z.int().min(0) });
const role = z.enum(["editor", "viewer"]);
const roleInput = z.object({ role });
const inviteInput = roleInput.extend({ expiresIn: z.enum(["1d", "7d", "30d"]) });
const readInput = z.object({ seq: z.int().min(0) });
const emptyInput = z.object({});
const privateDraftInput = z.strictObject({ text: z.string().max(30_000), baseId: z.uuid().nullable(), revision: z.int().nonnegative() });
const feedbackInput = z.object({ vote: z.enum(["up", "down"]).nullable() });
const autoInput = z.object({ enabled: z.boolean() });
const undoAutoInput = z.object({ versionId: z.uuid() });

function queryInteger(value, field, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    fail("invalid_input", `字段 ${field} 的格式或数值无效`);
  }
  return number;
}

export function createRoomRoutes({ db, auth, rooms, invites, messages, events, models, ai, content, files, config, autoSummary, roomJournal, roomTasks }) {
  const roomPatchInput = z.object({
    name: z.string().optional(),
    aiConcurrency: z.int().min(1).max(config.roomAiConcurrencyMax).optional(),
  }).refine(({ name, aiConcurrency }) => name !== undefined || aiConcurrency !== undefined);

  return async function route({ path, url, req, res, body, authenticate, network }) {
    const { method } = req;
    if (path === "/api/rooms") {
      if (method === "GET") {
        const list = rooms.list(authenticate().user.id);
        for (const { id, lastMessage } of list) {
          if (lastMessage?.kind === "user" && !lastMessage.preview) lastMessage.preview = messages.imagePreview(id);
        }
        return json(res, 200, { rooms: list });
      }
      if (method === "POST") {
        const { name, goal } = await body(config.harnessEnabled ? roomWithGoal : roomInput);
        const { room, changes } = rooms.create(authenticate().user, name, goal);
        for (const message of changes) events.message(message);
        return json(res, 201, { room });
      }
    }

    const inviteRoute = path.match(/^\/api\/invites\/([^/]+)(?:\/(accept|register))?$/);
    if (inviteRoute) {
      const [, token, action] = inviteRoute;
      if (!action && method === "GET") {
        const identity = auth.optional(req, res, network);
        return json(res, 200, { invite: invites.preview(token, identity?.user.id) });
      }
      if (action === "accept" && method === "POST") {
        await body(emptyInput);
        const { roomId, message } = invites.accept(token, authenticate().user);
        events.message(message);
        return json(res, 200, { roomId });
      }
      if (action === "register" && method === "POST") {
        const { roomId, user, session, message } = await invites.register(token, await body(credentialsInput), network.ip);
        events.message(message);
        auth.setCookie(res, network, session);
        return json(res, 201, { roomId, me: models.me(user) });
      }
    }

    const roomRoute = path.match(/^\/api\/rooms\/([^/]+)(?:\/(.*))?$/);
    if (!roomRoute) fail("not_found");
    const [, roomId, action] = roomRoute;
    const access = () => {
      const identity = authenticate();
      return { ...identity, room: rooms.requireMember(roomId, identity.user.id) };
    };
    const initial = access();
    const sharedJournal = roomJournal && !initial.room.private_chat ? roomJournal : null;
    const projectPage = page => sharedJournal ? { ...page, messages: page.messages.map(publicRoomMessage) } : page;
    const messageRoute = action?.match(/^messages\/([0-9a-f-]+)(?:\/(select))?$/i);
    if (initial.room.private_chat && action !== undefined && !messageRoute &&
      !["messages", "events", "read"].includes(action) &&
      !(action === "uploads" && method === "POST" && config.harnessEnabled) &&
      !/^ai\/[^/]+\/(stop|retry|regenerate|select|feedback)$/.test(action)) fail("not_found");
    if (initial.room.private_chat && action === undefined && method !== "GET") fail("not_found");
    if (sharedJournal && action === "goal") {
      if (method === "GET") return json(res, 200, readSnapshot(db, () => {
        access();
        const before = queryInteger(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER, "before", 1);
        return { goal: rooms.goal(roomId), ...rooms.goalHistory(roomId, before) };
      }));
      if (method === "PATCH") {
        const input = await body(updateGoal);
        const { user } = access();
        const saved = rooms.setGoal(roomId, user, input);
        if (saved.message) events.message(saved.message);
        return json(res, 200, { goal: saved.goal });
      }
    }
    if (sharedJournal && /^tasks(\/|$)/.test(action ?? "")) return roomTasks.serve(action, { req, res, body, access });
    // A request can pause while reading its body. Mutations call access again
    // immediately before touching room state.
    if (action === "uploads" && method === "POST") {
      const file = await files.upload(req, initial, access);
      return json(res, 201, { file });
    }
    if (action === undefined) {
      if (method === "GET") {
        const snapshot = readSnapshot(db, () => {
          const room = rooms.requireMember(roomId, initial.user.id);
          const { id, role, seq: rev } = room;
          return { room: roomDetail(room), role, members: rooms.members(id), ...projectPage(ai.page(room)), rev,
            ...roomAiSettings(room, config.roomAiConcurrencyMax),
            ...(config.harnessEnabled && { runApi: true, activeRuns: activeRunViews(db, messages, room) }),
            ...(sharedJournal && { roomEventSeq: sharedJournal.watermark(id), adoptedVersions: content.adoptedVersions(id) }),
            ...(!room.private_chat && { auto: autoSummary.status(room) }),
          };
        });
        return json(res, 200, snapshot);
      }
      if (method === "PATCH") {
        const input = await body(roomPatchInput);
        const { room, user } = access();
        const updated = rooms.update(room, user, input);
        for (const message of updated.changes) events.message(message);
        return json(res, 200, {
          room: roomDetail(updated.room),
          ...(input.aiConcurrency !== undefined && roomAiSettings(updated.room, config.roomAiConcurrencyMax)),
        });
      }
    }
    if (action === "auto" && method === "PUT") {
      const { enabled } = await body(autoInput);
      const { room } = access();
      return json(res, 200, autoSummary.setEnabled(room, enabled));
    }
    if (action === "auto/undo" && method === "POST") {
      const { versionId } = await body(undoAutoInput);
      const { room, user } = access();
      autoSummary.undo(room, user, versionId);
      return res.writeHead(204).end();
    }
    if (action === "messages") {
      if (method === "GET") {
        const before = queryInteger(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER, "before", 1);
        const limit = queryInteger(url.searchParams.get("limit") ?? "50", "limit", 1, 100);
        return json(res, 200, projectPage(ai.page(initial.room, before, limit)));
      }
      if (method === "POST") {
        const input = await body(postInput);
        const { room, user } = access();
        const { duplicate, message, aiMessage } = ai.post(room, user, input);
        return json(res, duplicate ? 200 : 201, {
          message: sharedJournal ? publicRoomMessage(message) : message,
          aiMessage: sharedJournal && aiMessage ? publicRoomMessage(aiMessage) : aiMessage,
        });
      }
    }
    if (messageRoute) {
      const [, id, operation] = messageRoute;
      if (!operation && method === "GET") {
        const message = ai.messageView(initial.room, id);
        return json(res, 200, { message: sharedJournal ? publicRoomMessage(message) : message });
      }
      if (operation === "select" && method === "POST") {
        await body(emptyInput);
        const { room, user } = access();
        return json(res, 200, ai.selectQuestionBranch(room, user, id));
      }
    }
    if (action === "read" && method === "POST") {
      const input = await body(readInput);
      const { room, user } = access();
      rooms.markRead(room, user.id, input.seq);
      return res.writeHead(204).end();
    }
    if (action === "events" && method === "GET") {
      const after = queryInteger(req.headers["last-event-id"] || (url.searchParams.get("after") ?? "0"), "after");
      const edits = !initial.room.private_chat && url.searchParams.get("workEdits") === "1"
        ? content.liveEdits.list(roomId) : undefined;
      const auto = initial.room.private_chat ? undefined : autoSummary.status(initial.room);
      const authorize = () => {
        try { rooms.requireMember(roomId, initial.user.id); return true; }
        catch (error) { if ([403, 404].includes(error.status)) return false; throw error; }
      };
      if (url.searchParams.get("cursor") === "room") {
        if (!sharedJournal) fail("not_found");
        const read = cursor => readSnapshot(db, () => {
          const room = rooms.requireMember(roomId, initial.user.id);
          const rows = sharedJournal.read(roomId, cursor);
          if (!rows) return null;
          const newest = new Map();
          const touched = new Set();
          for (const row of rows) {
            newest.set(row.messageId, row.seq);
            if (row.kind === "message") touched.add(row.messageId);
          }
          const frames = rows.map(row => {
            const entry = { roomId, seq: row.seq, kind: row.kind, ...(row.messageId && { messageId: row.messageId }) };
            if (newest.get(row.messageId) !== row.seq) return entry;
            if (row.kind === "auto") return { ...entry, auto: autoSummary.status(room) };
            const record = messages.get(roomId, row.messageId);
            if (!record) throw new Error("Room event references an unavailable message");
            const adoption = ["work.adopted", "work.unadopted", "work.auto", "work.auto.undone"].includes(record.event)
              ? { adoptedVersions: content.adoptedVersions(roomId) } : {};
            if (record.purpose) return { ...entry, contentRev: record.rev, ...adoption };
            const msg = publicRoomMessage(ai.messageView(room, record.id));
            if (row.kind === "output" && !touched.has(row.messageId)) {
              return { ...entry, output: { id: msg.id, text: msg.text } };
            }
            return { ...entry, message: msg, ...adoption };
          });
          const progress = frames.findLast(frame => frame.contentRev !== undefined);
          if (progress) progress.activeRuns = activeRunViews(db, messages, room);
          return frames;
        });
        return events.subscribeJournal(roomId, initial, res, after, read,
          ai.snapshots(roomId, { legacyOnly: true }), edits, auto, authorize);
      }
      return events.subscribe(roomId, initial, res, after, ai.snapshots(roomId), edits, ai.branchAfter(initial.room, after), auto,
        sharedJournal ? { publicView: true, authorize } : {});
    }
    if (action === "workbench") {
      if (method === "GET" || method === "POST") {
        let chat;
        if (method === "GET") chat = rooms.getWorkbench(roomId, initial.user.id);
        else {
          await body(emptyInput);
          chat = rooms.openWorkbench(roomId, access().user);
        }
        const draft = chat && rooms.getWorkbenchDraft(chat.id);
        return json(res, 200, { chat, ...(draft && { draft }) });
      }
    }
    if (action === "workbench/draft" && method === "PUT") {
      const input = await body(privateDraftInput, 192 * 1024);
      const { user } = access();
      if (input.baseId) content.readVersionForMember(roomId, user.id, input.baseId);
      return json(res, 200, rooms.saveWorkbenchDraft(roomId, user.id, input));
    }
    const reply = action?.match(/^ai\/([^/]+)\/(stop|retry|regenerate|select)$/);
    if (reply && method === "POST") {
      await body(emptyInput);
      const { room, user } = access();
      const [, id, operation] = reply;
      if (operation === "retry" || operation === "regenerate") {
        const result = ai.retry(room, user, id, operation === "regenerate");
        return json(res, 201, sharedJournal ? { ...result, aiMessage: publicRoomMessage(result.aiMessage) } : result);
      }
      if (operation === "select") return json(res, 200, ai.selectBranch(room, user, id));
      await ai.stop(room, user, id);
      return json(res, 202, {});
    }
    const feedbackId = action?.match(/^ai\/([^/]+)\/feedback$/)?.[1];
    if (feedbackId && method === "PUT") {
      const { vote } = await body(feedbackInput);
      const { room, user } = access();
      return json(res, 200, { message: ai.feedback(room, user, feedbackId, vote) });
    }
    if (action === "invites") {
      if (method === "GET") return json(res, 200, { invites: invites.list(initial.room, initial.user.id) });
      if (method === "POST") {
        const input = await body(inviteInput);
        const { room, user } = access();
        return json(res, 201, { invite: invites.create(room, user, input) });
      }
    }
    const memberId = action?.match(/^members\/([^/]+)$/)?.[1];
    if (memberId && method === "PATCH") {
      const input = await body(roleInput);
      const { room, user } = access();
      const changed = rooms.changeRole(room, user, memberId, input.role);
      if (sharedJournal && input.role === "viewer" && changed.message) {
        ai.revokeWriter(roomId, memberId);
        content.liveEdits.revokeWriter(roomId, memberId);
      }
      events.message(changed.message);
      return json(res, 200, { member: changed.member });
    }
    if (memberId && method === "DELETE") {
      await body(emptyInput);
      const { room, user } = access();
      const removed = rooms.remove(room, user, memberId);
      events.kick(roomId, memberId, removed.reason);
      if (sharedJournal) {
        ai.revokeWriter(roomId, memberId);
        content.liveEdits.revokeWriter(roomId, memberId);
      }
      events.message(removed.message);
      return res.writeHead(204).end();
    }
    const inviteId = action?.match(/^invites\/([^/]+)$/)?.[1];
    if (inviteId && method === "DELETE") {
      await body(emptyInput);
      const { room, user } = access();
      invites.revoke(room, user.id, inviteId);
      return res.writeHead(204).end();
    }
    if (!initial.room.private_chat) return content.serve(action, { req, res, url, body, access, initial, publicView: Boolean(sharedJournal) });
    fail("not_found");
  };
}
