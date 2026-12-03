import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { isStepCount, jsonSchema, streamText } from "ai";
import { asSchema } from "@ai-sdk/provider-utils";
import { HarnessError } from "../core/errors.mjs";
import { LoopProgress } from "../schemas/contracts.mjs";
import { requireRecovery } from "../core/recovery.mjs";
import { persistenceGuard } from "../core/persistence-policy.mjs";
import { ModelChunk, ModelRequest } from "./executor.mjs";
import { modelFailure } from "./errors.mjs";
import { ExecutionLimits } from "../core/execution-policy.mjs";
import { skillInstructions } from "../skills/options.mjs";

export function connectLiteLLM({ baseURL, apiKey, fetch: gatewayFetch = globalThis.fetch }) {
  // LiteLLM exposes these routes via the OpenAI wire format. The configured
  // model names belong to the gateway, and vendor keys stay on the gateway.
  return createOpenAI({
    name: "litellm",
    baseURL,
    apiKey,
    fetch: (url, init) => {
      // The SDK requests Base64 for opaque aliases. LiteLLM drops that field
      // when the selected upstream already returns Base64 unconditionally.
      if (String(url) === baseURL + "/images/generations" && typeof init?.body === "string") {
        const body = JSON.parse(init.body);
        if (body.response_format === "b64_json") {
          return gatewayFetch(url, { ...init, body: JSON.stringify({ ...body, drop_params: true }), redirect: "error" });
        }
      }
      return gatewayFetch(url, { ...init, redirect: "error" });
    },
  });
}

export function createChatModel({ baseURL, apiKey, chatModel, fetch: gatewayFetch = globalThis.fetch }) {
  return createOpenAICompatible({
    name: "litellm", baseURL, apiKey, includeUsage: true,
    fetch: (url, init) => gatewayFetch(url, { ...init, redirect: "error" }),
  }).chatModel(chatModel);
}

export function reportedUsage(usage) {
  // Both locked chat providers synthesize zero for absent fields. Read only reported counters.
  const raw = usage?.raw;
  const result = { estimated: false };
  for (const [field, value] of Object.entries({
    inputTokens: raw?.prompt_tokens,
    outputTokens: raw?.completion_tokens,
    reasoningTokens: raw?.completion_tokens_details?.reasoning_tokens,
  })) {
    if (value != null) {
      if (!Number.isSafeInteger(value) || value < 0) throw new HarnessError("model_error");
      result[field] = value;
    }
  }
  return Object.keys(result).length > 1 ? result : undefined;
}

function splitSafeText(text, secret) {
  let held = secret ? Math.min(secret.length - 1, text.length) : 0;
  while (held && !secret.startsWith(text.slice(-held))) held--;
  return [text.slice(0, text.length - held), text.slice(text.length - held)];
}

