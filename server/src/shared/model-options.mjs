import { z } from "zod";

export const reasoningEffort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const reasoningEfforts = z.array(reasoningEffort).max(reasoningEffort.options.length);
