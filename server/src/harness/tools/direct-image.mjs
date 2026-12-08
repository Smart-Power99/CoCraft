import { createHash, randomUUID } from "node:crypto";
import { createToolRegistry } from "./registry.mjs";
import { createToolExecutor } from "./executor.mjs";
import { createToolPolicy } from "./policy.mjs";
import { canonicalJson } from "../schemas/canonical-json.mjs";
import { toolResultForModel } from "./results.mjs";
import { HarnessError } from "../core/errors.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(canonicalJson(value))).digest("hex");

// Explicit user invocation grants this one bounded purchase; it does not grant subsequent model tools.
export async function* executeDirectImage({ run, controls, service, scope, args, restore, complete, authorize }) {
  const name = args.referenceIds.length ? "edit_image" : "generate_image";
  const tool = service.tools().find(tool => tool.definition.name === name);
  const registry = createToolRegistry();
  registry.register(tool.definition, (args, context) => service.execute(args, scope, context));
  const tools = registry.discover({ agentToolIds: new Set(run.definition.tools), permissions: new Set(tool.definition.permissions) });
  const executor = createToolExecutor(tools);
  const contextVersion = digest([run.input, run.definition]);
  const loop = restore?.execution.loop ?? { modelIndex: 0, responseRef: randomUUID(), usage: [{ estimated: false }],
    outputChars: 0, tools: [{ id: randomUUID(), name, version: 1, args, status: "pending" }] };
  const call = loop.tools[0], context = { runId: run.id, stepId: controls.stepId, toolCallId: call.id, signal: controls.signal };
  let result;
  if (call.status === "completed") result = service.result(call.id);
  else {
    if (!restore) await controls.beforeModel(0);
    const boundary = update => controls.boundary("executing-tools", contextVersion, loop, update);
    await boundary({ type: "request", id: call.id, toolName: name, definition: { id: tool.definition.id, version: 1 }, args, externalEffect: true });
    const decide = createToolPolicy({ tools,
      checkSubject: async () => { await authorize(); return true; },
      checkResource: () => service.bind(args, scope, name) !== null,
      checkBudget: controls.beforeTool, readApproval: async () => "approved" });
    result = await executor.execute(name, args, context, { decide,
      persistIntent: async () => { call.status = "executing"; await boundary({ type: "start", id: call.id }); },
      persistResult: async value => {
        if (value.status === "unknown") throw new HarnessError("tool_result_unknown");
        call.status = "completed"; call.resultRef = digest(toolResultForModel(value).value);
        if (value.error) call.errorCode = value.error.code;
        await boundary({ type: value.status === "completed" ? "complete" : value.status === "denied" ? "deny" : "fail",
          id: call.id, resultRef: call.resultRef, result: value });
      },
    });
  }
  if (result === "require-approval" || result.status !== "completed") throw new HarnessError(result === "require-approval" ? "forbidden" : result.error.code);
  const text = result.modelContent.images.map(image => `![生成图片](${image.url})`).join("\n\n");
  loop.outputChars = text.length;
  complete(loop);
  yield { type: "text-delta", text };
  yield { type: "finish", reason: "stop" };
}
