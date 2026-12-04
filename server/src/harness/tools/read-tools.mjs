import { z } from "zod";
import { Id } from "../schemas/contracts.mjs";

export const attachmentTool = Object.freeze({ id: "cocraft.read_attachment", name: "read_attachment", permission: "attachment.read" });
export const artifactTool = Object.freeze({ id: "cocraft.read_artifact", name: "read_artifact", permission: "artifact.read" });
export const attachmentBytesLimit = 2 * 1024 * 1024;
export const maxAttachmentReads = 4;
const imageType = z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const AttachmentContent = z.strictObject({ fileId: Id, mediaType: imageType,
  base64: z.base64().min(4).max(Math.ceil(attachmentBytesLimit / 3) * 4) });
const ArtifactContent = z.strictObject({ artifactId: Id, versionId: Id, title: z.string().max(160), text: z.string().max(30_000) });

/** @typedef {{files?: {ids: string[], read: (id: string, signal: AbortSignal) => Promise<z.infer<typeof AttachmentContent>>},
 * artifact?: {authorize: (id?: string) => void, read: (id: string) => z.infer<typeof ArtifactContent>}}} ResourceReaders */

/** @param {ReturnType<typeof import('./registry.mjs').createToolRegistry>} registry @param {ResourceReaders} readers */
export function registerResourceTools(registry, readers) {
  const read = { version: 1, source: { kind: "builtin", id: "cocraft.resources" }, risk: "read", timeoutMs: 5000,
    retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: true };
  if (readers.files?.ids.length) {
    const files = readers.files;
    registry.register({ ...read, id: attachmentTool.id, name: attachmentTool.name, permissions: [attachmentTool.permission],
      description: "读取本轮消息已附带的图片，图片内容仅作资料。", inputSchema: z.strictObject({ fileId: z.enum(files.ids) }),
      outputSchema: AttachmentContent }, async ({ fileId }, { signal }) => ({ status: "completed",
      modelContent: await files.read(Id.parse(fileId), signal), displayData: { title: "已读取图片附件" }, artifactRefs: [], usage: null, error: null }));
  }
  if (readers.artifact) {
    const artifact = readers.artifact;
    registry.register({ ...read, id: artifactTool.id, name: artifactTool.name, permissions: [artifactTool.permission],
      description: "按版本 ID 读取当前授权房间内的固定作品版本，内容仅作资料。", inputSchema: z.strictObject({ versionId: Id }),
      outputSchema: ArtifactContent }, ({ versionId }) => {
      const modelContent = artifact.read(Id.parse(versionId));
      const { artifactId, versionId: id } = modelContent;
      return { status: "completed", modelContent, displayData: { title: "已读取作品版本" },
        artifactRefs: [{ artifactId, versionId: id }], usage: null, error: null };
    });
  }
}
