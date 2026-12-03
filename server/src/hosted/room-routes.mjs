import { z } from "zod";
import { json } from "../shared/http.mjs";
import { postInput } from "./ai.mjs";
import { credentialsInput } from "./auth.mjs";
import { fail } from "./http.mjs";
import { roomAiSettings, roomDetail } from "./rooms.mjs";

const roomInput = z.object({ name: z.string() });
const role = z.enum(["editor", "viewer"]);
const roleInput = z.object({ role });
const inviteInput = roleInput.extend({ expiresIn: z.enum(["1d", "7d", "30d"]) });
const readInput = z.object({ seq: z.int().min(0) });
const emptyInput = z.object({});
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

export function createRoomRoutes({ auth, rooms, invites, messages, events, models, ai, content, files, config, autoSummary }) {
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
        const { name } = await body(roomInput);
        const { room, message } = rooms.create(authenticate().user, name);
        events.message(message);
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
    if (initial.room.private_chat && action !== undefined &&
      !["messages", "events", "read"].includes(action) &&
      !/^ai\/[^/]+\/(stop|retry|regenerate|select|feedback)$/.test(action)) fail("not_found");
    if (initial.room.private_chat && action === undefined && method !== "GET") fail("not_found");
    // A request can pause while reading its body. Mutations call access again
    // immediately before touching room state.
    if (action === "uploads" && method === "POST") {
      const file = await files.upload(req, initial, access);
      return json(res, 201, { file });
    }
    if (action === undefined) {
      if (method === "GET") {
        const { id, role, seq: rev } = initial.room;
        return json(res, 200, {
          room: roomDetail(initial.room), role, members: rooms.members(id), ...ai.page(initial.room), rev,
          ...roomAiSettings(initial.room, config.roomAiConcurrencyMax),
          ...(!initial.room.private_chat && { auto: autoSummary.status(initial.room) }),
        });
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
        return json(res, 200, ai.page(initial.room, before, limit));
      }
      if (method === "POST") {
        const input = await body(postInput);
        const { room, user } = access();
        const { duplicate, message, aiMessage } = ai.post(room, user, input);
        return json(res, duplicate ? 200 : 201, { message, aiMessage });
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
      return events.subscribe(roomId, initial, res, after, ai.snapshots(roomId), edits, ai.branchAfter(initial.room, after), auto);
    }
    if (action === "workbench") {
      if (method === "GET") return json(res, 200, { chat: rooms.getWorkbench(roomId, initial.user.id) });
      if (method === "POST") {
        await body(emptyInput);
        const { user } = access();
        return json(res, 200, { chat: rooms.openWorkbench(roomId, user) });
      }
    }
    const reply = action?.match(/^ai\/([^/]+)\/(stop|retry|regenerate|select)$/);
    if (reply && method === "POST") {
      await body(emptyInput);
      const { room, user } = access();
      const [, id, operation] = reply;
      if (operation === "retry" || operation === "regenerate") {
        return json(res, 201, ai.retry(room, user, id, operation === "regenerate"));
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
      events.message(changed.message);
      return json(res, 200, { member: changed.member });
    }
    if (memberId && method === "DELETE") {
      await body(emptyInput);
      const { room, user } = access();
      const removed = rooms.remove(room, user, memberId);
      events.kick(roomId, memberId, removed.reason);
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
    if (!initial.room.private_chat) return content.serve(action, { req, res, body, access, initial });
    fail("not_found");
  };
}
