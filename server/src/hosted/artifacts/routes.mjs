import { z } from "zod";
import { json } from "../../shared/http.mjs";
import { fail, payload } from "../http.mjs";
import { requireWriter } from "../rooms.mjs";
import { isBlockId } from "./blocks.mjs";
import { createPresence } from "./presence.mjs";
import { createArtifactService, versionMessageLimit } from "./service.mjs";

const titleInput = z.object({ title: z.string() });
const createInput = titleInput.extend({ source: z.enum(["empty", "chat"]) });
const revertInput = z.object({ n: z.int().min(1) });
const draftInput = titleInput.extend({ baseVersionId: z.string().min(1), blocks: z.unknown() });
const resolution = z.union([z.enum(["mine", "theirs"]), z.object({ type: z.string(), text: z.string() })]);
const rebaseInput = z.object({ resolutions: z.record(z.string().refine(isBlockId), resolution).optional() });
const versionMessage = z.string().trim().refine(text => text.length <= versionMessageLimit
  || (text.length <= 2 * versionMessageLimit && Array.from(text).length <= versionMessageLimit));
const pushInput = rebaseInput.extend({ expectedHead: z.string().min(1), message: versionMessage.optional() });
const emptyInput = z.object({});
const presenceInput = z.object({
  artifactId: z.string().min(1).nullable(),
  view: z.string().refine(view => view === "head" || view === "draft"
    || /^(?:draft|proposal):[^/:]+$/.test(view)
    || (/^version:[1-9]\d*$/.test(view) && Number.isSafeInteger(Number(view.slice(8))))),
  blockId: z.string().refine(isBlockId).nullable(),
  activity: z.enum(["viewing", "editing", "ai"]),
});
// Full snapshots and conflict replacements have a larger JSON budget than chat requests.
const snapshotBodyLimit = 64 * 1024 * 1024;

function positiveInteger(value, field, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || n > max) {
    fail("invalid_input", `字段 ${field} 的格式或数值无效`);
  }
  return n;
}

export function createArtifactRoutes({ db, rooms, messages, events, presenceTtlMs, signal }) {
  const presence = createPresence({ rooms, events, signal, ttlMs: presenceTtlMs });
  const artifacts = createArtifactService({ db, rooms, messages, events, presence });

  return async function route({ path, url, req, res, body, authenticate }) {
    const { method } = req;
    const { user } = authenticate();
    const roomRoute = path.match(/^\/api\/rooms\/([^/]+)\/(artifacts|presence)$/);
    if (roomRoute) {
      const [, roomId, action] = roomRoute;
      const room = rooms.requireMember(roomId, user.id);
      if (action === "presence" && method === "POST") {
        const input = await body(presenceInput);
        artifacts.updatePresence(roomId, authenticate().user, input);
        return res.writeHead(204).end();
      }
      if (action === "artifacts" && method === "GET") return json(res, 200, artifacts.list(roomId));
      if (action === "artifacts" && method === "POST") {
        requireWriter(room);
        const input = await body(createInput);
        return json(res, 201, artifacts.create(roomId, authenticate().user, input));
      }
      fail("not_found");
    }

    const match = path.match(/^\/api\/artifacts\/([^/]+)(?:\/(.*))?$/);
    if (!match) fail("not_found");
    const [, artifactId, action] = match;
    const access = artifacts.access(artifactId, user.id);
    const { artifact, room } = access;

    if (method === "GET") {
      if (action === undefined) return json(res, 200, artifacts.detail(access, user.id));
      if (action === "versions") {
        const before = positiveInteger(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER, "before");
        const limit = positiveInteger(url.searchParams.get("limit") ?? "50", "limit", 100);
        return json(res, 200, artifacts.pageVersions(artifact, before, limit));
      }
      const versionNumber = action.match(/^versions\/([^/]+)$/)?.[1];
      if (versionNumber) return json(res, 200, artifacts.versionDetail(artifact, positiveInteger(versionNumber, "n")));
      if (action === "diff") {
        return json(res, 200, artifacts.diff(artifact, user.id, url.searchParams.get("from"), url.searchParams.get("to")));
      }
      if (action === "blame") return json(res, 200, artifacts.blame(artifact));
      const draftUser = action.match(/^drafts\/([^/]+)$/)?.[1];
      if (draftUser) return json(res, 200, artifacts.watchDraft(artifact, draftUser, user.id));
    }
    if (method === "PATCH" && action === undefined) {
      requireWriter(room);
      const { title } = await body(titleInput);
      return json(res, 200, artifacts.rename(artifactId, authenticate().user, title));
    }
    if (method === "POST" && action === "revert") {
      requireWriter(room);
      const { n } = await body(revertInput);
      return json(res, 201, artifacts.revert(artifactId, authenticate().user, n));
    }
    const undoNumber = action?.match(/^versions\/([^/]+)\/undo$/)?.[1];
    if (method === "POST" && undoNumber) {
      requireWriter(room);
      const n = positiveInteger(undoNumber, "n");
      const input = await payload(req, rebaseInput, snapshotBodyLimit);
      return json(res, 201, artifacts.undo(artifactId, authenticate().user, n, input));
    }
    if (action === "draft" && method === "PUT") {
      requireWriter(room);
      const input = await payload(req, draftInput, snapshotBodyLimit);
      return json(res, 200, artifacts.saveDraft(artifactId, authenticate().user, input));
    }
    if (action === "draft" && method === "DELETE") {
      requireWriter(room);
      await body(emptyInput);
      artifacts.discardDraft(artifactId, authenticate().user);
      return res.writeHead(204).end();
    }
    if (action === "push" && method === "POST") {
      requireWriter(room);
      const input = await payload(req, pushInput, snapshotBodyLimit);
      return json(res, 201, artifacts.push(artifactId, authenticate().user, input));
    }
    if (action === "rebase" && method === "POST") {
      requireWriter(room);
      const input = await payload(req, rebaseInput, snapshotBodyLimit);
      return json(res, 200, artifacts.rebase(artifactId, authenticate().user, input));
    }
    fail("not_found");
  };
}
