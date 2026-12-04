import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const maxResponseBytes = 256 * 1024;
export const mcpTimeoutMs = 5000;
const reconnect = { initialReconnectionDelay: 100, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 2, maxRetries: 0 };

/** @param {Response} response */
function limitResponse(response) {
  if (!response.body) return response;
  let bytes = 0;
  const stream = response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxResponseBytes) throw new Error("MCP 响应超过读取上限");
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

/** @param {{endpoint: string, credential?: string, signal: AbortSignal, fetch: typeof globalThis.fetch}} options */
export function httpMcpTransport({ endpoint, credential, signal, fetch }) {
  return new StreamableHTTPClientTransport(new URL(endpoint), {
    redirectPolicy: "follow",
    reconnectionOptions: reconnect,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.href !== endpoint) throw new Error("MCP 请求目标未获授权");
      const headers = new Headers(init?.headers);
      if (credential) headers.set("Authorization", `Bearer ${credential}`);
      const requestSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal;
      return limitResponse(await fetch(url, { ...init, headers, redirect: "error", signal: requestSignal }));
    },
  });
}

/** @template T @param {import('@modelcontextprotocol/client').Transport} transport
 * @param {AbortSignal} signal @param {(client: Client) => Promise<T>} work */
export async function useMcpClient(transport, signal, work) {
  const client = new Client({ name: "CoCraft", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  try {
    signal.throwIfAborted();
    await client.connect(transport, { signal, timeout: mcpTimeoutMs });
    signal.throwIfAborted();
    return await work(client);
  } finally {
    await client.close();
  }
}
