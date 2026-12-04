import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { useMcpClient } from "./connection.mjs";

/** Local deployment commands come from the trusted launcher, never from Hosted or the model.
 * @template T @param {import('@modelcontextprotocol/client/stdio').StdioServerParameters} command
 * @param {AbortSignal} signal @param {Parameters<typeof useMcpClient<T>>[2]} work */
export function useLocalMcpClient(command, signal, work) {
  return useMcpClient(new StdioClientTransport(command), signal, work);
}
