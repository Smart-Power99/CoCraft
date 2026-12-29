import { unpack } from "./code-project.ts";
import { conversationScope, offline } from "./query-scope.ts";
import { createHash } from "node:crypto";
import { teamText } from "./verification.ts";
import { resolveMember, plannedTeam } from "@cocraft/protocol";
import { projectReference } from "./project-reference.ts";
import { recall } from "@cocraft/protocol";
import { approvalFor, autoCandidate } from "./approval-policy.ts";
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
  "skill_resource",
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

  type Source = ReturnType<NonNullable<ToolAccess["materials"]>>[number] & { kind: string };
  const snapshots = new WeakMap<object, Map<string, Source>>();
  const scopedSources = new WeakMap<object, Map<string, Source>>();
  async function resolveMaterials(
    input: object,
    jobs: { member: string; fileIds?: string[]; codePath?: string }[],
  ) {
    const scoped = new Map<string, Source>();
    const projects = new Map<string, ReturnType<typeof unpack>>();
    const previous = scopedSources.get(input);
    const cached = snapshots.get(input);
    // Approval and member dispatch share the same validated argument object.
    // Recheck the pinned bytes without downloading and parsing each file again.
    const versions = cached
      ? await deps.sessionFiles?.versions(sessionId, [...cached.keys()])
      : undefined;
    const sources = new Map<string, Source>();
    const labels: string[] = [];
    for (const job of jobs) {
      if (job.codePath && (job.fileIds?.length ?? 0) > 1)
        throw Error("每个代码任务只能指定一个项目版本。");
      for (const id of job.fileIds ?? []) {
        if (!deps.sessionFiles) throw new Error("文件服务不可用");
        if (!sources.has(id)) {
          const prior = cached?.get(id);
          const file = cached
            ? versions?.find((v) => v.id === id)
            : await deps.sessionFiles.get(sessionId, id);
          if (!file) throw new Error("委派文件已变化，请重新核对。");
          const tool =
            file.kind === "docx"
              ? "word_read"
              : file.kind === "xlsx"
                ? "excel_read"
                : "read_attachment";
          if (deps.extensions?.allowTool(tool) === false) throw new Error("文件读取已停用");
          const digest =
            "bytes" in file ? createHash("sha256").update(file.bytes).digest("hex") : file.digest;
          if (
            cached &&
            (!prior ||
              prior.digest !== digest ||
              prior.name !== file.name ||
              prior.kind !== file.kind)
          )
            throw new Error("委派文件已变化，请重新核对。");
          if ("bytes" in file) {
            if (job.codePath)
              projects.set(id, file.kind === "html" ? unpack(file.bytes.toString()) : undefined);
            sources.set(id, {
              id,
              name: file.name,
              kind: file.kind,
              digest,
              text: job.codePath ? "" : await teamText(file),
            });
          } else if (prior) sources.set(id, prior);
        }
        const base = sources.get(id)!;
        const key = id + ":" + (job.codePath ?? "");
        if (!scoped.has(key)) {
          if (cached) {
            const pinned = previous?.get(key);
            if (!pinned) throw Error("委派路径已变化。");
            scoped.set(key, pinned);
          } else if (job.codePath) {
            const project = projects.get(id);
            const text =
              job.codePath === "index.html"
                ? project?.index
                : project?.files.find((f) => f.path === job.codePath)?.content;
            if (!text?.trim() || text.length > 6000)
              throw Error(
                "需要有效的项目路径且源码不超过 6000 字符。长文件请改用 material 传相关原文片段并省略 fileIds。",
              );
            scoped.set(key, { ...base, name: base.name + " / " + job.codePath, text });
          } else {
            if (projects.has(id)) throw Error("同一项目分工请分别指定 codePath。");
            scoped.set(key, base);
          }
        }
        labels.push(job.member + " ← " + scoped.get(key)!.name + " · " + id.slice(0, 8));
      }
    }
    if (sources.size) {
      snapshots.set(input, sources);
      scopedSources.set(input, scoped);
    }
    return {
      files: [...scoped.values()],
      notice: labels.length ? "发送附件正文：" + labels.join("；") + "。" : "",
    };
  }
  const adaptive = !!(
    !input.noTools &&
    input.interactive &&
    !input.planMode &&
    !mention &&
    !input.skillId &&
    !input.skillIds?.length &&
    !input.checkpointRunId &&
    !input.executePlanId
  );
  const scope =
    adaptive && !input.advanceGoal
      ? await conversationScope(deps.store, sessionId, input)
      : undefined;
  const query = scope?.query ? { prior: scope.prior, reset: scope.reset } : undefined;
  const localOnly = offline.test(input.input) || offline.test(input.goal ?? "");
  const discoverable = new Map<string, Parameters<ToolAccess["check"]>[1]>();
  const reference =
    !input.noTools &&
    !query &&
    project &&
    deps.sessionFiles &&
    input.interactive &&
    !input.planMode &&
    !input.checkpointRunId &&
    !input.advanceGoal &&
    context.policy !== "readonly" &&
    agent?.policy !== "readonly"
      ? await projectReference(
          deps.sessionFiles,
          actorId,
          project.id,
          sessionId,
          input.input,
          (name) => deps.extensions?.allowTool(name) !== false,
        )
      : undefined;
  const external = new Set(["web_search", "web_read", "delegate_task", "review_file"]);
  function permits(policy: typeof context.policy, rawName: string) {
    const name = aliases.get(rawName) ?? rawName;
    if (
      (name === "delegate_task" || name === "review_file") &&
      /(?:不用|无需|不需要|不要|禁止|别)(?:再)?(?:团队|分工|委派|协作|调用助手)|独自完成/.test(
        [input.goal, input.input].join("\n"),
      )
    )
      return false;
    if (name === "load_skill") return adaptive;
    if (localOnly && (external.has(name) || name.startsWith("mcp__") || name === "image_gen"))
      return false;
    if (deps.extensions?.allowTool(name) === false) return false;
    if (query) {
      if (name === "request_user_input" || (read.has(name) && name !== "bash")) return true;
      if (name !== "web_read" && name !== "web_search" && !discoverable.has(name)) return false;
    }
    if (name === "request_user_input" || name === "update_tasks" || read.has(name)) return true;
    if (policy === "readonly" || agent?.policy === "readonly") return false;
    if (external.has(name) || name === "image_gen" || name.startsWith("mcp__"))
      return policy === "standard" && agent?.policy !== "local";
    if (name === "use_project_file") return !!reference;
    return create.has(name);
  }
  const ids = [
    ...new Set([
      ...(input.skillIds ?? (input.skillId ? [input.skillId] : [])),
      ...(agent?.skillIds ?? []),
    ]),
  ];
  const discovery: ToolAccess["discovery"] = adaptive
    ? { entries: [], recent: scope?.recent ?? [], fresh: scope?.fresh ?? false }
    : undefined;
  const ext = deps.extensions;
  if (discovery && ext) {
    for (const info of ext.catalog()) {
      const remote = info.id.startsWith("mcp-");
      if (remote && (context.policy !== "standard" || localOnly)) continue;
      const skill = ext.resolve(info.id);
      if (!skill || (input.advanceGoal && skill.installed)) continue;
      if (remote) {
        // Discovery never grants mutation rights. The actual request still goes through approvalFor.
        const candidates = ext
          .tools()
          .filter((t) => skill.tools.includes(t.name) && autoCandidate(t));
        if (!candidates.length) continue;
        for (const tool of candidates) discoverable.set(tool.name, tool);
        discovery.entries.push({
          skill: {
            ...skill,
            description: candidates
              .map((t) => t.label + " " + t.description.slice(0, 64))
              .join(" · "),
            tools: candidates.map((t) => t.name),
          },
          remote: candidates,
          valid: () => candidates.every((t) => ext.tools().includes(t)),
        });
      } else {
        discovery.entries.push({
          skill,
          remote: [],
          valid: () =>
            ext.available(skill.id) && (!skill.installed || ext.skills.get(skill.id) === skill),
        });
      }
    }
  }
  const installed = ids
    .filter((id) => id.startsWith("user-"))
    .map((id) => [id, deps.extensions?.skills.get(id)] as const);
  return {
    actorId,
    materials: (input, ids, codePath) =>
      ids.map((id) => {
        const source = scopedSources.get(input)?.get(id + ":" + (codePath ?? ""));
        if (!source) throw new Error("附件未授权");
        return source;
      }),
    automaticTeam,
    adaptive: adaptive && !query,
    roleOverrides,
    agent,
    team,
    project: project
      ? {
          name: project.name,
          reference: reference?.tool,
          recall: (query) =>
            recall(project.notes, query, project.autoEnabled ? project.autoNotes : []),
          shares: async (other) => (await deps.store.projectFor(actorId, other))?.id === project.id,
        }
      : undefined,
    approvalMode,
    accountMemory: profile.enabled ? profile.memory : "",
    query,
    discovery,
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
      if (query && name.startsWith("mcp__") && discoverable.get(name) !== tool)
        throw new Error("查询工具已变化，请重新选择。");
      if (!permits(current.policy, name)) throw new Error("当前会话规则已禁止该操作。");
      if (name === "request_user_input" || name === "update_tasks" || name === "load_skill")
        return "allow";
      if (
        name === "skill_resource" &&
        args &&
        typeof args === "object" &&
        "input" in args &&
        (input.planMode || current.policy === "readonly" || agent?.policy === "readonly")
      )
        throw Error("当前权限禁止技能脚本。");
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
      if (name === "use_project_file" && reference) return reference.check(args);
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
        const teamApproval = async (members: typeof team, files: Source[]) => {
          const risk = await approval({
            args,
            files,
            instructions: members.map((m) => m.instructions),
          });
          if (risk === "allow" && members.some((m) => m.model && m.model !== run.model))
            return { reason: "分工涉及其他模型，请确认材料的发送范围。" };
          return risk;
        };
        const dynamic = adaptive && !query && !!args && typeof args === "object" && "jobs" in args;
        if (automaticTeam || plannedTeam(team) || dynamic) {
          const targets = planTargets(
            args as TeamPlan,
            automaticTeam ? roleOverrides : team,
            automaticTeam || dynamic,
          );
          for (const a of targets) {
            for (const id of a.skillIds ?? []) extensions?.resolve(id);
          }
          const plan = args as TeamPlan;
          for (const [i, job] of plan.jobs.entries()) {
            if (job.fileIds?.length && !memberTools(targets[i]!).includes("search_material"))
              throw new Error("该成员未开启检索材料。");
          }
          const { files, notice } = await resolveMaterials(plan, plan.jobs);
          const risk = await teamApproval(targets, files);
          if (risk === "allow") return risk;
          return {
            reason:
              notice +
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
        const single = args as { fileIds?: string[] };
        if (single.fileIds?.length) {
          const { files, notice } = await resolveMaterials(single, [
            { member: "独立助手", fileIds: single.fileIds },
          ]);
          const risk = await approval({ args, files });
          return risk === "allow"
            ? risk
            : {
                reason:
                  notice +
                  "将单独发送给当前模型，可能产生额外费用。" +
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