async function abortable(promise, signal) {
  let onAbort;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function abortedModelFailure(signal) {
  return signal.reason instanceof HarnessError ? modelFailure(signal.reason) : new HarnessError("cancelled");
}

/** Single SDK step; no tool execution, retry or application persistence.
 * @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
export async function* executeStep(input, options) {
  yield* executeModel(input, options);
}

/** CoCraft runs one model call, commits its disposition, and then owns every tool call.
 * @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @param {{skills: Map<string, {slug: string, name: string, description: string, body: string}>, skill?: string,
 * authorize: (action: 'model'|'skill', context: {runId: string, stepId: string, signal: AbortSignal}) => Promise<void>,
 * restore?: import('../schemas/contracts.mjs').CheckpointValue,
 * boundary?: (phase: 'before-model'|'after-model'|'executing-tools'|'after-tools', loop: import('zod').infer<typeof LoopProgress>) => Promise<unknown>,
 * onComplete?: (loop: import('zod').infer<typeof LoopProgress>) => void}} policy
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
export async function* executeSkillLoop(input, options, policy) {
  if (!(policy?.skills instanceof Map) || typeof policy.authorize !== "function" || input.tools?.length
    || (policy.skill && !["auto", "none"].includes(policy.skill) && !policy.skills.has(policy.skill))) {
    throw new HarnessError("invalid_input");
  }
  const bounds = ExecutionLimits.parse({ maxSteps: options.maxSteps, maxOutputChars: options.maxOutputChars });
  const scoped = skillInstructions(policy.skills)(policy.skill ?? "auto");
  const loader = scoped.tools?.load_skill;
  const signal = options.signal;
  const inspect = persistenceGuard(options.connection.apiKey ? [options.connection.apiKey] : []);
  const context = { runId: input.runId, stepId: input.stepId, signal };
  const progress = LoopProgress.parse(policy.restore?.execution?.loop ?? { modelIndex: 0, usage: [], outputChars: 0, tools: [] });
  const output = { length: progress.outputChars };
  /** @type {Map<string, import('ai').ToolCallPart>} */
  const liveCalls = new Map();
  const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify(value)))), byte => byte.toString(16).padStart(2, "0")).join("");
  const save = phase => policy.boundary?.(phase, LoopProgress.parse({ ...progress, outputChars: output.length }));
  async function permit(action) {
    signal.throwIfAborted();
    if (await abortable(policy.authorize(action, context), signal) !== undefined) throw new HarnessError("forbidden");
    signal.throwIfAborted();
  }
  /** @returns {Promise<import('ai').ModelMessage[]>} */
  async function protocolForTools() {
    if (!progress.tools.length) return [];
    /** @type {import('ai').ToolCallPart[]} */
    const calls = [];
    /** @type {import('ai').ToolModelMessage['content']} */
    const results = [];
    for (const tool of progress.tools) {
      const skill = policy.skills.get(tool.slug);
      if (!skill || tool.status !== "completed") throw new HarnessError("resume_not_ready");
      const value = { name: skill.name, instructions: skill.body };
      if (await digest(value) !== tool.resultRef) throw new HarnessError("resume_not_ready");
      inspect(value);
      const live = liveCalls.get(tool.id);
      const ref = { toolCallId: live?.toolCallId ?? tool.id, toolName: "load_skill" };
      calls.push({ type: "tool-call", ...ref, input: { slug: tool.slug }, ...(live?.providerOptions && { providerOptions: live.providerOptions }) });
      results.push({ type: "tool-result", ...ref, output: { type: "json", value } });
    }
    return [{ role: "assistant", content: calls }, { role: "tool", content: results }];
  }
  try {
    let needsTools = policy.restore && requireRecovery(policy.restore) === "tools";
    while (progress.modelIndex < bounds.maxSteps) {
      if (!needsTools) {
        await permit("model");
        const index = progress.modelIndex;
        const advertised = index === 0 ? loader : undefined;
        const protocol = [...(options.protocolMessages ?? []), ...await protocolForTools()];
        const calls = [];
        /** @type {import('ai').ModelMessage[]} */
        let response = [];
        let finish, usage;
        await save("before-model");
        for await (const chunk of executeModel(input, {
          ...options, protocolMessages: protocol, onProtocol: messages => { response = messages; },
          beforeModel: options.beforeModel && (() => options.beforeModel(index)),
        }, { instructions: scoped.additionalSystem, loader: advertised, output })) {
          if (chunk.type === "tool-call") calls.push(chunk);
          else if (chunk.type === "usage") usage = chunk.usage;
          else if (chunk.type === "finish") finish = chunk;
          else yield chunk;
        }
        signal.throwIfAborted();
        if (!finish || (calls.length && finish.reason !== "tool-calls")) throw new HarnessError("model_error");
        progress.responseRef = crypto.randomUUID();
        progress.usage.push(usage ?? { estimated: false });
        if (finish.reason !== "tool-calls") {
          const totals = { estimated: false };
          for (const field of ["inputTokens", "outputTokens", "reasoningTokens"]) {
            if (!progress.usage.every(value => value[field] !== undefined)) continue;
            totals[field] = progress.usage.reduce((sum, value) => sum + value[field], 0);
            if (!Number.isSafeInteger(totals[field])) throw new HarnessError("model_error");
          }
          if (Object.keys(totals).length > 1) yield ModelChunk.parse({ type: "usage", usage: totals });
          signal.throwIfAborted();
          policy.onComplete?.(LoopProgress.parse({ ...progress, outputChars: output.length }));
          if (options.onProtocol) await abortable(Promise.resolve(options.onProtocol([...protocol, ...response])), signal);
          signal.throwIfAborted();
          yield finish;
          return;
        }
        if (!advertised || index + 1 >= bounds.maxSteps) throw new HarnessError("model_step_limit");
        if (calls.length > 64 || new Set(calls.map(call => call.toolCallId)).size !== calls.length) throw new HarnessError("model_error");
        const protocolCalls = response.flatMap(message => message.role === "assistant" && Array.isArray(message.content)
          ? message.content.filter(part => part.type === "tool-call") : []);
        const tools = [];
        for (const call of calls) {
          const parsed = await asSchema(advertised.inputSchema).validate?.(call.input);
          if (call.toolName !== "load_skill" || !parsed?.success) throw new HarnessError("model_error");
          const id = crypto.randomUUID();
          const protocolCall = protocolCalls.find(part => part.toolCallId === call.toolCallId);
          if (protocolCall) {
            liveCalls.set(id, protocolCall);
            if (Object.keys(protocolCall.providerOptions ?? {}).length) progress.requiresLiveProtocol = true;
          }
          tools.push({ id, slug: parsed.value.slug, status: /** @type {const} */ ("pending") });
        }
        progress.tools = tools;
        await save("after-model");
      }
      if (!loader || progress.modelIndex !== 0 || progress.modelIndex + 1 >= bounds.maxSteps) throw new HarnessError("resume_not_ready");
      for (const tool of progress.tools) {
        if (tool.status === "completed") continue;
        await permit("skill");
        const args = await asSchema(loader.inputSchema).validate?.({ slug: tool.slug });
        if (!args?.success) throw new HarnessError("resume_not_ready");
        tool.status = "executing";
        await save("executing-tools");
        signal.throwIfAborted();
        const value = await abortable(Promise.resolve(loader.execute(args.value, { toolCallId: tool.id, messages: [], abortSignal: signal, context: {} })), signal);
        inspect(value);
        tool.status = "completed";
        tool.resultRef = await digest(value);
        await save("executing-tools");
      }
      progress.modelIndex++;
      await save("after-tools");
      needsTools = false;
    }
  } catch (error) {
    if (signal.aborted) throw abortedModelFailure(signal);
    throw modelFailure(error);
  }
}

