import { addAbortListener } from "node:events";
import { isDeepStrictEqual } from "node:util";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  createMcpToolName,
  limitMcpContent,
  McpClient,
  McpConnectionClosedError,
  McpSessionExpiredError,
  normalizeMcpInputSchema,
  StdioTransport,
  StreamableHttpTransport,
  toLlmContent,
  validateMcpServerConfig,
  type McpProtocolMode,
  type McpTransport,
  type Tool,
} from "@earendil-works/pi-mcp";
import { ConfigError } from "./errors.ts";

const descriptors = new WeakMap<AgentTool, Tool>();
export function mcpDescriptor(tool: AgentTool) {
  return descriptors.get(tool);
}

export interface McpTools {
  tools: AgentTool[];
  close(): Promise<void>;
}

type DisconnectReason = "session_expired" | "transport_failure";

export interface ConnectMcpOptions {
  /** Source for `${VAR}` references in `env` and `headers`. */
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
  onStderr?: (server: string, chunk: string) => void;
  onDisconnect?: (server: string, reason: DisconnectReason) => void;
}

interface ConnectionConfig {
  remote: boolean;
  protocol?: McpProtocolMode;
  timeout?: number;
  open: (expire: () => void) => McpTransport;
}

interface ConnectedClient {
  client: McpClient;
  tools: Promise<Map<string, Tool>>;
}

