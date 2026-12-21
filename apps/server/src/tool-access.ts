import { resolveMember, plannedTeam } from "@cocraft/protocol";
import { recall } from "./project-memory.ts";
import { approvalFor } from "./approval-policy.ts";
import { webTools } from "./web-tools.ts";
import { aliases } from "./workspace-tools.ts";
import {
  presetFor,
  planTargets,
  type TeamPlan,
  memberTools,
  memberToolLabels,
  agentLabel,
  agentMention,
} from "@cocraft/protocol";
import { HarnessError, type ToolAccess } from "@cocraft/harness";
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
  const mention = agentMention(input.input);
  const automaticTeam = !!presetFor(mention);
  const roster = mention ? await deps.store.agentRoster(actorId) : undefined;
  const roleOverrides = roster?.agents.filter((a) => a.name.startsWith("✦")) ?? [];
  const agent = roster?.agents.find((a) => agentLabel(a) === mention);
  const team = (agent?.members ?? []).map((name) => {
    const member = resolveMember(roster?.agents ?? [], name);
    if (!member) throw new HarnessError("context_conflict", "团队成员已变动，请重新选择。");
    return member;
  });
  if (
    (team.length || automaticTeam) &&
    (context.policy !== "standard" ||
      input.planMode ||
      !input.interactive ||
      deps.extensions?.allowTool("delegate_task") === false)
  )
    throw new HarnessError("context_conflict", "当前模式或会话规则不支持团队委派。");
  if (mention && !agent && !automaticTeam)
    throw new HarnessError("context_conflict", "找不到指定 Agent，请重新选择。");
  const approvalMode =
    input.checkpointRunId || input.advanceGoal ? "ask" : (input.approvalMode ?? "ask");

  const external = new Set(["web_search", "web_read", "delegate_task", "review_file"]);
  function permits(policy: typeof context.policy, rawName: string) {
    const name = aliases.get(rawName) ?? rawName;
    if (name === "request_user_input" || name === "update_tasks" || read.has(name)) return true;
    if (policy === "readonly" || agent?.policy === "readonly") return false;
    if (external.has(name) || name === "image_gen" || name.startsWith("mcp__"))
      return policy === "standard" && agent?.policy !== "local";
    return create.has(name);
  }
  const ids = [
    ...new Set([
      ...(input.skillIds ?? (input.skillId ? [input.skillId] : [])),
      ...(agent?.skillIds ?? []),
    ]),
  ];
  const installed = ids
    .filter((id) => id.startsWith("user-"))
    .map((id) => [id, deps.extensions?.skills.get(id)] as const);
  return {
    actorId,
    automaticTeam,
    roleOverrides,
    agent,
    team,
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
    context: {
      ...context,
      policy:
        agent?.policy === "readonly"
          ? "readonly"
          : agent?.policy === "local" && context.policy === "standard"
            ? "local"
            : context.policy,
    },
    permits: (name) => permits(context.policy, name),
    invoke(run, raw, execute) {
      const name = aliases.get(raw) ?? raw;
      const remote = name === "image_gen" || name === "delegate_task" || name.startsWith("mcp__");
      return remote || create.has(name) ? deps.store.track(run, name, remote, execute) : execute();
    },
    async check(run, tool, args) {
      if (run.sessionId !== sessionId || !(await deps.store.ownsActiveRun(actorId, run)))
        throw new Error("当前账号无权操作此对话。");
      const name = aliases.get(tool.name) ?? tool.name;
      if (roster && (await deps.store.agentRoster(actorId)).revision !== roster.revision)
        throw new Error("Agent 配置已变化，请重新发起任务。");
      const current = await deps.store.context(sessionId);
      if (!permits(current.policy, name)) throw new Error("当前会话规则已禁止该操作。");
      if (name === "request_user_input" || name === "update_tasks") return "allow";
      if (input.advanceGoal && !read.has(name) && !(await deps.store.progress(run.id)))
        throw new Error("请先保存未完成的任务清单再执行。");
      if (input.planMode && !read.has(name)) throw new Error("计划模式只允许读取。");
      const extensions = deps.extensions;
      if (extensions) {
        for (const id of ids) extensions.resolve(id);
        if (installed.some(([id, skill]) => extensions.skills.get(id) !== skill))
          throw new Error("技能已更新，请重新发起任务。");
        if (!extensions.allowTool(name)) throw new Error("应用已停用。");
      }
      const approval = async (payload: unknown = args) => {
        const decision = approvalFor(approvalMode, tool, payload);
        if (!input.checkpointRunId || decision === "allow") return decision;
        const prior = (await deps.store.progress(run.id))?.outcomes.filter((o) => o.tool === name);
        if (!prior?.length) return decision;
        const notice = prior.some((o) => o.state === "unknown")
          ? "此前同一工具的执行结果未知，请先核实，避免重复扣费或写入。"
          : "此前已调用过同一工具，请确认需要再次执行。";
        return { reason: notice + (typeof decision === "object" ? decision.reason : "") };
      };
      if (name === "review_file") {
        if (!deps.sessionFiles || extensions?.allowTool("delegate_task") === false)
          throw new Error("文件复核不可用。");
        const { fileId, filename, focus } = args as import("@cocraft/protocol").FileReviewRequest;
        const plan = await deps.store.progress(run.id);
        if (
          !plan ||
          plan.files.findLast((f) => f.name === filename)?.id !== fileId ||
          !plan.criteria?.some((c) => c.filename === filename && c.reviewFocus === focus)
        )
          throw new Error("仅可复核当前任务最新版本，请核对文件和已声明的复核重点。");
        return "confirm";
      }
      if (name === "delegate_task") {
        // Delegation includes member instructions as well as the supplied material.
        const teamApproval = async (members: typeof team) => {
          const risk = await approval({ args, instructions: members.map((m) => m.instructions) });
          if (risk === "allow" && members.some((m) => m.model && m.model !== run.model))
            return { reason: "分工涉及其他模型，请确认材料的发送范围。" };
          return risk;
        };
        if (automaticTeam || plannedTeam(team)) {
          const targets = planTargets(
            args as TeamPlan,
            automaticTeam ? roleOverrides : team,
            automaticTeam,
          );
          for (const a of targets) {
            for (const id of a.skillIds ?? []) extensions?.resolve(id);
          }
          const risk = await teamApproval(targets);
          if (risk === "allow") return risk;
          return {
            reason:
              "使用 " +
              [...new Set(targets.map((a) => a.model ?? run.model))].join("、") +
              " ，可能额外计费。展开可核对发送内容。交接包含所列成员的回复和草稿。" +
              targets
                .map(
                  (m) =>
                    agentLabel(m) +
                    " · " +
                    (memberTools(m)
                      .map((k) => memberToolLabels[k])
                      .join("、") || "无工具"),
                )
                .join("；") +
              (typeof risk === "object" ? risk.reason : ""),
          };
        }
      }
      if (external.has(name)) return approval();
      if (name.startsWith("mcp__")) {
        if (!deps.tools?.includes(tool) && !extensions?.tools().includes(tool))
          throw new Error("外部工具已断开或发生变化，请重新发起任务。");
        return approval();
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
        return approval();
      }
      // Storage rechecks quotas and reuses identical outputs under a session lock.
      return "allow";
    },
  };
}
