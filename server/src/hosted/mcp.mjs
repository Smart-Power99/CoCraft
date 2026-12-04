import { randomUUID } from "node:crypto";
import { z } from "zod";
import { HarnessError } from "../harness/core/errors.mjs";
import { httpMcpTransport, mcpTimeoutMs, useMcpClient } from "../harness/mcp/connection.mjs";
import { catalogEntry, mcpModelContent, toolHash, validateMcpSchema } from "../harness/mcp/tool.mjs";
import { failedToolResult } from "../harness/tools/results.mjs";
import { transaction } from "../shared/sqlite-transaction.mjs";
import { createUserGateway } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { publicMcpEndpoint, readMcpPolicy } from "./mcp-policy.mjs";
import { requireWriter } from "./rooms.mjs";
import { encryption } from "./secrets.mjs";

const maxPerScope = 8;
const maxCatalogPages = 4;
const timeout = 2 * mcpTimeoutMs;
const outputSchema = z.strictObject({ untrustedText: z.string() });

export function createHostedMcp({ db, config, rooms, signal, network }) {
  const parseEndpoint = network?.parseEndpoint ?? publicMcpEndpoint;
  const policy = readMcpPolicy(config.mcpAllowlist ?? "", parseEndpoint);
  const gateway = network ?? createUserGateway();
  const find = db.prepare("SELECT * FROM agent_mcp_servers WHERE id=? AND actor_id=? AND workspace_id=?");
  const list = db.prepare("SELECT * FROM agent_mcp_servers WHERE actor_id=? AND workspace_id=? ORDER BY id");
  const create = db.prepare(`INSERT INTO agent_mcp_servers
    (id,actor_id,workspace_id,endpoint,revision,enabled,credential,tools,status,checked_at)
    VALUES(?,?,?,?,1,?,?,'[]',?,NULL)`);
  const replace = db.prepare(`UPDATE agent_mcp_servers SET endpoint=?, revision=revision+1, enabled=?, credential=?,
    tools='[]', status=?, checked_at=NULL WHERE id=? AND actor_id=? AND workspace_id=? AND revision=?`);
  const checked = db.prepare(`UPDATE agent_mcp_servers SET tools=?, status=?, checked_at=?
    WHERE id=? AND actor_id=? AND workspace_id=? AND revision=?`);
  const pending = new Map();

  /** @param {import('../harness/tools/approval-access.mjs').ApprovalScope} scope */
  function resolveScope(scope) {
    if (scope.roomId) {
      const room = rooms.requireMember(scope.roomId, scope.actorId);
      if (room.private_chat) fail("forbidden");
      requireWriter(room);
    }
    return [scope.actorId, scope.roomId ?? ""];
  }

  function cryptoFor(row) {
    return encryption(config.secret, `mcp:${row.actor_id}:${row.workspace_id}:${row.id}`);
  }

  function view(row) {
    const allowed = policy.get(row.endpoint);
    return { id: row.id, roomId: row.workspace_id || null, endpoint: row.endpoint, revision: row.revision,
      enabled: Boolean(row.enabled), hasCredential: Boolean(row.credential), checkedAt: row.checked_at,
      status: allowed ? row.status : "unavailable",
      tools: JSON.parse(row.tools).filter(item => allowed && Object.hasOwn(allowed, item.name))
        .map(item => ({ name: item.name, description: allowed[item.name].description, risk: allowed[item.name].risk })) };
  }

  function get(scope, id) {
    const row = find.get(id, ...resolveScope(scope));
    if (!row) fail("not_found");
    return row;
  }

  function withClient(row, requestSignal, work) {
    const secure = AbortSignal.any([signal, requestSignal, AbortSignal.timeout(timeout)]);
    const credential = row.credential ? cryptoFor(row).decrypt(row.credential) : undefined;
    const transport = httpMcpTransport({ endpoint: row.endpoint, credential, signal: secure, fetch: gateway.fetch });
    return useMcpClient(transport, secure, client => work(client, credential, secure));
  }

  async function discover(client, allowed, signal) {
    if (!client.getServerCapabilities()?.tools) throw new HarnessError("tool_error");
    const catalog = [];
    const names = new Set();
    let cursor;
    for (let page = 0; page < maxCatalogPages; page++) {
      const listed = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: mcpTimeoutMs });
      for (const tool of listed.tools) {
        if (!Object.hasOwn(allowed, tool.name)) continue;
        if (names.has(tool.name)) throw new HarnessError("tool_invalid_output");
        names.add(tool.name);
        catalog.push(catalogEntry(tool));
      }
      cursor = listed.nextCursor;
      if (!cursor) return catalog;
    }
    throw new HarnessError("tool_output_limit");
  }

  function scopedTool(row, item, rule) {
    const id = `mcp.${row.id.replaceAll("-", "")}.${toolHash(item.name).slice(0, 12)}`;
    const version = parseInt(toolHash([row.revision, item, rule]).slice(0, 12), 16) + 1;
    const hash = toolHash(item);
    const externalId = `${id}:${version}`;
    const write = rule.risk === "write";
    const input = validateMcpSchema(item.inputSchema);
    const output = item.outputSchema && validateMcpSchema(item.outputSchema);
    function available(scope) {
      try {
        const current = find.get(row.id, ...resolveScope(scope));
        return Boolean(current?.enabled && current.revision === row.revision && policy.has(current.endpoint));
      } catch (error) {
        if ([401, 403, 404].includes(error.status)) return false;
        throw error;
      }
    }
    return {
      definition: { id, name: id.replaceAll(".", "_"), version, description: rule.description,
        inputSchema: z.object({}).catchall(z.json()).refine(value => input.test(value).valid),
        modelInputSchema: input.schema, outputSchema,
        source: { kind: "mcp", id: `mcp.${row.id.replaceAll("-", "")}` }, permissions: [id],
        risk: rule.risk, ...(write && { approvalRequired: /** @type {const} */ (true) }),
        timeoutMs: timeout, retry: { maxAttempts: write ? 1 : 2, backoffMs: 100 }, idempotent: !write, parallel: !write },
      effect: rule.effect,
      available,
      bind(args, scope) {
        return available(scope) && input.test(args).valid
          ? { kind: /** @type {const} */ ("external"), id: externalId, revision: row.revision } : null;
      },
      async execute(args, scope, context) {
        if (!available(scope)) return failedToolResult("denied", new HarnessError("forbidden"));
        let dispatched = false;
        try {
          return await withClient(row, context.signal, async (client, credential, requestSignal) => {
            const catalog = await discover(client, policy.get(row.endpoint), requestSignal);
            const current = catalog.find(entry => entry.name === item.name);
            if (!available(scope) || !current || hash !== toolHash(current)) {
              return failedToolResult("denied", new HarnessError("forbidden"));
            }
            requestSignal.throwIfAborted();
            dispatched = true;
            // Use the SDK protocol method directly. The convenience call can retry a header mismatch.
            const result = await client.request({ method: "tools/call", params: { name: item.name, arguments: args } },
              { signal: requestSignal, timeout: mcpTimeoutMs });
            if (result.isError) return write ? failedToolResult("unknown", new HarnessError("tool_result_unknown"))
              : failedToolResult("failed", new HarnessError("tool_error"));
            if (output && !output.test(result.structuredContent).valid) throw new HarnessError("tool_invalid_output");
            return { status: "completed", modelContent: mcpModelContent(result, credential), displayData: { title: rule.description.slice(0, 160) },
              artifactRefs: [], usage: null, error: null };
          });
        } catch (error) {
          context.signal.throwIfAborted();
          if (write && dispatched) return failedToolResult("unknown", new HarnessError("tool_result_unknown"));
          return failedToolResult("failed", error instanceof HarnessError ? error : new HarnessError("tool_timeout"));
        }
      },
    };
  }

  return {
    close: () => gateway.close(),
    list(scope) {
      return list.all(...resolveScope(scope)).map(view);
    },
    save(scope, id, input) {
      const workspace = resolveScope(scope);
      const { enabled, expectedRevision } = input;
      let endpoint;
      try { endpoint = parseEndpoint(input.endpoint); }
      catch { fail("invalid_input", "MCP 地址未获部署允许"); }
      if (!policy.has(endpoint)) fail("invalid_input", "MCP 地址未获部署允许");
      const status = enabled ? "unchecked" : "disabled";
      return transaction(db, () => {
        const old = find.get(id, ...workspace);
        if (!old && expectedRevision !== null) fail("not_found");
        if (old && old.revision !== expectedRevision) fail("conflict");
        const row = old ?? { id, actor_id: workspace[0], workspace_id: workspace[1] };
        if (old && old.endpoint !== endpoint && input.credential === undefined && old.credential) {
          fail("invalid_input", "更换 MCP 地址时请重新提供或清除凭据");
        }
        const credential = input.credential === undefined ? old?.credential ?? null
          : input.credential === null ? null : cryptoFor(row).encrypt(input.credential);
        if (old) replace.run(endpoint, Number(enabled), credential, status, id, ...workspace, expectedRevision);
        else {
          if (list.all(...workspace).length >= maxPerScope) fail("invalid_input", "此范围的 MCP 连接已达上限");
          create.run(id, ...workspace, endpoint, Number(enabled), credential, status);
        }
        return view(find.get(id, ...workspace));
      });
    },
    async refresh(scope, id, expectedRevision) {
      const row = get(scope, id);
      if (row.revision !== expectedRevision) fail("conflict");
      if (!row.enabled) return view(row);
      const allowed = policy.get(row.endpoint);
      if (!allowed) return view(row);
      const key = `${row.actor_id}:${id}:${row.revision}`;
      if (pending.has(key)) return pending.get(key);
      if (pending.size >= 16) fail("conflict", "MCP 健康检查正在运行，请稍后再试");
      const task = (async () => {
        let items = [], status = "ready";
        try {
          items = await withClient(row, signal, (client, _credential, requestSignal) => discover(client, allowed, requestSignal));
        } catch {
          status = "unavailable";
        }
        resolveScope(scope);
        const persisted = checked.run(JSON.stringify(items), status, new Date().toISOString(), id,
          row.actor_id, row.workspace_id, row.revision);
        if (!persisted.changes) fail("conflict");
        return view(get(scope, id));
      })();
      pending.set(key, task);
      try { return await task; }
      finally { pending.delete(key); }
    },
    /** @param {import('../harness/tools/approval-access.mjs').ApprovalScope} scope */
    snapshot(scope) {
      return list.all(...resolveScope(scope)).flatMap(row => {
        const allowed = policy.get(row.endpoint);
        if (!row.enabled || !allowed || row.status !== "ready") return [];
        return JSON.parse(row.tools).filter(item => Object.hasOwn(allowed, item.name))
          .map(item => scopedTool(row, item, allowed[item.name]));
      });
    },
    newId: randomUUID,
  };
}
