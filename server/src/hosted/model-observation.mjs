import { parseJsonEventStream } from "@ai-sdk/provider-utils";
import { z } from "zod";

const personalChunk = z.object({
  choices: z.array(z.object({
    delta: z.object({ reasoning_content: z.string().nullish(), refusal: z.string().nullish() }).nullish(),
    finish_reason: z.string().nullish(),
  })).optional(),
  usage: z.object({
    completion_tokens_details: z.object({ reasoning_tokens: z.int().min(0).nullish() }).nullish(),
  }).nullish(),
});

export function observePersonalResponse(gatewayFetch = globalThis.fetch, observation, onReasoning) {
  return async (url, init) => {
    const response = await gatewayFetch(url, init);
    if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("text/event-stream")) return response;
    // Observe fields the OpenAI chat adapter buffers, discards, or normalizes to a default.
    const reader = parseJsonEventStream({ stream: response.clone().body, schema: personalChunk }).getReader();
    observation.pending.push((async () => {
      let reasoningTokens;
      try {
        while (!init?.signal?.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value.success) continue;
          const { choices, usage } = value.value;
          const choice = choices?.[0];
          if (choice?.delta?.reasoning_content?.trim()) onReasoning();
          if (choice?.delta?.refusal && observation.refusal.length < 4000) {
            observation.refusal += choice.delta.refusal.slice(0, 4000 - observation.refusal.length);
          }
          if (choice?.finish_reason === "content_filter") observation.filtered = true;
          reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens ?? reasoningTokens;
        }
      } catch {
        if (!init?.signal?.aborted) console.error("Hosted 无法读取模型回复状态");
      } finally {
        if (reasoningTokens !== undefined) observation.reasoningTokens = (observation.reasoningTokens ?? 0) + reasoningTokens;
        void reader.cancel().catch(() => {});
      }
    })());
    return response;
  };
}
