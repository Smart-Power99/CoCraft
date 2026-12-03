import { randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { rateLimit } from "./limits.mjs";
import { randomToken, tokenHash, tokenPattern } from "./secrets.mjs";

const derive = promisify(scrypt);
const scryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hashPrefix = "scrypt$32768$8$1";
const dummySalt = randomBytes(16);
const reservedNames = new Set(["ai", "系统", "cocraft", "管理员"]);
const dayMs = 24 * 60 * 60 * 1000;
const sessionMs = 30 * dayMs;
const cookieName = "cocraft_session";

export const credentialsInput = z.object({ nickname: z.string(), password: z.string() });

export function nicknameParts(value) {
  const nickname = value.trim().normalize("NFKC").trim();
  if (!nickname || Array.from(nickname).length > 20 || /[\p{Cc}@]/u.test(nickname)) {
    fail("invalid_input", "昵称须为 1–20 个字符，不能包含 @ 或控制字符");
  }
  return { nickname, nicknameKey: nickname.toLowerCase() };
}

function validatePassword(password) {
  const length = Array.from(password).length;
  if (length < 8 || length > 128) fail("invalid_input", "密码须为 8–128 个字符");
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, scryptOptions);
  return [hashPrefix, salt.toString("base64url"), hash.toString("base64url")].join("$");
}

async function verifyPassword(password, stored) {
  const [algorithm, N, r, p, salt, hash, ...rest] = stored?.split("$") ?? [];
  const valid = [algorithm, N, r, p].join("$") === hashPrefix && salt && hash && !rest.length;
  const actual = await derive(password, valid ? Buffer.from(salt, "base64url") : dummySalt, 32, scryptOptions);
  const expected = valid ? Buffer.from(hash, "base64url") : Buffer.alloc(32);
  return expected.length === actual.length && timingSafeEqual(actual, expected) && Boolean(valid);
}

