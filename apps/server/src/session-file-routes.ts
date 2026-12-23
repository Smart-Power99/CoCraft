import { registerOffice } from "./onlyoffice.ts";
import { createHash } from "node:crypto";
import { teamText } from "./verification.ts";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  ApiError,
  isSessionImage,
  SessionFile,
  SessionFilePreview,
  sessionFileMaxBytes,
  sessionFileMime,
} from "@cocraft/protocol";
import type { FastifyInstance } from "fastify";
import Type from "typebox";
import { imageThumbnail } from "./attachment-readers.ts";
import { readFilePreview } from "./attachment-preview.ts";
import type { SessionFiles } from "./session-files.ts";

const SessionId = Type.String({ format: "uuid" });
const FileId = Type.String({ pattern: "^[0-9a-f]{32}$" });
const Params = Type.Object({ sessionId: SessionId, fileId: FileId });

export async function registerSessionFileRoutes(app: FastifyInstance, files: SessionFiles) {
  registerOffice(app, files);
  await app.register(
    async (instance) => {
      instance.addContentTypeParser(
        "application/octet-stream",
        { parseAs: "buffer", bodyLimit: sessionFileMaxBytes },
        (_request, bytes, done) => done(null, bytes),
      );
      const routes = instance.withTypeProvider<TypeBoxTypeProvider>();
      routes.get(
        "/",
        {
          schema: {
            params: Type.Object({ sessionId: SessionId }),
            response: { 200: Type.Object({ files: Type.Array(SessionFile) }) },
          },
        },
        async (request, reply) => {
          reply.header("Cache-Control", "no-store");
          return { files: await files.list(request.params.sessionId) };
        },
      );
      routes.post(
        "/:fileId/restore",
        {
          schema: {
            params: Params,
            body: Type.Object({ headId: FileId }, { additionalProperties: false }),
            response: { 200: SessionFile, 400: ApiError, 404: ApiError, 409: ApiError },
          },
        },
        async (req) => files.restore(req.params.sessionId, req.params.fileId, req.body.headId),
      );
      routes.put(
        "/:fileId",
        {
          bodyLimit: sessionFileMaxBytes,
          schema: {
            consumes: ["application/octet-stream"],
            params: Params,
            querystring: Type.Object({
              name: Type.String({ minLength: 1, maxLength: 180 }),
              format: Type.Optional(Type.Literal("text/plain")),
              authored: Type.Optional(Type.Literal("1")),
            }),
            response: {
              200: SessionFile,
              400: ApiError,
              404: ApiError,
              413: ApiError,
              415: ApiError,
            },
          },
        },
        async (request, reply) => {
          if (!Buffer.isBuffer(request.body)) {
            return reply.status(415).send({
              error: { code: "invalid_session_file", message: "请上传二进制附件。" },
            });
          }
          return files.upload(
            request.params.sessionId,
            request.params.fileId,
            request.query.name,
            request.body,
            request.query.format,
            request.query.authored === "1",
          );
        },
      );
      routes.get(
        "/:fileId/image",
        {
          schema: {
            params: Params,
            querystring: Type.Object({ thumbnail: Type.Optional(Type.Boolean()) }),
            response: { 200: Type.Any(), 404: ApiError, 422: ApiError },
          },
        },
        async (request, reply) => {
          const file = await files.get(request.params.sessionId, request.params.fileId);
          if (!isSessionImage(file.kind)) {
            return reply.status(422).send({
              error: { code: "preview_unavailable", message: "请选择可预览的图片。" },
            });
          }
          try {
            const thumbnail = request.query.thumbnail === true;
            const bytes = thumbnail ? await imageThumbnail(file.bytes) : file.bytes;
            return reply
              .type(thumbnail ? "image/webp" : sessionFileMime[file.kind])
              .header("Content-Disposition", "inline")
              .header("Cache-Control", "no-store")
              .header("Content-Security-Policy", "sandbox; default-src 'none'")
              .header("Cross-Origin-Resource-Policy", "same-origin")
              .header("X-Content-Type-Options", "nosniff")
              .send(bytes);
          } catch (error) {
            request.log.warn({ err: error }, "image preview failed");
            return reply.status(422).send({
              error: {
                code: "preview_unavailable",
                message: "暂时无法预览图片，可以下载原文件查看。",
              },
            });
          }
        },
      );
      routes.get(
        "/:fileId/preview",
        {
          schema: {
            params: Params,
            querystring: Type.Object({
              digest: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
              page: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })),
            }),
            response: { 200: SessionFilePreview, 404: ApiError, 422: ApiError },
          },
        },
        async (request, reply) => {
          const file = await files.get(request.params.sessionId, request.params.fileId);
          reply.header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff");
          try {
            if (request.query.digest) {
              if (createHash("sha256").update(file.bytes).digest("hex") !== request.query.digest)
                return reply.status(422).send({
                  error: { code: "source_changed", message: "文件已变更，无法核对当时的原文。" },
                });
              return {
                kind: "text" as const,
                page: 1,
                pages: 1,
                truncated: false,
                text: await teamText(file),
              };
            }
            return await readFilePreview(file, request.query.page ?? 1);
          } catch (error) {
            request.log.warn({ err: error }, "attachment preview failed");
            return reply.status(422).send({
              error: {
                code: "preview_unavailable",
                message: "暂时无法生成预览，可以下载原文件查看。",
              },
            });
          }
        },
      );
      routes.get(
        "/:fileId",
        { schema: { params: Params, response: { 200: Type.Any(), 404: ApiError } } },
        async (request, reply) => {
          const file = await files.get(request.params.sessionId, request.params.fileId);
          const filename = encodeURIComponent(file.name).replace(
            /['()*]/g,
            (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
          );
          return reply
            .type(sessionFileMime[file.kind])
            .header("Content-Disposition", `attachment; filename*=UTF-8''${filename}`)
            .header("Cache-Control", "no-store")
            .header("Content-Security-Policy", "sandbox; default-src 'none'")
            .header("X-Content-Type-Options", "nosniff")
            .send(file.bytes);
        },
      );
    },
    { prefix: "/sessions/:sessionId/files" },
  );
}
