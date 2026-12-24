import { createBashTool } from "@earendil-works/pi-coding-agent";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Run } from "@cocraft/protocol";
import Type from "typebox";
import { attachmentReference, type SessionFiles } from "./session-files.ts";
import { runSandbox } from "./sandbox.ts";
import { attachmentTools } from "./attachment-tools.ts";
import { creationTools } from "./creation-tools.ts";
import { officeTools } from "./office-tools.ts";
import type { Extensions } from "./extensions.ts";
import type { ModelSettings } from "./model-settings.ts";

export const aliases = new Map([
  ["ls", "list_attachments"],
  ["read", "read_attachment"],
  ["write", "text_create"],
  ["edit", "text_replace"],
]);
const refs = Type.Optional(Type.Array(attachmentReference, { maxItems: 16, uniqueItems: true }));
const query = Type.String({ minLength: 1, maxLength: 200 });
const result = (text: string) => ({
  content: [{ type: "text" as const, text }],
  details: undefined,
});

export function workspaceTools(
  files: SessionFiles,
  run: Run,
  vision: boolean,
  extensions: Extensions,
  models?: ModelSettings,
): AgentTool[] {
  const id = run.sessionId;
  const list = () => files.listForTools(id);
  async function select(references: string[] | undefined, signal?: AbortSignal) {
    const current = await list();
    const selected = references?.length
      ? references.map((ref) => {
          const exact = current.find((f) => f.id === ref);
          const matches = current.filter((f) => f.name === ref);
          if (exact) return exact;
          if (matches.length !== 1)
            throw new Error("文件不存在或重名，请用 ls 查询当前会话的文件 ID。");
          return matches[0]!;
        })
      : current.filter((f) => f.kind === "text" || f.kind === "html");
    if (selected.reduce((n, f) => n + f.size, 0) > 2 * 1024 * 1024)
      throw new Error("文本超过 2 MiB，请缩小文件范围。");
    const data: Record<string, string> = Object.create(null);
    for (const file of selected) {
      signal?.throwIfAborted();
      if (!["text", "html"].includes(file.kind))
        throw new Error("仅支持文本和 HTML，请用文档工具读取其他文件。");
      const path = "/work/" + file.name;
      if (Object.hasOwn(data, path) || file.name === "." || file.name === "..")
        throw new Error("文件重名，请单独指定文件 ID。");
      data[path] = (await files.get(id, file.id)).bytes.toString("utf8");
    }
    return data;
  }
  const findArgs = Type.Object({ query });
  const find: AgentTool<typeof findArgs> = {
    name: "find",
    label: "查找文件",
    description: "按文件名片段查找当前会话附件，返回文件 ID。",
    parameters: findArgs,
    async execute(_id, { query }) {
      return result(
        JSON.stringify(
          (await list()).filter((f) => f.name.toLowerCase().includes(query.toLowerCase())),
        ),
      );
    },
  };
  const grepArgs = Type.Object({ query, fileIds: refs });
  const grep: AgentTool<typeof grepArgs> = {
    name: "grep",
    label: "搜索内容",
    description: "按字面文本检索会话文本或 HTML，返回前 40 处匹配和行号。可用 fileIds 限定文件。",
    parameters: grepArgs,
    async execute(_id, { query, fileIds }, signal) {
      const matches = [];
      for (const [path, text] of Object.entries(await select(fileIds, signal))) {
        for (const [index, line] of text.split("\n").entries()) {
          const at = line.indexOf(query);
          if (at < 0) continue;
          matches.push({
            file: path.slice(6),
            line: index + 1,
            text: line.slice(Math.max(0, at - 80), at + 240),
          });
          if (matches.length === 40) return result(JSON.stringify({ matches, limitReached: true }));
        }
      }
      return result(JSON.stringify({ matches, limitReached: false }));
    },
  };
  const shellArgs = Type.Object({
    command: Type.String({ minLength: 1, maxLength: 4096 }),
    fileIds: refs,
  });
  const bash: AgentTool<typeof shellArgs> = {
    name: "bash",
    label: "沙箱命令",
    description: process.env.COCRAFT_SANDBOX_SOCKET
      ? "在独立 Linux 容器中运行 Bash 和 Node.js。断网，无宿主机文件。仅加载 fileIds 指定的当前会话文本副本，省略时加载所有文本（总计 ≤2 MiB）。限时 8 秒，文件随调用销毁，永久成果请用 write。"
      : "在临时 /work 运行文本管道，如 grep、awk、sort、wc、jq。通过 fileIds 指定当前会话文本，省略时加载所有文本（总计 ≤2 MiB）。无网络或主机文件。改动随调用丢弃，永久成果请用 write。",
    parameters: shellArgs,
    async execute(_id, { command, fileIds }, signal) {
      const snapshot = await select(fileIds, signal);
      return createBashTool("/work", {
        exposeSessionEnvironment: false,
        operations: {
          async exec(cmd, _cwd, options) {
            const output = await runSandbox(cmd, snapshot, options.signal);
            // Pi may persist oversized output on the host. Keep the sandbox receipt in memory.
            if (Buffer.byteLength(output) > 48000)
              throw new Error("输出过大，请缩小命令输出范围。");
            options.onData(Buffer.from(output));
            return { exitCode: JSON.parse(output).exitCode };
          },
        },
      }).execute(_id, { command }, signal);
    },
  };
  const tools: AgentTool[] = [
    ...attachmentTools(files, id, vision),
    ...officeTools(files, run),
    ...creationTools(files, run, models, vision),
    find,
    grep,
    bash,
  ].filter((t) => extensions.allowTool(t.name));
  for (const [name, original] of aliases) {
    const source = tools.find((t) => t.name === original);
    if (source) tools.push({ ...source, name });
  }
  return tools;
}
