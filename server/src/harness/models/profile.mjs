import { z } from "zod";

export const ModelCapability = z.enum(["text", "reasoning", "vision", "tools", "structured", "generateImage", "editImage", "embedding"]);
export const ModelProfile = z.strictObject({
  version: z.literal(1),
  provider: z.literal("litellm"),
  kind: z.enum(["chat", "image", "embedding"]),
  protocol: z.enum(["openai-chat", "openai-compatible", "openai-images", "openai-embeddings"]),
  capabilities: z.array(ModelCapability).max(8),
  contextWindow: z.int().min(1024).max(2_000_000).optional(),
}).refine(profile => profile.kind === "chat" ? ["openai-chat", "openai-compatible"].includes(profile.protocol)
  : profile.protocol === (profile.kind === "image" ? "openai-images" : "openai-embeddings"));
