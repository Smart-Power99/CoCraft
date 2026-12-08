import { z } from "zod";
import { json } from "../shared/http.mjs";
import { credentialsInput } from "./auth.mjs";
import { fail, payload, requestNetwork, requireJson, securityHeaders } from "./http.mjs";
import { checkModelInput, modelInput, readSkillPreferences, skillPreferenceInput } from "./models.mjs";
import { roomAgentInput } from "./room-agent.mjs";
import { createRoomRoutes } from "./room-routes.mjs";
import { createRunRoutes } from "./run-routes.mjs";
import { createStatic } from "./static.mjs";
import { skillPackageInput, skillScopeKind, skillToggleInput } from "./skill-library.mjs";
import { searchContextInput, taskMemoryInput } from "./context-data.mjs";
import { agentSettingsInput } from "./agent-settings.mjs";

const setupInput = credentialsInput.extend({ code: z.string() });
const nicknameInput = z.object({ nickname: z.string() });
const passwordInput = z.object({ currentPassword: z.string(), newPassword: z.string() });
const emptyInput = z.object({});
const mcpRevision = z.int().min(1);
const mcpSettings = z.strictObject({ endpoint: z.string().trim().min(1).max(300), enabled: z.boolean(),
  expectedRevision: mcpRevision.nullable(), credential: z.string().regex(/^[!-~]{8,2048}$/).nullable().optional() });
const mcpRefresh = z.strictObject({ expectedRevision: mcpRevision });
const skillDelete = z.strictObject({ expectedRevision: z.string().regex(/^[a-f0-9]{64}$/) });

