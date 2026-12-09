import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  createMcpToolName,
  limitMcpContent,
  McpClient,
  normalizeMcpInputSchema,
  StdioTransport,
  StreamableHttpTransport,
  toLlmContent,
  validateMcpServerConfig,
  type McpProtocolMode,
  type McpTransport,
} from "@earendil-works/pi-mcp";
import { ConfigError } from "./errors.ts";

export interface McpTools {
  tools: AgentTool[];
  close(): Promise<void>;
}

export interface ConnectMcpOptions {
  /** Source for `${VAR}` references in `env` and `headers`. */
  env: Record<string, string | undefined>;
  onStderr?: (server: string, chunk: string) => void;
}

/**
 * Connect every configured MCP server and expose its tools as agent tools named
 * `mcp__<server>__<tool>`. A server that cannot be configured or connected fails the whole
 * call: tools never silently disappear.
 */
export async function connectMcpServers(
  servers: Record<string, unknown>,
  options: ConnectMcpOptions,
): Promise<McpTools> {
  const clients: McpClient[] = [];
  const tools: AgentTool[] = [];
  const names = new Set<string>();
  const close = async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
  };

  try {
    for (const [server, raw] of Object.entries(servers)) {
      const entry = createTransport(server, raw, options);
      if (!entry) continue;
      const { transport, config } = entry;
      const client = new McpClient({
        name: "cocraft",
        version: "0.1.0",
        ...(config.protocol ? { protocol: config.protocol } : {}),
        ...(config.timeout ? { requestTimeoutMs: config.timeout * 1000 } : {}),
      });
      try {
        await client.connect(transport);
      } catch (error) {
        await transport.close().catch(() => {});
        throw new ConfigError(`MCP server "${server}" failed to connect`, { cause: error });
      }
      clients.push(client);
      for (const tool of await client.listTools()) {
        const name = createMcpToolName(server, tool.name, (candidate) => names.has(candidate));
        names.add(name);
        tools.push({
          name,
          label: tool.title ?? tool.name,
          description: tool.description ?? tool.name,
          parameters: normalizeMcpInputSchema(tool.inputSchema as Record<string, unknown>),
          execute: async (_toolCallId, params, signal) => {
            const result = await client.callTool(tool.name, params as Record<string, unknown>, {
              signal,
            });
            const limited = await limitMcpContent(toLlmContent(result));
            return {
              content: limited.content,
              details: undefined,
              isError: result.isError === true,
            };
          },
        });
      }
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { tools, close };
}

function createTransport(
  server: string,
  raw: unknown,
  options: ConnectMcpOptions,
): { transport: McpTransport; config: { protocol?: McpProtocolMode; timeout?: number } } | null {
  const result = validateMcpServerConfig(server, raw);
  if (result.kind === "invalid") {
    throw new ConfigError(`MCP server "${server}": ${result.error}`);
  }
  const { config } = result;
  if (config.enabled === false) return null;
  if (result.kind === "stdio") {
    const transport = new StdioTransport({
      command: result.config.command,
      args: result.config.args,
      cwd: result.config.cwd,
      env: expandRecord(result.config.env, options.env, server),
      stderr: "pipe",
      onStderr: (chunk) => options.onStderr?.(server, chunk),
    });
    return { transport, config };
  }
  if (result.config.oauth) {
    throw new ConfigError(`MCP server "${server}": OAuth is not supported yet`);
  }
  const transport = new StreamableHttpTransport({
    url: result.config.url,
    headers: expandRecord(result.config.headers, options.env, server),
  });
  return { transport, config };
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
