import { AgentDefinition } from "../schemas/contracts.mjs";
import { imageProfile } from "../models/registry.mjs";
import { HarnessError } from "./errors.mjs";

export const hostedAgentVersion = 5;
const builtins = Object.freeze({
  chat: { id: "hosted-personal", permissions: ["skills", "resources", "input", "integrations"] },
  room: { id: "hosted-room", permissions: ["skills", "resources", "integrations"] },
  workspace: { id: "hosted-workspace", permissions: ["skills", "resources", "input", "integrations"] },
  creation: { id: "hosted-creation", permissions: [] },
  image: { id: "local-image", permissions: [] },
});

export function builtInAgent(kind) {
  if (!Object.hasOwn(builtins, kind)) throw new HarnessError("invalid_input");
  return { ...builtins[kind], permissions: [...builtins[kind].permissions], kind, version: hostedAgentVersion };
}

export function defineAgent(kind, { instructions, model, tools, skills, skillRevisions, configRevision }) {
  const { permissions, ...builtin } = builtInAgent(kind);
  return AgentDefinition.parse({ ...builtin, systemPrompt: instructions,
    model: kind === "image" ? { ...model, profile: model.profile ?? imageProfile } : model,
    tools, skills, ...(skillRevisions && { skillRevisions }), ...(configRevision && { configRevision }),
  });
}
