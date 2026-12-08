import { z } from "zod";

export const imageInput = z.strictObject({
  prompt: z.string().trim().min(1).max(4000),
  referenceIds: z.array(z.uuid()).max(4).default([]),
  size: z.string().regex(/^\d{2,5}x\d{2,5}$/).optional(),
  count: z.int().min(1).max(4).default(1),
}).refine(input => new Set(input.referenceIds).size === input.referenceIds.length);
export const imageOutput = z.strictObject({ images: z.array(z.strictObject({ id: z.uuid(),
  baseVersionId: z.uuid().nullable(), mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]), width: z.int().positive(), height: z.int().positive(),
  url: z.string().startsWith("/api/image-assets/") })).min(1).max(4) });

export function imageTools(service, scope) {
  const guidance = service.guidance(scope);
  return ["generate_image", "edit_image"].map(name => ({
    definition: { id: `cocraft.${name}`, name, version: 1,
      description: (name === "generate_image" ? "根据自然语言生成图片。"
        : "根据当前会话的参考图或上一张生成图继续修改。referenceIds 使用资源 ID，不接受外部 URL。") + guidance,
      inputSchema: imageInput.refine(input => name === "edit_image" ? input.referenceIds.length > 0 : input.referenceIds.length === 0),
      outputSchema: imageOutput, source: { kind: "builtin", id: "cocraft.image" }, risk: "external",
      approvalRequired: true, permissions: [`cocraft.${name}`], timeoutMs: 185_000,
      retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: false, parallel: false },
    effect: "这次图片请求可能产生供应商费用。取消不保证退费。结果只保存在当前会话，发布作品需另行确认。",
    available: scope => service.available(scope, name),
    bind: (args, scope) => service.bind(args, scope, name),
    describe: args => ({ description: "生成图片", preview: args.prompt }),
    execute: (args, scope, context) => service.execute(args, scope, context),
  }));
}