export function createRoutes({ imageCreation, db, auth, models, skills, skillLibrary, mcp, config, signal, rooms, invites, messages, events, ai, content, files, autoSummary, roomJournal, roomTasks, contextData, agentSettings }) {
  const routeRuns = createRunRoutes({ imageCreation, db, config, rooms, messages, ai, signal });
  const serveStatic = createStatic(config.webDir);
  const routeRooms = createRoomRoutes({ db, auth, rooms, invites, messages, events, models, ai, content, files, config, autoSummary, roomJournal, roomTasks });
  const catalog = Array.from(skills.values(), ({ slug, name, description }) => ({ slug, name, description }));

  return async function route(req, res) {
    securityHeaders(res);
    if (!req.url.startsWith("/")) fail("invalid_input", "无效路径");
    const url = new URL("http://localhost" + req.url);
    const path = url.pathname;
    const method = req.method;
    const isApi = path === "/api" || path.startsWith("/api/");
    const isWrite = method !== "GET" && method !== "HEAD";
    const network = requestNetwork(req, config, isApi && isWrite);
    if (!isApi) return serveStatic(req, res, path);
    const isImageUpload = method === "POST" && /^\/api\/rooms\/[^/]+\/uploads$/.test(path);
    if (isWrite && !isImageUpload) requireJson(req);

    const me = user => ({ me: models.me(user) });
    const authenticate = () => auth.require(req, res, network);
    const body = (schema, limit) => payload(req, schema, limit);

    if (path === "/api/image-config" && method === "GET") {
      const { user } = authenticate();
      return json(res, 200, { image: config.harnessRoomOperations && config.defaultGateway && config.image
        ? { ...config.image, quota: imageCreation.quota(user.id) } : null });
    }
    if (path === "/api/health" && method === "GET") return json(res, 200, { ok: true });
    const publicArtifact = path.match(/^\/api\/shared\/artifacts\/([A-Za-z0-9_-]{43})$/);
    if (publicArtifact && method === "GET") return content.downloadSharedArtifact(publicArtifact[1], res);
    if (path === "/api/setup") {
      if (method === "GET") return json(res, 200, { needsSetup: auth.needsSetup() });
      if (method === "POST") {
        if (!auth.needsSetup()) fail("setup_done");
        const { user, token } = await auth.setup(await body(setupInput), network.ip);
        auth.setCookie(res, network, token);
        return json(res, 201, me(user));
      }
    }
    if (path === "/api/session") {
      if (method === "POST") {
        const { user, token } = await auth.login(await body(credentialsInput), network.ip);
        auth.setCookie(res, network, token);
        return json(res, 200, me(user));
      }
      if (method === "DELETE") {
        await body(emptyInput);
        const idHash = auth.logout(req, res, network);
        if (idHash) events.closeSession(idHash);
        return res.writeHead(204).end();
      }
    }
    if (path === "/api/me") {
      if (method === "GET") return json(res, 200, me(authenticate().user));
      if (method === "PATCH") {
        const { nickname } = await body(nicknameInput);
        return json(res, 200, me(auth.rename(authenticate().user, nickname)));
      }
    }
    if (path === "/api/me/password" && method === "PUT") {
      const input = await body(passwordInput);
      const identity = authenticate();
      await auth.changePassword(identity, input);
      events.closeUserSessions(identity.user.id, identity.idHash);
      return res.writeHead(204).end();
    }
    if (path === "/api/me/tasks" && method === "GET" && roomTasks) {
      return json(res, 200, { tasks: roomTasks.forMember(authenticate().user.id) });
    }
    if (path === "/api/me/model" && method === "PUT") {
      const input = await body(modelInput);
      return json(res, 200, { me: models.set(authenticate().user, input) });
    }
    if (path === "/api/me/model/check" && method === "POST") {
      const input = await body(checkModelInput);
      const list = await models.check(authenticate().user, input, signal);
      return json(res, 200, { models: list });
    }
    const contextPath = path.match(/^\/api\/rooms\/([^/]+)\/context\/(search|memory)$/);
    if (contextPath && contextData) {
      const [, id, action] = contextPath;
      if (!z.uuid().safeParse(id).success) fail("invalid_input");
      if (action === "search" && method === "GET") {
        const input = searchContextInput.safeParse({ query: url.searchParams.get("q"), kind: url.searchParams.get("kind") ?? undefined });
        if (!input.success) fail("invalid_input");
        return json(res, 200, { matches: contextData.search(id, authenticate().user.id, input.data) });
      }
      if (action === "memory") {
        if (method === "GET") return json(res, 200, contextData.memory(id, authenticate().user.id));
        if (method === "PUT") {
          const input = await body(taskMemoryInput);
          return json(res, 200, contextData.save(id, authenticate().user.id, input));
        }
        if (method === "DELETE") {
          await body(emptyInput);
          contextData.clear(id, authenticate().user.id);
          return res.writeHead(204).end();
        }
      }
      fail("not_found");
    }
    const agentPath = /^\/api\/me\/agents\/(chat|workspace)$/.exec(path);
    if (agentPath && agentSettings) {
      const [, kind] = agentPath;
      if (method === "GET") return json(res, 200, agentSettings.read(authenticate().user.id, kind));
      if (method === "PUT") {
        const input = await body(agentSettingsInput);
        const { user } = authenticate();
        if (input.modelId) models.selectForReply(user, { userId: user.id }, input.modelId);
        return json(res, 200, agentSettings.save(user.id, kind, input));
      }
    }
    if (path === "/api/admin/room-agent" && (method === "GET" || method === "PUT")) {
      const input = method === "PUT" ? await body(roomAgentInput, 64 * 1024) : null;
      const { user } = authenticate();
      if (!user.is_admin) fail("forbidden");
      return json(res, 200, method === "PUT" ? models.roomAgent.save(input) : models.roomAgent.get());
    }
    if (path === "/api/skills" && method === "GET") {
      const { user } = authenticate();
      if (!skillLibrary) return json(res, 200, { skills: catalog });
      const roomId = url.searchParams.get("roomId");
      const disabled = new Set(readSkillPreferences(user).disabled);
      return json(res, 200, { managed: true,
        skills: [...skillLibrary.catalog({ actorId: user.id, visibility: "private", roomId }).values()]
          .map(({ slug, name, description, version }) => ({ slug, name, description, version, enabled: !disabled.has(slug) })) });
    }
    if (path === "/api/me/skills" && method === "PUT") {
      const input = await body(skillPreferenceInput);
      const { user } = authenticate();
      return json(res, 200, { me: models.setSkillPreferences(user, input,
        skillLibrary?.catalog({ actorId: user.id, visibility: "private" }) ?? skills) });
    }
    const skillPath = path.match(/^\/api\/skill-packages\/(personal|room|approved)(?:\/([^/]+))?$/);
    if (skillPath && skillLibrary) {
      const [, kind, id] = skillPath;
      const roomId = url.searchParams.get("roomId");
      if (!skillScopeKind.safeParse(kind).success || (id && !z.uuid().safeParse(id).success)) fail("invalid_input");
      const { user } = authenticate();
      if (method === "GET" && !id) return json(res, 200, { packages: skillLibrary.list(user, kind, roomId) });
      if ((method === "POST" && !id) || (method === "PUT" && id)) {
        const input = await body(skillPackageInput, 512 * 1024);
        return json(res, id ? 200 : 201, { package: skillLibrary.save(user, kind, roomId, id, input) });
      }
      if (method === "PATCH" && id) {
        return json(res, 200, { package: skillLibrary.setEnabled(user, kind, roomId, id, await body(skillToggleInput)) });
      }
      if (method === "DELETE" && id) {
        skillLibrary.uninstall(user, kind, roomId, id, (await body(skillDelete)).expectedRevision);
        return res.writeHead(204).end();
      }
    }
    const mcpPath = path.match(/^\/api\/mcp\/servers(?:\/([^/]+)(\/refresh)?)?$/);
    if (mcpPath && mcp) {
      const [, id, refresh] = mcpPath;
      const { user } = authenticate();
      const roomId = url.searchParams.get("roomId") || undefined;
      if ((id && !z.uuid().safeParse(id).success) || (roomId && !z.uuid().safeParse(roomId).success)) fail("invalid_input");
      const scope = { actorId: user.id, roomId };
      if (method === "GET" && !id) return json(res, 200, { servers: mcp.list(scope) });
      if (method === "POST" && refresh) {
        return json(res, 200, { server: await mcp.refresh(scope, id, (await body(mcpRefresh)).expectedRevision) });
      }
      if ((method === "POST" && !id) || (method === "PUT" && id && !refresh)) {
        return json(res, id ? 200 : 201, { server: mcp.save(scope, id ?? mcp.newId(), await body(mcpSettings)) });
      }
    }
    if (path === "/api/me/chats") {
      if (method === "GET") return json(res, 200, { chats: rooms.chats(authenticate().user.id) });
      if (method === "POST") {
        await body(emptyInput);
        return json(res, 201, { chat: rooms.createChat(authenticate().user) });
      }
    }
    if (path === "/api/agent/runs" || path.startsWith("/api/agent/runs/")) {
      return routeRuns({ path, url, req, res, body, authenticate });
    }
    const imageAsset = path.match(/^\/api\/image-assets\/([a-f0-9-]+)(\/publish)?$/);
    if (imageAsset && imageCreation) {
      const [, id, publish] = imageAsset;
      const { user } = authenticate();
      const image = await imageCreation.asset(id, user.id, signal);
      if (!publish && method === "GET") {
        res.writeHead(200, { "Content-Type": image.media_type, "Content-Length": image.bytes.length,
          "Content-Disposition": "inline", "Cache-Control": "private, no-store" });
        return res.end(image.bytes);
      }
      if (publish && method === "POST") {
        const input = await body(z.strictObject({ roomId: z.uuid(), clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), baseId: z.uuid().nullable().optional() }));
        const scopeRoom = image.session_id;
        if (scopeRoom !== input.roomId && rooms.workbenchRoom(scopeRoom, user.id) !== input.roomId) fail("forbidden");
        const currentImage = await imageCreation.asset(id, user.id, signal);
        if (input.baseId !== undefined && input.baseId !== currentImage.baseVersionId) fail("invalid_input", "请按图片生成时的固定基线分享。");
        const result = await content.publishImage(input.roomId, user, currentImage, { ...input, baseId: currentImage.baseVersionId });
        return json(res, result.duplicate ? 200 : 201, { id: result.id });
      }
      fail("not_found");
    }
    const fileId = path.match(/^\/api\/files\/([^/]+)$/)?.[1];
    if (fileId && method === "GET") return files.read(req, res, fileId, authenticate);
    if (path === "/api/rooms" || path.startsWith("/api/rooms/") || path.startsWith("/api/invites/")) {
      return routeRooms({ path, url, req, res, body, authenticate, network });
    }
    fail("not_found");
  };
}
