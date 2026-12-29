import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Type from "typebox";
import type { Database } from "./db/store.ts";
import { accounts, logins, sessions, runs } from "./db/schema.ts";

const profile = {
  id: accounts.id,
  username: accounts.username,
  admin: accounts.admin,
  presence: accounts.presence,
};
type Account = Pick<typeof accounts.$inferSelect, keyof typeof profile>;
declare module "fastify" {
  interface FastifyRequest {
    account?: Account;
  }
}

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}
export async function provision(db: Database, username: string, password: string, admin = false) {
  if (!/^[a-z0-9_-]{2,40}$/.test(username) || password.length < 8 || password.length > 256)
    throw Error("Invalid account credentials");
  const salt = randomBytes(16).toString("hex");
  const passwordHash = salt + ":" + (await derive(password, salt)).toString("hex");
  await db.insert(accounts).values({ username, passwordHash, admin });
}
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const cookieId = (req: FastifyRequest) =>
  digest(req.headers.cookie?.match(/(?:^|;\s*)cocraft=([a-f0-9]{64})(?:;|$)/)?.[1] ?? "");
const lifetime = 7 * 86400;
function cookie(req: FastifyRequest, token: string) {
  return (
    "cocraft=" +
    token +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
    (token ? lifetime : 0) +
    (req.protocol === "https" || process.env.COCRAFT_SECURE_COOKIE === "1" ? "; Secure" : "")
  );
}
function fail(reply: FastifyReply, status: number, message: string) {
  return reply.code(status).send({ error: { code: "account_" + status, message } });
}

export function registerAuth(server: FastifyInstance, db: Database) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  const attempts = new Map<string, { until: number; count: number }>();
  let pending = 0;
  app.addHook("onRequest", async (req, reply) => {
    const path = req.routeOptions.url ?? "";
    if (req.method === "GET" || req.method === "HEAD") {
      if (
        ["/", "/health", "/guest/catalog", "/openapi.json", "/workbench"].includes(path) ||
        path.startsWith("/workbench/")
      )
        return;
    } else if (
      (req.headers.origin &&
        !["http://" + req.host, "https://" + req.host].includes(req.headers.origin)) ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      return fail(reply, 403, "请求来源无效");
    }
    reply.header("Cache-Control", "private, no-store");
    if (path.startsWith("/office-bridge/")) return; // Signed Document Server requests only.
    if (path === "/auth/login" && req.method === "POST") return;
    const [user] = await db
      .select(profile)
      .from(logins)
      .innerJoin(accounts, eq(accounts.id, logins.accountId))
      .where(and(eq(logins.digest, cookieId(req)), gt(logins.expires, new Date())));
    if (!user) return fail(reply, 401, "请先登录");
    req.account = user;
    const personal =
      path.startsWith("/auth/") ||
      path === "/rooms" ||
      path.startsWith("/rooms/") ||
      path === "/projects" ||
      path.startsWith("/projects/") ||
      path.startsWith("/sessions/") ||
      path === "/sessions" ||
      path.startsWith("/runs/") ||
      path === "/tools/optimize" ||
      path === "/tools/memory-query" ||
      path === "/images/generations" ||
      (req.method === "GET" && ["/models", "/skills", "/tools"].includes(path));
    if (!personal && !user.admin) return fail(reply, 403, "仅管理员可以管理服务配置");
  });
  app.addHook("preHandler", async (req, reply) => {
    if (!req.account) return;
    const { sessionId, runId } = req.params as { sessionId?: string; runId?: string };
    if (!sessionId && !runId) return;
    const owner = eq(sessions.ownerId, req.account.id);
    const [found] = sessionId
      ? await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(owner, eq(sessions.id, sessionId)))
      : await db
          .select({ id: runs.id })
          .from(runs)
          .innerJoin(sessions, eq(sessions.id, runs.sessionId))
          .where(and(owner, eq(runs.id, runId!)));
    if (!found) return fail(reply, 404, "找不到该资源");
  });
  app.post(
    "/auth/login",
    {
      bodyLimit: 2048,
      schema: {
        body: Type.Object({
          username: Type.String({ maxLength: 40 }),
          password: Type.String({ maxLength: 256 }),
        }),
      },
    },
    async (req, reply) => {
      const now = Date.now();
      for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
      const attempt = attempts.get(req.ip) ?? { until: now + 60000, count: 0 };
      if (pending >= 2 || attempt.count >= 10 || attempts.size >= 10000)
        return fail(reply, 429, "登录尝试过多，请稍后重试");
      attempt.count++;
      attempts.set(req.ip, attempt);
      pending++;
      try {
        const [row] = await db
          .select({ ...profile, passwordHash: accounts.passwordHash })
          .from(accounts)
          .where(eq(accounts.username, req.body.username.trim().toLowerCase()));
        const [salt, hash] = row?.passwordHash.split(":") ?? [];
        const key = await derive(req.body.password, salt ?? "0".repeat(32));
        if (!row || !hash || !timingSafeEqual(key, Buffer.from(hash, "hex")))
          return fail(reply, 401, "用户名或密码错误");
        attempts.delete(req.ip);
        const token = randomBytes(32).toString("hex");
        await db.delete(logins).where(lte(logins.expires, new Date()));
        await db.delete(logins).where(eq(logins.digest, cookieId(req)));
        await db.insert(logins).values({
          digest: digest(token),
          accountId: row.id,
          expires: new Date(now + lifetime * 1000),
        });
        reply.header("Set-Cookie", cookie(req, token));
        return { id: row.id, username: row.username, admin: row.admin, presence: row.presence };
      } finally {
        pending--;
      }
    },
  );
  app.get("/auth/me", async (req) => req.account);
  app.post("/auth/logout", async (req, reply) => {
    await db.delete(logins).where(eq(logins.digest, cookieId(req)));
    return reply.header("Set-Cookie", cookie(req, "")).code(204).send();
  });
  app.patch(
    "/auth/presence",
    {
      schema: {
        body: Type.Object({
          presence: Type.Union([
            Type.Literal("online"),
            Type.Literal("focus"),
            Type.Literal("dnd"),
          ]),
        }),
      },
    },
    async (req) => {
      const [user] = await db
        .update(accounts)
        .set({ presence: req.body.presence })
        .where(eq(accounts.id, req.account!.id))
        .returning(profile);
      return user;
    },
  );
}