/** @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @param {{instructions?: string, loader?: ReturnType<ReturnType<typeof skillInstructions>>['tools']['load_skill'], output: {length:number}}} [stepOptions]
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
async function* executeModel(input, options, stepOptions) {
  const controller = new AbortController();
  let timeout;
  let signal;
  try {
    const parsed = ModelRequest.safeParse(input);
    if (!parsed.success || !(options?.signal instanceof AbortSignal)
      || !options.connection || typeof options.connection.apiKey !== "string"
      || typeof options.connection.baseURL !== "string"
      || ![undefined, "openai-chat", "openai-compatible"].includes(options.connection.api)
      || (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0))) {
      throw new HarnessError("invalid_input");
    }
    const bounds = ExecutionLimits.safeParse({
      modelTimeoutMs: options.modelTimeoutMs, maxSteps: options.maxSteps, maxOutputChars: options.maxOutputChars,
    });
    if (!bounds.success) throw new HarnessError("invalid_input");
    const limits = bounds.data;
    const request = parsed.data;
    timeout = AbortSignal.timeout(options.timeoutMs ?? 180_000);
    signal = AbortSignal.any([options.signal, controller.signal, timeout]);
    signal.throwIfAborted();
    const inspect = persistenceGuard(options.connection.apiKey ? [options.connection.apiKey] : []);
    inspect(request);
    const context = { runId: request.runId, stepId: request.stepId, signal };
    /** @type {import('ai').ModelMessage[]} */
    const messages = [];
    const instructions = [];
    let hasConversation = false;
    for (const message of request.messages) {
      if (message.role === "system") {
        if (hasConversation) throw new HarnessError("invalid_input");
        instructions.push(message.parts.filter(part => part.type === "text").map(part => part.text).join("\n"));
        continue;
      }
      hasConversation = true;
      /** @type {Array<import('ai').TextPart | import('ai').FilePart>} */
      const content = [];
      for (const part of message.parts) {
        if (part.type === "text") content.push({ type: "text", text: part.text });
        else {
          if (!options.readImage) throw new HarnessError("invalid_input");
          const image = await abortable(options.readImage(part.fileId, context), signal);
          signal.throwIfAborted();
          if (!(image?.bytes instanceof Uint8Array) || !image.bytes.length
            || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(image.mediaType)) {
            throw new HarnessError("invalid_input");
          }
          content.push({ type: "file", data: image.bytes, mediaType: image.mediaType });
        }
      }
      messages.push({ role: message.role, content });
    }
    // This tail comes only from the authorized server caller, never from ModelRequest/UI parts.
    if (options.protocolMessages) {
      inspect(options.protocolMessages);
      messages.push(...options.protocolMessages);
    }
    if (stepOptions?.instructions) {
      inspect(stepOptions.instructions);
      instructions.push(stepOptions.instructions);
    }
    const compatible = options.connection.api === "openai-compatible";
    const model = compatible
      ? createChatModel({ ...options.connection, chatModel: request.model.modelId })
      : connectLiteLLM(options.connection).chat(request.model.modelId);
    /** @type {import('ai').ToolSet} */
    let tools = Object.fromEntries((request.tools ?? []).map(tool => [tool.name, {
      description: tool.description, inputSchema: jsonSchema(tool.inputSchema),
    }]));
    let policyFailure;
    const output = stepOptions?.output ?? { length: 0 };
    if (stepOptions?.loader) {
      const { description, inputSchema } = stepOptions.loader;
      tools = { load_skill: { description, inputSchema } };
    }
    const result = streamText({
      model, messages, tools, instructions: instructions.join("\n\n") || undefined,
      temperature: request.model.temperature, maxOutputTokens: Math.min(request.model.maxOutputTokens ?? limits.maxOutputTokens, limits.maxOutputTokens),
      ...(request.model.reasoningEffort && {
        providerOptions: { [compatible ? "litellm" : "openai"]: { reasoningEffort: request.model.reasoningEffort } },
      }),
      abortSignal: signal, maxRetries: 0, stopWhen: isStepCount(1),
      timeout: { stepMs: limits.modelTimeoutMs },
      onChunk: ({ chunk }) => {
        if (chunk.type === "text-delta" || chunk.type === "reasoning-delta" || chunk.type === "tool-input-delta") {
          options.onOutput?.();
          output.length += chunk.type === "tool-input-delta" ? chunk.delta.length : chunk.text.length;
          if (output.length > limits.maxOutputChars) {
            policyFailure = new HarnessError("model_output_limit");
            controller.abort();
            throw policyFailure;
          }
        }
      },
      prepareStep: async () => {
        const reservation = options.beforeModel ? await abortable(options.beforeModel(0), signal) : undefined;
        if (reservation && (!Number.isSafeInteger(reservation.maxOutputTokens) || reservation.maxOutputTokens < 1)) throw new HarnessError("budget_exceeded");
        return reservation && { maxOutputTokens: Math.min(reservation.maxOutputTokens, request.model.maxOutputTokens ?? limits.maxOutputTokens) };
      },
      onAbort: ({ reason }) => { if (reason instanceof DOMException && reason.name === "TimeoutError") policyFailure = new HarnessError("model_timeout"); },
      onError: () => {}, telemetry: { isEnabled: false },
    });
    let failure, finish;
    const usages = [];
    let reasoning = "";
    let textTail = "";
    let toolCalls = 0;
    let step = -1, held = "", holding = false, dropping = false;
    for await (const part of result.fullStream) {
      // Drain on abort/error so SDK internal tees and the HTTP stream can close.
      if (signal.aborted || failure) continue;
      if (part.type === "start-step") {
        step++;
        holding = Boolean(stepOptions?.loader && step === 0);
        dropping = false;
        held = "";
      } else if (part.type === "error" || part.type === "tool-error" || (part.type === "tool-call" && part.invalid)) {
        failure = modelFailure(part.error);
        controller.abort();
      } else if (part.type === "abort") {
        failure = new HarnessError("cancelled");
      } else if (part.type === "text-delta" && part.text && !dropping) {
        let incoming = part.text;
        if (holding) {
          held += incoming;
          if (Array.from(held).length < 80 && !held.includes("\n")) continue;
          incoming = held; held = ""; holding = false;
        }
        textTail += incoming;
        inspect(textTail);
        const [text, tail] = splitSafeText(textTail, options.connection.apiKey);
        textTail = tail;
        if (text) yield ModelChunk.parse({ type: "text-delta", text });
      } else if (part.type === "tool-input-start" || part.type === "tool-call") {
        if (holding) { held = ""; holding = false; dropping = true; }
        if (part.type !== "tool-call") continue;
        const chunk = ModelChunk.parse({ type: "tool-call", toolCallId: part.toolCallId,
          toolName: part.toolName, input: part.input, visibility: "private" });
        inspect(chunk);
        toolCalls++;
        yield chunk;
      } else if (part.type === "reasoning-delta" && options.summarizeReasoning) {
        reasoning += part.text;
        if (reasoning.length > 100_000) throw new HarnessError("model_error");
      } else if (part.type === "finish-step") {
        usages.push(reportedUsage(part.usage) ?? { estimated: false });
        if (holding) {
          holding = false;
          textTail += held; held = "";
          inspect(textTail);
          const [text, tail] = splitSafeText(textTail, options.connection.apiKey);
          textTail = tail;
          if (text) yield ModelChunk.parse({ type: "text-delta", text });
        }
      } else if (part.type === "finish") {
        finish = ModelChunk.safeParse({ type: "finish", reason: part.finishReason });
        if (!finish.success) failure = new HarnessError("model_error");
      }
    }
    if (policyFailure) throw policyFailure;
    if (failure) throw failure;
    signal.throwIfAborted();
    if (!finish?.success || finish.data.type !== "finish"
      || (finish.data.reason === "tool-calls" && !toolCalls)) throw new HarnessError("model_error");
    if (textTail) yield ModelChunk.parse({ type: "text-delta", text: textTail });
    signal.throwIfAborted();
    if (options.onProtocol) {
      // Deliberately exclude response headers/body and SDK request metadata.
      const protocol = await result.responseMessages;
      inspect(protocol);
      await abortable(Promise.resolve(options.onProtocol(protocol)), signal);
    }
    if (reasoning && options.summarizeReasoning && finish.data.reason !== "content-filter") {
      const summary = await abortable(Promise.resolve(options.summarizeReasoning(reasoning, context)), signal);
      signal.throwIfAborted();
      if (summary) {
        const chunk = ModelChunk.parse({ type: "reasoning-summary", text: summary, visibility: "public" });
        inspect(chunk);
        yield chunk;
      }
    }
    signal.throwIfAborted();
    const usage = { estimated: false };
    for (const field of ["inputTokens", "outputTokens", "reasoningTokens"]) {
      // A sum is known only when every SDK step reported this counter.
      if (usages.length && usages.every(value => value[field] !== undefined)) {
        usage[field] = usages.reduce((sum, value) => sum + value[field], 0);
        if (!Number.isSafeInteger(usage[field])) throw new HarnessError("model_error");
      }
    }
    if (Object.keys(usage).length > 1) yield ModelChunk.parse({ type: "usage", usage });
    signal.throwIfAborted();
    yield finish.data;
  } catch (error) {
    if (options?.signal?.aborted) throw abortedModelFailure(options.signal);
    if (timeout?.aborted) throw new HarnessError("model_timeout");
    throw modelFailure(error);
  } finally {
    controller.abort();
  }
}

/** @type {import('./executor.mjs').ModelExecutor} */
export const aiSdkModelExecutor = { execute: executeStep };
