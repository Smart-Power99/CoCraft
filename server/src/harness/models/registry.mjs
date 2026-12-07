import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { ModelCapability, ModelProfile } from "./profile.mjs";

export function chatProfile(settings, protocol = "openai-chat") {
  return ModelProfile.parse({ version: 1, provider: "litellm", kind: "chat", protocol,
    capabilities: ["text", ...(settings.tools !== false ? ["tools"] : []), ...(settings.vision ? ["vision"] : []),
      ...(settings.reasoningEfforts?.length ? ["reasoning"] : []), ...(settings.structured ? ["structured"] : [])],
    ...(settings.contextWindow && { contextWindow: settings.contextWindow }),
  });
}

export const imageProfile = ModelProfile.parse({ version: 1, provider: "litellm", kind: "image", protocol: "openai-images",
  capabilities: ["generateImage", "editImage"] });

/** @param {{id: string, profile: z.infer<typeof ModelProfile>}[]} candidates
 * @param {{selected?: string, required: z.infer<typeof ModelCapability>[]}} options */
export function routeModel(candidates, { selected, required }) {
  const supports = item => required.every(value => item.profile.capabilities.includes(value));
  const chosen = selected === undefined ? candidates.find(supports) : candidates.find(item => item.id === selected);
  if (!chosen || !supports(chosen)) throw new HarnessError("model_incompatible");
  return chosen;
}