function newSetupCode() {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function readCookie(req) {
  const cookie = (req.headers.cookie ?? "").split(";").map(value => value.trim())
    .find(value => value.startsWith(cookieName + "="));
  const token = cookie?.slice(cookieName.length + 1);
  return token && tokenPattern.test(token) ? token : null;
}

function setCookie(res, network, token = "") {
  const age = token ? sessionMs / 1000 : 0;
  const secure = network.secure ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure}`);
}

export function replacePassword(db, userId, passwordHash, keepSession = "") {
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash, now(), userId);
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?").run(userId, keepSession);
}

export function createAuth(db, config, log) {
  const findUser = db.prepare("SELECT * FROM users WHERE nickname_key = ?");
  const findById = db.prepare("SELECT * FROM users WHERE id = ?");
  const findActiveSession = db.prepare("SELECT 1 FROM sessions WHERE id_hash = ? AND expires_at > ?");
  const needsSetup = () => !db.prepare("SELECT 1 FROM users LIMIT 1").get();
  const setupCode = needsSetup() ? config.setupCode || newSetupCode() : null;
  if (setupCode && (!config.setupCode || config.showConfiguredSetupCode)) {
    log(`首次设置码：${setupCode}，打开 /setup 创建管理员`);
  }
  const authRate = rateLimit(10, 10 * 60 * 1000);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now());

  function authAttempt(body, ip) {
    const name = nicknameParts(body.nickname);
    authRate(`ip:${ip}`, `nickname:${name.nicknameKey}`);
    validatePassword(body.password);
    return name;
  }

  function allowName(nicknameKey, userId) {
    if (reservedNames.has(nicknameKey)) fail("nickname_reserved");
    const other = findUser.get(nicknameKey);
    if (other && other.id !== userId) fail("nickname_taken");
  }

  function addUser({ nickname, nicknameKey, passwordHash }, isAdmin = false) {
    allowName(nicknameKey);
    const id = randomUUID();
    const createdAt = now();
    db.prepare(`INSERT INTO users (id, nickname, nickname_key, password_hash, is_admin, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, nickname, nicknameKey, passwordHash, Number(isAdmin), createdAt, createdAt);
    return findById.get(id);
  }

  function createSession(userId) {
    const token = randomToken();
    const createdAt = now();
    const expiresAt = new Date(Date.parse(createdAt) + sessionMs).toISOString();
    db.prepare(`INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?)`).run(tokenHash(token), userId, createdAt, expiresAt, createdAt);
    return token;
  }

  function sessionActive(idHash) {
    return Boolean(findActiveSession.get(idHash, now()));
  }

  function optional(req, res, network, { renew = true } = {}) {
    const token = readCookie(req);
    if (!token) return null;
    const idHash = tokenHash(token);
    const row = db.prepare(`SELECT users.*, sessions.last_seen_at FROM sessions
      JOIN users ON users.id = sessions.user_id WHERE id_hash = ? AND expires_at > ?`).get(idHash, now());
    if (!row) return null;
    const time = Date.now();
    if (renew && Date.parse(row.last_seen_at) <= time - dayMs) {
      db.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?")
        .run(new Date(time).toISOString(), new Date(time + sessionMs).toISOString(), idHash);
      setCookie(res, network, token);
    }
    return { user: row, idHash };
  }

  return {
    needsSetup, addUser, createSession, setCookie, sessionActive, optional,
    async prepareRegistration(body, ip) {
      const name = authAttempt(body, ip);
      allowName(name.nicknameKey);
      return { ...name, passwordHash: await hashPassword(body.password) };
    },
    async setup(body, ip) {
      if (!needsSetup()) fail("setup_done");
      const name = authAttempt(body, ip);
      if (!setupCode || !timingSafeEqual(
        Buffer.from(tokenHash(body.code.trim()), "hex"), Buffer.from(tokenHash(setupCode), "hex"),
      )) fail("setup_code_invalid");
      allowName(name.nicknameKey);
      const passwordHash = await hashPassword(body.password);
      return transaction(db, () => {
        if (!needsSetup()) fail("setup_done");
        const user = addUser({ ...name, passwordHash }, true);
        return { user, token: createSession(user.id) };
      });
    },
    async login(body, ip) {
      const { nicknameKey } = authAttempt(body, ip);
      const user = findUser.get(nicknameKey);
      if (!await verifyPassword(body.password, user?.password_hash)) fail("bad_credentials");
      return transaction(db, () => {
        const current = findUser.get(nicknameKey);
        if (current?.id !== user.id || current.password_hash !== user.password_hash) fail("bad_credentials");
        return { user: current, token: createSession(user.id) };
      });
    },
    require(req, res, network) {
      const identity = optional(req, res, network, { renew: !res.headersSent });
      if (!identity) fail("unauthenticated");
      return identity;
    },
    logout(req, res, network) {
      const token = readCookie(req);
      const idHash = token ? tokenHash(token) : null;
      if (idHash) db.prepare("DELETE FROM sessions WHERE id_hash = ?").run(idHash);
      setCookie(res, network);
      return idHash;
    },
    rename(user, value) {
      const { nickname, nicknameKey } = nicknameParts(value);
      return transaction(db, () => {
        allowName(nicknameKey, user.id);
        db.prepare("UPDATE users SET nickname = ?, nickname_key = ?, updated_at = ? WHERE id = ?")
          .run(nickname, nicknameKey, now(), user.id);
        return findById.get(user.id);
      });
    },
    async changePassword({ user, idHash }, { currentPassword, newPassword }) {
      validatePassword(currentPassword);
      validatePassword(newPassword);
      if (!await verifyPassword(currentPassword, user.password_hash)) fail("password_incorrect");
      const passwordHash = await hashPassword(newPassword);
      transaction(db, () => {
        if (!sessionActive(idHash)) fail("unauthenticated");
        if (findById.get(user.id).password_hash !== user.password_hash) fail("password_incorrect");
        replacePassword(db, user.id, passwordHash, idHash);
      });
    },
  };
}
