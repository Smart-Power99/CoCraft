import { recall } from "./project-memory.ts";
import { approvalFor } from "./approval-policy.ts";
import { webTools } from "./web-tools.ts";
import { aliases } from "./workspace-tools.ts";
import type { ToolAccess } from "@cocraft/harness";
import { sessionFileLimits, type CreateRunBody } from "@cocraft/protocol";
import type { AppDeps } from "./app.ts";

const read = new Set([
  "find",
  "grep",
  "bash",
  "list_attachments",
  "read_attachment",
  "view_attachment",
  "word_read",
  "excel_read",
]);
const create = new Set([
  "text_create",
  "text_replace",
  "word_create",
  "word_replace_text",
  "excel_create",
  "excel_update_cells",
  "pdf_write",
  "image_gen",
]);

/** Context comes from the authenticated request and the URL, never model arguments. */
export async function accessForRun(
  deps: Pick<AppDeps, "store" | "extensions" | "sessionFiles" | "tools">,
  actorId: string,
  sessionId: string,
  input: CreateRunBody,
): Promise<ToolAccess> {
  const [context, profile, project] = await Promise.all([
    deps.store.context(sessionId),
    deps.store.accountMemory(actorId),
    deps.store.projectFor(actorId, sessionId),
  ]);
  const approvalMode = input.checkpointRunId ? "ask" : (input.approvalMode ?? "ask");

  const external = new Set(["web_search", "web_read", "delegate_task"]);
  function permits(policy: typeof context.policy, rawName: string) {
    const name = aliases.get(rawName) ?? rawName;
    if (name === "request_user_input" || name === "update_tasks" || read.has(name)) return true;
    if (policy === "readonly") return false;
    if (external.has(name) || name === "image_gen" || name.startsWith("mcp__"))
      return policy === "standard";
    return create.has(name);
  }
  const ids = input.skillIds ?? (input.skillId ? [input.skillId] : []);
  const installed = ids
    .filter((id) => id.startsWith("user-"))
    .map((id) => [id, deps.extensions?.skills.get(id)] as const);
  return {
    actorId,
    project: project
      ? {
          name: project.name,
          recall: (query) =>
            recall(project.notes, query, project.autoEnabled ? project.autoNotes : []),
          shares: async (other) => (await deps.store.projectFor(actorId, other))?.id === project.id,
        }
      : undefined,
    approvalMode,
    accountMemory: profile.enabled ? profile.memory : "",
    webTools,
    context,
    permits: (name) => permits(context.policy, name),
    async check(run, tool, args) {
      if (run.sessionId !== sessionId || !(await deps.store.ownsActiveRun(actorId, run)))
        throw new Error("当前账号无权操作此对话。");
      const name = aliases.get(tool.name) ?? tool.name;
      const current = await deps.store.context(sessionId);
      if (!permits(current.policy, name)) throw new Error("当前会话规则已禁止该操作。");
      if (name === "request_user_input" || name === "update_tasks") return "allow";
      if (input.planMode && !read.has(name)) throw new Error("计划模式只允许读取。");
      const extensions = deps.extensions;
      if (extensions) {
        for (const id of ids) extensions.resolve(id);
        if (installed.some(([id, skill]) => extensions.skills.get(id) !== skill))
          throw new Error("技能已更新，请重新发起任务。");
        if (!extensions.allowTool(name)) throw new Error("应用已停用。");
      }
      if (external.has(name)) return approvalFor(approvalMode, tool, args);
      if (name.startsWith("mcp__")) {
        if (!deps.tools?.includes(tool) && !extensions?.tools().includes(tool))
          throw new Error("外部工具已断开或发生变化，请重新发起任务。");
        return approvalFor(approvalMode, tool, args);
      }
      if (!read.has(name) && !create.has(name)) throw new Error("工具未授权。");
      const files = deps.sessionFiles;
      if (!files) throw new Error("当前对话没有附件访问权限。");
      const records = await files.list(sessionId);
      if (args && typeof args === "object" && "fileId" in args && typeof args.fileId === "string") {
        const ref = args.fileId.trim();
        if (!records.some((file) => file.id === ref.toLowerCase() || file.name === ref))
          throw new Error("当前对话中找不到这个文件。");
      }
      if (
        create.has(name) &&
        (records.length >= sessionFileLimits.maxFiles ||
          records.reduce((n, r) => n + r.size, 0) >= sessionFileLimits.maxBytes)
      )
        throw new Error("当前对话的附件空间已满。");
      if (name === "image_gen") {
        if (extensions?.available("imagegen") === false) throw new Error("生图技能已停用。");
        return approvalFor(approvalMode, tool, args);
      }
      // Internal edits always create a copy. Storage rechecks byte limits under a row lock.
      return "allow";
    },
  };
}
