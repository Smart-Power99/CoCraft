import { once } from "node:events";
import { createServer } from "node:http";
import { loadSkills } from "../shared/skills.mjs";
import { migrateHarness } from "../harness/persistence/migrations.mjs";
import { roomTools } from "../harness/tools/room-tools.mjs";
import { createImageCreation } from "./image-creation.mjs";
import { createAi } from "./ai.mjs";
import { createAuth } from "./auth.mjs";
import { createAutoSummary } from "./auto-summary.mjs";
import { readConfig } from "./config.mjs";
import { openDatabase } from "./db.mjs";
import { createEvents } from "./events.mjs";
import { createFileRoutes } from "./file-routes.mjs";
import { sendError } from "./http.mjs";
import { createInvites } from "./invites.mjs";
import { createMessages } from "./messages.mjs";
import { createModels } from "./models.mjs";
import { createRoomJournal } from "./room-journal.mjs";
import { createRoomTasks } from "./room-tasks.mjs";
import { createRooms } from "./rooms.mjs";
import { createRoomContent } from "./room-content.mjs";
import { createContextData } from "./context-data.mjs";
import { createAgentSettings } from "./agent-settings.mjs";
import { createHostedMcp } from "./mcp.mjs";
import { createSkillLibrary } from "./skill-library.mjs";
import { createRoutes } from "./routes.mjs";
import { createStorage, StorageStartupError } from "./storage.mjs";

function displayAddress(host, port) {
  if (host === "0.0.0.0") host = "127.0.0.1";
  if (host === "::") host = "::1";
  return `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
}

export async function startHosted(config, log = console.log, capabilities = {}) {
  process.umask(0o077);
  globalThis.AI_SDK_LOG_WARNINGS = false;
  const storage = await createStorage(config);
  const skills = await loadSkills(config.skillsDir);
  const db = openDatabase(config.dataDir);
  const shutdown = new AbortController();
  const signal = shutdown.signal;
  const pending = new Set();
  let models, events, ai, content, files, autoSummary, mcp;
  try {
    const auth = createAuth(db, config, log);
    models = createModels(db, config, skills);
    const messages = createMessages(db);
    const rooms = createRooms(db, messages);
    if (config.harnessEnabled) migrateHarness(db);
    const contextData = config.harnessEnabled ? createContextData(db, rooms) : null;
    const agentSettings = config.harnessEnabled ? createAgentSettings(db) : null;
    const skillLibrary = config.harnessEnabled ? createSkillLibrary(db, rooms, skills) : null;
    mcp = config.harnessEnabled ? createHostedMcp({ db, config, rooms, signal, network: capabilities.mcpNetwork }) : null;
    files = createFileRoutes({ db, config, storage, rooms, signal });
    const imageCreation = (config.harnessEnabled && config.image)
      || db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_assets'").get()
      ? createImageCreation({ db, config, rooms, storage, signal }) : null;
    const invites = createInvites(db, config, auth, rooms);
    events = createEvents(messages, auth);
    autoSummary = createAutoSummary({ db, config, messages, models, events });
    ai = createAi({ db, config, imageCreation, rooms, messages, models, events, skills, storage, notifyAuto: autoSummary.notify,
      readRunFile: files.readForRun, readWorkVersion: (...args) => content.readVersionForMember(...args), approvalTools: capabilities.approvalTools,
      readContextWorks: (...args) => content.readContextWorks(...args),
      stageRunArtifact: (...args) => content.stageRunArtifact(...args),
      linkRunArtifact: (...args) => content.linkRunArtifact(...args),
      readContextFacts: (...args) => content.readContextFacts(...args),
      compareRoomContext: (...args) => content.compareContext(...args),
      readTaskMemory: contextData?.memory,
      agentSettings, agentHooks: capabilities.agentHooks,
      approvalTtlMs: capabilities.approvalTtlMs, skillLibrary,
      toolsForScope: scope => [...(scope.visibility === "private" ? mcp?.snapshot(scope) ?? [] : []), ...roomTools(content), ...(imageCreation?.tools(scope) ?? []),
        ...(capabilities.toolsForScope?.(scope) ?? [])] });
    const roomJournal = config.harnessEnabled ? createRoomJournal(db) : null;
    let roomTasks = null;
    content = createRoomContent({ db, imageCreation, rooms, messages, events, ai, storage,
      artifactWrites: config.harnessRoomOperations, tasks: { list: roomId => roomTasks.list(roomId) } });
    if (config.harnessEnabled) roomTasks = createRoomTasks({ db, rooms, messages, events, works: content });
    await ai.recover();
    const route = createRoutes({ imageCreation, db, auth, models, skills, skillLibrary, mcp, rooms, invites, messages, events, ai, content, files, config, signal, autoSummary, roomJournal, roomTasks, contextData, agentSettings });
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
          content.liveEdits.close();
          const autoStopped = autoSummary.close();
          events.close();
          const stopped = new Promise(resolve => server.close(resolve));
          server.closeAllConnections();
          await stopped;
          await Promise.allSettled(pending);
          await autoStopped;
          await ai.close();
          await files.close();
          await mcp?.close();
          await models.close();
          db.close();
        })();
        return closing;
      },
    };
  } catch (error) {
    shutdown.abort();
    content?.liveEdits.close();
    await autoSummary?.close();
    events?.close();
    await ai?.close();
    await files?.close();
    await mcp?.close();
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
