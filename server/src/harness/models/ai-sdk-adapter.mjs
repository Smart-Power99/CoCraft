import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { isStepCount, jsonSchema, streamText } from "ai";
import { HarnessError } from "../core/errors.mjs";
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

/** Single SDK step; no tool execution, retry or application persistence.
 * @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
export async function* executeStep(input, options) {
  yield* executeModel(input, options);
}

/** SDK owns the loop; only the existing read-only skill loader can execute.
 * @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @param {{skills: Map<string, {slug: string, name: string, description: string, body: string}>, skill?: string,
 * authorize: (action: 'model'|'skill', context: {runId: string, stepId: string, signal: AbortSignal}) => Promise<void>}} policy
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
export async function* executeSkillLoop(input, options, policy) {
  if (!(policy?.skills instanceof Map) || typeof policy.authorize !== "function"
    || (policy.skill && !["auto", "none"].includes(policy.skill) && !policy.skills.has(policy.skill))) {
    throw new HarnessError("invalid_input");
  }
  const skills = new Map([...policy.skills].map(([slug, value]) => [slug, { ...value }]));
  yield* executeModel(input, options, { ...policy, skills });
}

/** @param {import('zod').infer<typeof ModelRequest>} input
 * @param {import('./executor.mjs').ModelExecutionOptions} options
 * @param {Parameters<typeof executeSkillLoop>[2]} [policy]
 * @returns {AsyncGenerator<import('zod').infer<typeof ModelChunk>>} */
async function* executeModel(input, options, policy) {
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
    const permit = async (action, operationSignal = signal) => {
      operationSignal.throwIfAborted();
      if (await abortable(policy.authorize(action, { ...context, signal: operationSignal }), operationSignal) !== undefined) throw new HarnessError("forbidden");
      operationSignal.throwIfAborted();
    };
    if (policy && request.tools?.length) throw new HarnessError("invalid_input");
    const skillOptions = policy ? skillInstructions(policy.skills)(policy.skill ?? "auto") : {};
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
    if (skillOptions.additionalSystem) {
      inspect(skillOptions.additionalSystem);
      instructions.push(skillOptions.additionalSystem);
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
    let outputLength = 0;
    if (skillOptions.tools) {
      const loader = skillOptions.tools.load_skill;
      tools = { load_skill: { ...loader, execute: async (args, callOptions) => {
        try {
          const toolSignal = callOptions.abortSignal ? AbortSignal.any([signal, callOptions.abortSignal]) : signal;
          await permit("skill", toolSignal);
          const result = await loader.execute(args, callOptions);
          inspect(result);
          return result;
        } catch (error) { policyFailure = modelFailure(error); controller.abort(); throw error; }
      } } };
    }
    const result = streamText({
      model, messages, tools, instructions: instructions.join("\n\n") || undefined,
      temperature: request.model.temperature, maxOutputTokens: Math.min(request.model.maxOutputTokens ?? limits.maxOutputTokens, limits.maxOutputTokens),
      ...(request.model.reasoningEffort && {
        providerOptions: { [compatible ? "litellm" : "openai"]: { reasoningEffort: request.model.reasoningEffort } },
      }),
      abortSignal: signal, maxRetries: 0, stopWhen: isStepCount(skillOptions.tools ? limits.maxSteps : 1),
      timeout: { stepMs: limits.modelTimeoutMs },
      onChunk: ({ chunk }) => {
        if (chunk.type === "text-delta" || chunk.type === "reasoning-delta" || chunk.type === "tool-input-delta") {
          options.onOutput?.();
          outputLength += chunk.type === "tool-input-delta" ? chunk.delta.length : chunk.text.length;
          if (outputLength > limits.maxOutputChars) {
            policyFailure = new HarnessError("model_output_limit");
            controller.abort();
            throw policyFailure;
          }
        }
      },
      prepareStep: async step => {
        // SDK may advance while the output consumer is paused; don't feed failed tools into another call.
        const previous = step.steps.at(-1);
        if (previous?.toolCalls.some(call => call.invalid)
          || previous?.content.some(part => part.type === "tool-error")) throw new HarnessError("model_error");
        if (step.stepNumber >= limits.maxSteps) throw new HarnessError("model_step_limit");
        if (policy) await permit("model");
        const reservation = options.beforeModel ? await abortable(options.beforeModel(step.stepNumber), signal) : undefined;
        if (reservation && (!Number.isSafeInteger(reservation.maxOutputTokens) || reservation.maxOutputTokens < 1)) throw new HarnessError("budget_exceeded");
        return { ...skillOptions.prepareStep?.(step),
          ...(reservation && { maxOutputTokens: Math.min(reservation.maxOutputTokens, request.model.maxOutputTokens ?? limits.maxOutputTokens) }),
        };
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
        holding = Boolean(skillOptions.tools && step === 0);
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
    if (policy && finish.data.reason === "tool-calls") throw new HarnessError("model_step_limit");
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
    if (options?.signal?.aborted) {
      const reason = options.signal.reason;
      throw reason instanceof HarnessError ? modelFailure(reason) : new HarnessError("cancelled");
    }
    if (timeout?.aborted) throw new HarnessError("model_timeout");
    throw modelFailure(error);
  } finally {
    controller.abort();
  }
}

/** @type {import('./executor.mjs').ModelExecutor} */
export const aiSdkModelExecutor = { execute: executeStep };
