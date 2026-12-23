import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sessionFileMaxBytes, sessionFileMime } from "@cocraft/protocol";
import type { SessionFiles } from "./session-files.ts";

type Params = { sessionId: string; fileId: string };
const path = "/office-bridge/:sessionId/:fileId";
const bridge = ({ sessionId, fileId }: Params) =>
  "http://office-gateway:8080/office-bridge/" + sessionId + "/" + fileId;
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
const mac = (key: string, data: string) =>
  createHmac("sha256", key).update(data).digest("base64url");
function sign(secret: string, data: object) {
  const input =
    encode({ alg: "HS256", typ: "JWT" }) +
    "." +
    encode({ ...data, exp: Math.floor(Date.now() / 1000) + 1800 });
  return input + "." + mac(secret, input);
}

function verified(secret: string, authorization: string | undefined, operation: string) {
  if (!authorization?.startsWith("Bearer ")) return;
  const parts = authorization.slice(7).split(".");
  if (parts.length !== 3) return;
  const [header, body, sig] = parts;
  if (!header || !body || !sig) return;
  const expected = Buffer.from(mac(secret, header + "." + body));
  const actual = Buffer.from(sig);
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) return;
  try {
    const parse = (value: string) => JSON.parse(Buffer.from(value, "base64url").toString());
    const claims = parse(body);
    if (
      parse(header).alg !== "HS256" ||
      (claims.exp !== undefined && !(claims.exp > Date.now() / 1000)) ||
      (claims.operation && claims.operation !== operation)
    )
      return;
    return claims.payload;
  } catch {
    return;
  }
}

async function output(value: string, origin: string) {
  const url = new URL(value);
  if (
    ![origin, "http://office-gateway", "http://office-docs"].includes(url.origin) ||
    !url.pathname.startsWith("/cache/files/")
  )
    throw new Error("文件地址无效");
  const response = await fetch("http://office-gateway" + url.pathname + url.search, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !response.body) throw new Error("未能读取保存的文档");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > sessionFileMaxBytes) throw new Error("文件过大");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function registerOffice(
  app: FastifyInstance,
  files: SessionFiles,
  origin = process.env.COCRAFT_OFFICE_URL,
  secret = process.env.JWT_SECRET,
) {
  const enabled = origin && secret && secret.length >= 32;
  const revision = (p: Params, edit: boolean) =>
    mac(secret!, bridge(p) + (edit ? "/edit" : "/view"));
  const outcomes = new Map<string, string>();
  app.get<{ Params: Params; Querystring: { edit?: string; status?: string } }>(
    "/sessions/:sessionId/files/:fileId/office",
    async (req, reply) => {
      reply.header("Cache-Control", "no-store");
      if (!enabled) return { enabled: false };
      const p = req.params;
      const { kind, name } = await files.get(p.sessionId, p.fileId);
      if (kind !== "docx" && kind !== "xlsx") return { enabled: false };
      if (req.query.status) return { result: outcomes.get(revision(p, true)) ?? "waiting" };
      const edit = req.query.edit === "1";
      const canEdit = await files.canEditOffice(p.sessionId, p.fileId);
      if (edit && !canEdit)
        return reply.code(409).send({
          error: {
            code: "context_conflict",
            message: "仅可在任务结束后编辑有写入权限的最新版。",
          },
        });
      const key = revision(p, edit);
      if (edit) outcomes.delete(key);
      const config = {
        document: {
          key,
          title: name,
          fileType: kind,
          url: bridge(p) + "/file",
          permissions: { edit, review: false, comment: false },
        },
        documentType: kind === "xlsx" ? "cell" : "word",
        width: "100%",
        height: "100%",
        editorConfig: {
          mode: edit ? "edit" : "view",
          lang: "zh-CN",
          user: { id: req.account?.id ?? p.sessionId, name: req.account?.username ?? "用户" },
          callbackUrl: bridge(p) + "/save",
          customization: {
            compactToolbar: true,
            autosave: true,
            plugins: false,
            macros: false,
            hideRightMenu: true,
          },
        },
      };
      return {
        enabled: true,
        origin,
        canEdit,
        config: { ...config, token: sign(secret!, config) },
      };
    },
  );
  if (!enabled) return;
  app.get<{ Params: Params }>(path + "/file", async (req, reply) => {
    if (
      verified(secret!, req.headers.authorization, "download")?.url !==
      bridge(req.params) + "/file"
    )
      return reply.code(403).send();
    const file = await files.get(req.params.sessionId, req.params.fileId);
    return reply
      .header("Cache-Control", "no-store")
      .type(sessionFileMime[file.kind])
      .send(file.bytes);
  });
  app.post<{ Params: Params }>(path + "/save", { bodyLimit: 65536 }, async (req, reply) => {
    const data = verified(secret!, req.headers.authorization, "callback");
    const key = revision(req.params, true);
    if (!data || data.key !== key) return reply.code(403).send({ error: 1 });
    if (data.status === 1) return { error: 0 };
    if (outcomes.size >= 1000) outcomes.delete(outcomes.keys().next().value!);
    if (data.status === 4) {
      outcomes.set(key, "unchanged");
      return { error: 0 };
    }
    if (data.status !== 2) {
      outcomes.set(key, "failed");
      return { error: 1 };
    }
    try {
      const bytes = await output(data.url, origin!);
      const saved = await files.saveOffice(req.params.sessionId, req.params.fileId, bytes);
      outcomes.set(key, saved.id);
      return { error: 0 };
    } catch {
      req.log.warn("文档保存失败");
      outcomes.set(key, "failed");
      return { error: 1 };
    }
  });
}
