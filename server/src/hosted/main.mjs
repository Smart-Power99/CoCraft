import { once } from "node:events";
import { createServer } from "node:http";
import { loadSkills } from "../shared/skills.mjs";
import { createAiLocks } from "./ai-locks.mjs";
import { createAi } from "./ai.mjs";
import { createAutoOrganizer } from "./artifacts/auto-organize.mjs";
import { createPresence } from "./artifacts/presence.mjs";
import { createArtifactRoutes } from "./artifacts/routes.mjs";
import { createArtifactService } from "./artifacts/service.mjs";
import { createAuth } from "./auth.mjs";
import { readConfig } from "./config.mjs";
import { openDatabase } from "./db.mjs";
import { createEvents } from "./events.mjs";
import { createFileRoutes } from "./file-routes.mjs";
import { sendError } from "./http.mjs";
import { createInvites } from "./invites.mjs";
import { createMessages } from "./messages.mjs";
import { createModels } from "./models.mjs";
import { createRooms } from "./rooms.mjs";
import { createRoutes } from "./routes.mjs";
import { createStorage, StorageStartupError } from "./storage.mjs";

function displayAddress(host, port) {
  if (host === "0.0.0.0") host = "127.0.0.1";
  if (host === "::") host = "::1";
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

export async function startHosted(config, log = console.log) {
  process.umask(0o077);
  globalThis.AI_SDK_LOG_WARNINGS = false;
  const storage = await createStorage(config);
  const skills = await loadSkills(config.skillsDir);
  const db = openDatabase(config.dataDir);
  const shutdown = new AbortController();
  const signal = shutdown.signal;
  const pending = new Set();
  let models, events, ai, auto, files;
  try {
    const auth = createAuth(db, config, log);
    models = createModels(db, config);
    const messages = createMessages(db);
    const rooms = createRooms(db, messages);
    files = createFileRoutes({ db, config, storage, rooms, signal });
    const invites = createInvites(db, config, auth, rooms);
    events = createEvents(messages, auth);
    const locks = createAiLocks(config.aiConcurrency);
    ai = createAi({ db, locks, rooms, messages, models, events, skills, storage });
    ai.recover();
    const presence = createPresence({ rooms, events, signal, ttlMs: config.presenceTtlMs });
    const artifacts = createArtifactService({ db, rooms, messages, events, presence });
    auto = createAutoOrganizer({ db, config, messages, artifacts, locks, events });
    const routeArtifacts = createArtifactRoutes({ rooms, artifacts });
    const route = createRoutes({ auth, models, skills, rooms, invites, messages, events, ai, auto, files, routeArtifacts, config, signal });
    const server = createServer((req, res) => {
      const handling = route(req, res).catch(error => sendError(res, error));
      pending.add(handling);
      void handling.finally(() => pending.delete(handling));
    });
    server.listen(config.port, config.host);
    await once(server, "listening");
    const address = displayAddress(config.host, server.address().port);
    log(`CoCraft hosted 已启动 ${address}`);

    let closing;
    return {
      address,
      stop() {
        closing ??= (async () => {
          shutdown.abort();
          const autoStopped = auto.close();
          events.close();
          const stopped = new Promise(resolve => server.close(resolve));
          server.closeAllConnections();
          await stopped;
          await Promise.allSettled(pending);
          await Promise.all([ai.close(), autoStopped]);
          await files.close();
          await models.close();
          db.close();
        })();
        return closing;
      },
    };
  } catch (error) {
    shutdown.abort();
    events?.close();
    await Promise.all([ai?.close(), auto?.close()]);
    await files?.close();
    await models?.close();
    db.close();
    throw error;
  }
}

export async function runHosted() {
  let config;
  try { config = readConfig(); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  try {
    const app = await startHosted(config);
    const stop = () => app.stop().catch(() => {
      console.error("Hosted 服务关闭失败");
      process.exitCode = 1;
    });
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch (error) {
    console.error(error instanceof StorageStartupError ? error.message
      : error.code === "EADDRINUSE" ? "Hosted 服务端口已被占用" : "无法启动 Hosted 服务，请检查数据目录、技能目录和监听配置");
    process.exitCode = 1;
  }
}
