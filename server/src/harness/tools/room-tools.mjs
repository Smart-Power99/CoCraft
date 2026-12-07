import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { failedToolResult } from "./results.mjs";

const id = z.uuid();
const version = z.strictObject({ roomId: id, artifactId: id, versionId: id });
const goal = z.strictObject({ roomId: id, name: z.string(), confirmed: z.array(z.string()),
  adopted: z.array(z.strictObject({ rootId: id, versionId: id })) });
export const roomSuggestionName = "suggest_room_operation";
export const roomSuggestionInput = z.strictObject({
  kind: z.enum(["notes", "generate", "revise"]), text: z.string().trim().min(1).max(1500), baseId: id.optional(),
}).refine(value => (value.kind === "revise") === Boolean(value.baseId));

export function roomTools(content) {
  function tool({ name, description, inputSchema, outputSchema, action, effect, run, preview,
    enabled = () => true, inScope = () => true }) {
    const toolId = `cocraft.${name}`;
    return {
      definition: { id: toolId, name, version: 1, description, inputSchema, outputSchema,
        source: { kind: "builtin", id: "cocraft.room" }, permissions: [toolId],
        risk: action ? "write" : "read", ...(action && { approvalRequired: true }),
        timeoutMs: 5000, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: !action, parallel: !action },
      effect,
      available(scope) {
        try { return enabled(scope) && Boolean(content.toolRoom(scope, action)); }
        catch (error) { if ([403, 404].includes(error.status)) return false; throw error; }
      },
      bind(args, scope) {
        if (!inScope(args, scope)) return null;
        try { return action ? content.toolTarget(scope, action, args) : { kind: "room", id: content.toolRoom(scope).id }; }
        catch (error) { if ([400, 403, 404, 409].includes(error.status)) return null; throw error; }
      },
      describe(args, scope) {
        return { description, action, ...(preview && { preview: preview(args, scope) }) };
      },
      async execute(args, scope, context, approved) {
        try {
          const modelContent = await run(args, scope, context, approved);
          return { status: "completed", modelContent, displayData: { title: description },
            artifactRefs: outputSchema === version ? [{ artifactId: modelContent.artifactId, versionId: modelContent.versionId }] : [],
            usage: null, error: null };
        } catch (error) {
          if ([403, 404].includes(error.status)) return failedToolResult("denied", new HarnessError("forbidden"));
          if (error.status === 409) return failedToolResult("failed", new HarnessError("conflict"));
          throw error;
        }
      },
    };
  }

  return [
    tool({ name: "read_room_goal", description: "读取当前房间的名称、已确认的讨论事项和已采用的作品版本",
      inputSchema: z.strictObject({}), outputSchema: goal, run: (_args, scope) => content.readSharedGoal(scope) }),
    tool({ name: roomSuggestionName, description: "建议一项房间操作，供成员确认。notes 整理笔记，generate 生成草稿，revise 基于授权版本改版。这个工具不会创建、分享或采用作品。",
      inputSchema: roomSuggestionInput, outputSchema: z.strictObject({ accepted: z.literal(true) }),
      enabled: scope => scope.visibility === "room" && Array.isArray(scope.suggestionVersions),
      inScope: (args, scope) => args.kind !== "revise" || scope.suggestionVersions?.includes(args.baseId),
      run: () => ({ accepted: true }) }),
    tool({ name: "create_artifact_draft", description: "创建一份房间作品候选，需成员批准后才会发布到作品版本树",
      inputSchema: z.strictObject({ expectedHead: id.nullable(), text: z.string().trim().min(1).max(30_000) })
        .refine(args => args.expectedHead === null),
      outputSchema: version, action: "publish", effect: "将在房间中创建独立候选版本，不会改变当前采用作品。",
      preview: args => args.text, run: (args, scope, context, approved) => content.toolCandidate(scope,
        { ...args, baseId: null }, context, approved) }),
    tool({ name: "revise_artifact", description: "基于指定的已授权作品版本生成修改候选，需成员批准后才会发布",
      inputSchema: z.strictObject({ baseId: id, expectedHead: id.nullable(), text: z.string().trim().min(1).max(30_000) }),
      outputSchema: version, action: "publish", effect: "将在固定基线之上创建独立候选版本，不会改变当前采用作品。",
      inScope: (args, scope) => scope.suggestionVersions?.includes(args.baseId) === true,
      preview: args => args.text, run: (args, scope, context, approved) => content.toolCandidate(scope, args, context, approved) }),
    tool({ name: "propose_room_candidate", description: "将固定文本版本分享到当前房间，供成员查看和讨论",
      inputSchema: z.strictObject({ baseId: id.nullable(), expectedHead: id.nullable(), text: z.string().trim().min(1).max(4000) }),
      outputSchema: version, action: "publish", effect: "房间成员可以看到该候选，采用版本保持原样。",
      preview: args => args.text, run: (args, scope, context, approved) => content.toolCandidate(scope, args, context, approved) }),
    tool({ name: "request_room_adoption", description: "请求把指定候选版本设为当前房间采用的作品版本",
      inputSchema: z.strictObject({ versionId: id, expectedHead: id.nullable() }), outputSchema: version,
      action: "adopt", effect: "采用后，房间成员会在舞台看到这个版本。",
      preview: (args, scope) => content.readVersionForMember(scope.roomId, scope.actorId, args.versionId).title,
      run: (args, scope, _callId, approved) => content.toolAdopt(scope, args, approved) }),
  ];
}