/** Discover the startup allowlist. Remote connections can be replaced without replaying calls. */
export async function connectMcpServers(
  servers: Record<string, unknown>,
  options: ConnectMcpOptions,
): Promise<McpTools> {
  const connections: McpConnection[] = [];
  const tools: AgentTool[] = [];
  const names = new Set<string>();
  const close = async () => {
    await Promise.allSettled(connections.map((connection) => connection.close()));
  };

  try {
    for (const [server, raw] of Object.entries(servers)) {
      const config = readConnectionConfig(server, raw, options);
      if (!config) continue;
      const connection = new McpConnection(server, config, options.onDisconnect);
      connections.push(connection);
      for (const tool of (await connection.listTools()).values()) {
        const name = createMcpToolName(server, tool.name, (candidate) => names.has(candidate));
        names.add(name);
        const wrapped: AgentTool = {
          name,
          label: tool.title ?? tool.name,
          description: tool.description ?? tool.name,
          parameters: normalizeMcpInputSchema(tool.inputSchema as Record<string, unknown>),
          execute: async (_toolCallId, params, signal) => {
            const result = await connection.callTool(
              tool,
              params as Record<string, unknown>,
              signal,
            );
            const limited = await limitMcpContent(toLlmContent(result));
            return {
              content: limited.content,
              details: undefined,
              isError: result.isError === true,
            };
          },
        };
        descriptors.set(wrapped, tool);
        tools.push(wrapped);
      }
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { tools, close };
}

class McpConnection {
  private current?: ConnectedClient;
  private readonly closing = new Set<Promise<void>>();
  private closed = false;

  private readonly server: string;
  private readonly config: ConnectionConfig;
  private readonly onDisconnect: ConnectMcpOptions["onDisconnect"];

  constructor(
    server: string,
    config: ConnectionConfig,
    onDisconnect: ConnectMcpOptions["onDisconnect"],
  ) {
    this.server = server;
    this.config = config;
    this.onDisconnect = onDisconnect;
  }

  listTools(): Promise<Map<string, Tool>> {
    return this.connection().tools;
  }

  async callTool(tool: Tool, args: Record<string, unknown>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { client, tools } = this.connection();
    const catalog = await waitForConnection(tools, signal);
    const actual = catalog.get(tool.name);
    if (
      !actual ||
      !isDeepStrictEqual(actual.inputSchema, tool.inputSchema) ||
      !isDeepStrictEqual(actual.annotations, tool.annotations) ||
      actual.description !== tool.description
    ) {
      throw new Error(
        `MCP tool "${tool.name}" on "${this.server}" changed or was removed; reload its configuration`,
      );
    }
    try {
      return await client.callTool(tool.name, args, { signal });
    } catch (error) {
      if (
        this.config.remote &&
        !signal?.aborted &&
        (error instanceof McpSessionExpiredError ||
          error instanceof McpConnectionClosedError ||
          error instanceof TypeError)
      ) {
        this.retire(
          client,
          error instanceof McpSessionExpiredError ? "session_expired" : "transport_failure",
        );
        throw new Error(
          `MCP connection to "${this.server}" was lost; remote tool outcome is unknown`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.current) this.retire(this.current.client);
    await Promise.allSettled(this.closing);
  }

  private connection(): ConnectedClient {
    if (this.closed) throw new McpConnectionClosedError();
    if (this.current) return this.current;

    const { protocol, timeout } = this.config;
    const client = new McpClient({
      name: "cocraft",
      version: "0.1.0",
      ...(protocol ? { protocol } : {}),
      ...(timeout ? { requestTimeoutMs: timeout * 1000 } : {}),
    });
    const transport = this.config.open(() => this.retire(client, "session_expired"));
    const tools = this.discover(client, transport);
    const connection = { client, tools };
    this.current = connection;
    void tools.catch(() => this.retire(client));
    return connection;
  }

  private async discover(client: McpClient, transport: McpTransport): Promise<Map<string, Tool>> {
    try {
      await client.connect(transport);
      return new Map((await client.listTools()).map((tool) => [tool.name, tool]));
    } catch (error) {
      throw new ConfigError(`MCP server "${this.server}" failed to connect or list tools`, {
        cause: error,
      });
    }
  }

  private retire(client: McpClient, reason?: DisconnectReason): void {
    if (this.current?.client !== client) return;
    this.current = undefined;
    // close() rejects the expired client's pending calls before doing network cleanup.
    const close = client.close();
    this.closing.add(close);
    void close.then(
      () => this.closing.delete(close),
      () => this.closing.delete(close),
    );
    if (reason) this.onDisconnect?.(this.server, reason);
  }
}

async function waitForConnection<T>(connection: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return connection;
  const { promise, reject } = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => reject(signal.reason));
  try {
    return await Promise.race([connection, promise]);
  } finally {
    listener[Symbol.dispose]();
  }
}

function readConnectionConfig(
  server: string,
  raw: unknown,
  options: ConnectMcpOptions,
): ConnectionConfig | null {
  const result = validateMcpServerConfig(server, raw);
  if (result.kind === "invalid") {
    throw new ConfigError(`MCP server "${server}": ${result.error}`);
  }
  if (result.config.enabled === false) return null;
  if (result.kind === "stdio") {
    const { command, args, cwd, env, protocol, timeout } = result.config;
    const envValues = expandRecord(env, options.env, server);
    return {
      remote: false,
      protocol,
      timeout,
      open: () =>
        new StdioTransport({
          command,
          args,
          cwd,
          env: envValues,
          stderr: "pipe",
          onStderr: (chunk) => options.onStderr?.(server, chunk),
        }),
    };
  }

  const { url, headers, protocol, timeout, oauth } = result.config;
  if (oauth) throw new ConfigError(`MCP server "${server}": OAuth is not supported yet`);
  const headerValues = expandRecord(headers, options.env, server);
  return {
    remote: true,
    protocol,
    timeout,
    open: (expire) =>
      new StreamableHttpTransport({
        url,
        headers: headerValues,
        fetch: async (input, init) => {
          const response = await (options.fetch ?? fetch)(input, { ...init, redirect: "error" });
          // See expiry on POST and on SSE resumption GETs before Pi wraps the error.
          if (
            response.status === 404 &&
            init?.method !== "DELETE" &&
            new Headers(init?.headers).has("mcp-session-id")
          ) {
            expire();
          }
          return response;
        },
      }),
  };
}

function expandRecord(
  record: Record<string, string> | undefined,
  env: Record<string, string | undefined>,
  server: string,
): Record<string, string> | undefined {
  if (!record) return undefined;
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
        const resolved = env[name];
        if (resolved === undefined) {
          throw new ConfigError(`MCP server "${server}": environment variable ${name} is not set`);
        }
        return resolved;
      }),
    ]),
  );
}
