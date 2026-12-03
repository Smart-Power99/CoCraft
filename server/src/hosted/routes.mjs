import { z } from "zod";
import { json } from "../shared/http.mjs";
import { credentialsInput } from "./auth.mjs";
import { fail, payload, requestNetwork, requireJson, securityHeaders } from "./http.mjs";
import { checkModelInput, modelInput, skillPreferenceInput } from "./models.mjs";
import { roomAgentInput } from "./room-agent.mjs";
import { createRoomRoutes } from "./room-routes.mjs";
import { createRunRoutes } from "./run-routes.mjs";
import { createStatic } from "./static.mjs";

const setupInput = credentialsInput.extend({ code: z.string() });
const nicknameInput = z.object({ nickname: z.string() });
const passwordInput = z.object({ currentPassword: z.string(), newPassword: z.string() });
const emptyInput = z.object({});

export function createRoutes({ db, auth, models, skills, config, signal, rooms, invites, messages, events, ai, content, files, autoSummary, roomJournal }) {
  const routeRuns = createRunRoutes({ db, config, rooms, messages, ai, signal });
  const serveStatic = createStatic(config.webDir);
  const routeRooms = createRoomRoutes({ db, auth, rooms, invites, messages, events, models, ai, content, files, config, autoSummary, roomJournal });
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

    if (path === "/api/health" && method === "GET") return json(res, 200, { ok: true });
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
    if (path === "/api/me/model" && method === "PUT") {
      const input = await body(modelInput);
      return json(res, 200, { me: models.set(authenticate().user, input) });
    }
    if (path === "/api/me/model/check" && method === "POST") {
      const input = await body(checkModelInput);
      const list = await models.check(authenticate().user, input, signal);
      return json(res, 200, { models: list });
    }
    if (path === "/api/admin/room-agent" && (method === "GET" || method === "PUT")) {
      const input = method === "PUT" ? await body(roomAgentInput, 64 * 1024) : null;
      const { user } = authenticate();
      if (!user.is_admin) fail("forbidden");
      return json(res, 200, method === "PUT" ? models.roomAgent.save(input) : models.roomAgent.get());
    }
    if (path === "/api/skills" && method === "GET") {
      authenticate();
      return json(res, 200, { skills: catalog });
    }
    if (path === "/api/me/skills" && method === "PUT") {
      const input = await body(skillPreferenceInput);
      return json(res, 200, { me: models.setSkillPreferences(authenticate().user, input, skills) });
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
    const fileId = path.match(/^\/api\/files\/([^/]+)$/)?.[1];
    if (fileId && method === "GET") return files.read(req, res, fileId, authenticate);
    if (path === "/api/rooms" || path.startsWith("/api/rooms/") || path.startsWith("/api/invites/")) {
      return routeRooms({ path, url, req, res, body, authenticate, network });
    }
    fail("not_found");
  };
}
