import { z } from "zod";

export const inputToolId = "cocraft.request_input";
export const inputToolName = "request_input";
export const inputToolPermission = "run.input";

const key = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const label = z.string().trim().min(1).max(120);
const field = z.strictObject({ key, label });
const options = z.array(label).min(2).max(8).refine(items => new Set(items).size === items.length);
export const ElicitationRequest = z.strictObject({ question: z.string().trim().min(1).max(500),
  fields: z.array(z.discriminatedUnion("type", [
    field.extend({ type: z.literal("text") }),
    field.extend({ type: z.literal("boolean") }),
    field.extend({ type: z.literal("choice"), options }),
  ])).min(1).max(8).refine(items => new Set(items.map(item => item.key)).size === items.length),
});

const text = z.string().trim().min(1).max(500);
export const ElicitationAnswers = z.record(key, z.union([text, z.boolean()])).refine(value => Object.keys(value).length <= 8);
export const ElicitationResponse = z.strictObject({ toolCallId: z.uuid(), answers: ElicitationAnswers });

export function matchesElicitation(request, value) {
  const form = ElicitationRequest.safeParse(request);
  const response = ElicitationAnswers.safeParse(value);
  if (!form.success || !response.success || Object.keys(response.data).length !== form.data.fields.length) return false;
  return form.data.fields.every(field => {
    if (!Object.hasOwn(response.data, field.key)) return false;
    const answer = response.data[field.key];
    if (field.type === "boolean") return typeof answer === "boolean";
    return typeof answer === "string" && (field.type === "text" || field.options.includes(answer));
  });
}

export function inputMatches(request, answers) {
  return Object.keys(answers).length === request.fields.length && request.fields.every(field => {
    if (!Object.hasOwn(answers, field.key)) return false;
    const value = answers[field.key];
    if (field.type === "boolean") return typeof value === "boolean";
    if (field.type === "choice") return field.options.includes(value);
    return text.safeParse(value).success;
  });
}
