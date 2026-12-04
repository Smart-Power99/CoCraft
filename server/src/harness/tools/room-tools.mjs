import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { failedToolResult } from "./results.mjs";

const id = z.uuid();
const version = z.strictObject({ roomId: id, artifactId: id, versionId: id });
const goal = z.strictObject({ roomId: id, name: z.string(), confirmed: z.array(z.string()),
  adopted: z.array(z.strictObject({ rootId: id, versionId: id })) });

export function roomTools(content) {
  function tool({ name, description, inputSchema, outputSchema, action, effect, run, preview }) {
    const toolId = `cocraft.${name}`;
    return {
      definition: { id: toolId, name, version: 1, description, inputSchema, outputSchema,
        source: { kind: "builtin", id: "cocraft.room" }, permissions: [toolId],
        risk: action ? "write" : "read", ...(action && { approvalRequired: true }),
        timeoutMs: 5000, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: !action, parallel: !action },
      effect,
      available(scope) {
        try { return Boolean(content.toolRoom(scope, action)); }
        catch (error) { if ([403, 404].includes(error.status)) return false; throw error; }
      },
      bind(args, scope) {
        try { return action ? content.toolTarget(scope, action, args) : { kind: "room", id: content.toolRoom(scope).id }; }
        catch (error) { if ([400, 403, 404, 409].includes(error.status)) return null; throw error; }
      },
      describe(args, scope) {
        return { description, action, ...(preview && { preview: preview(args, scope) }) };
      },
      execute(args, scope, context, approved) {
        try {
          const modelContent = run(args, scope, context.toolCallId, approved);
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
    tool({ name: "propose_room_candidate", description: "将固定文本版本分享到当前房间，供成员查看和讨论",
      inputSchema: z.strictObject({ baseId: id.nullable(), expectedHead: id.nullable(), text: z.string().trim().min(1).max(4000) }),
      outputSchema: version, action: "publish", effect: "房间成员可以看到该候选，采用版本保持原样。",
      preview: args => args.text, run: (args, scope, callId, approved) => content.toolCandidate(scope, args, callId, approved) }),
    tool({ name: "request_room_adoption", description: "请求把指定候选版本设为当前房间采用的作品版本",
      inputSchema: z.strictObject({ versionId: id, expectedHead: id.nullable() }), outputSchema: version,
      action: "adopt", effect: "采用后，房间成员会在舞台看到这个版本。",
      preview: (args, scope) => content.readVersionForMember(scope.roomId, scope.actorId, args.versionId).title,
      run: (args, scope, _callId, approved) => content.toolAdopt(scope, args, approved) }),
  ];
}
