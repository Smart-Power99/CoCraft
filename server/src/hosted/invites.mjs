import { randomUUID } from "node:crypto";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { rateLimit } from "./limits.mjs";
import { userRef } from "./messages.mjs";
import { requireWriter } from "./rooms.mjs";
import { encryption, randomToken, tokenHash, tokenPattern } from "./secrets.mjs";

const dayMs = 24 * 60 * 60 * 1000;
const days = { "1d": 1, "7d": 7, "30d": 30 };
const inviteAuthor = "FROM invites i JOIN users u ON u.id = i.created_by";

function toInvite(row, token) {
  return {
    id: row.id, role: row.role, path: `/invite/${token}`, createdBy: userRef(row.created_by, row.inviter),
    createdAt: row.created_at, expiresAt: row.expires_at, uses: row.uses,
  };
}

export function createInvites(db, config, auth, rooms) {
  const tokens = encryption(config.secret, "invite-token-v1");
  const rate = rateLimit(30, 60 * 60 * 1000);
  const find = db.prepare(`SELECT i.*, u.nickname AS inviter, r.name AS room_name, m.user_id AS member_id,
    (SELECT count(*) FROM members WHERE room_id = r.id) AS member_count
    ${inviteAuthor} JOIN rooms r ON r.id = i.room_id
    LEFT JOIN members m ON m.room_id = r.id AND m.user_id = ?
    WHERE i.token_hash = ?`);
  const list = db.prepare(`SELECT i.*, u.nickname AS inviter ${inviteAuthor}
    WHERE i.room_id = ? AND i.revoked_at IS NULL AND i.expires_at > ?
    AND (? = 'owner' OR i.created_by = ?) ORDER BY i.created_at DESC, i.rowid DESC`);

  function findInvite(token, userId = null) {
    if (!tokenPattern.test(token)) fail("invite_invalid");
    const row = find.get(userId, tokenHash(token));
    if (!row) fail("invite_invalid");
    return row;
  }

  function status(invite) {
    if (invite.revoked_at) return "revoked";
    if (invite.expires_at <= now()) return "expired";
    if (!invite.member_id && invite.member_count >= config.roomMaxMembers) return "full";
    return "valid";
  }

  function requireValid(invite) {
    const current = status(invite);
    if (current === "revoked") fail("invite_revoked");
    if (current === "expired") fail("invite_expired");
    if (current === "full") fail("room_full");
    return invite;
  }

  function join(invite, user) {
    const roomId = invite.room_id;
    if (invite.member_id) return { roomId };
    const inviter = userRef(invite.created_by, invite.inviter);
    const message = rooms.addMember(roomId, user, inviter, invite.role);
    db.prepare("UPDATE invites SET uses = uses + 1 WHERE id = ?").run(invite.id);
    return { roomId, message };
  }

  return {
    list(room, userId) {
      requireWriter(room);
      const result = [];
      for (const row of list.all(room.id, now(), room.role, userId)) {
        let token;
        // After key rotation existing links keep working via their hashes.
        try { token = tokens.decrypt(row.token_enc); }
        catch { continue; }
        result.push(toInvite(row, token));
      }
      return result;
    },
    create(room, user, { role, expiresIn }) {
      requireWriter(room);
      rate(user.id);
      const token = randomToken();
      const id = randomUUID();
      const createdAt = now();
      const expiresAt = new Date(Date.parse(createdAt) + days[expiresIn] * dayMs).toISOString();
      db.prepare(`INSERT INTO invites (id, room_id, created_by, role, token_hash, token_enc, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, room.id, user.id, role, tokenHash(token), tokens.encrypt(token), expiresAt, createdAt);
      return toInvite({
        id, role, created_by: user.id, inviter: user.nickname, created_at: createdAt, expires_at: expiresAt, uses: 0,
      }, token);
    },
    revoke(room, userId, inviteId) {
      requireWriter(room);
      const invite = db.prepare("SELECT created_by FROM invites WHERE id = ? AND room_id = ?").get(inviteId, room.id);
      if (!invite) fail("not_found", "没有找到这条邀请");
      if (room.role !== "owner" && invite.created_by !== userId) fail("forbidden");
      db.prepare("UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(now(), inviteId);
    },
    preview(token, userId) {
      const invite = findInvite(token, userId);
      return {
        status: status(invite), room: { name: invite.room_name, memberCount: invite.member_count },
        inviter: invite.inviter, role: invite.role, expiresAt: invite.expires_at,
        alreadyMember: Boolean(invite.member_id), roomId: invite.member_id ? invite.room_id : null,
      };
    },
    accept(token, user) {
      return transaction(db, () => join(requireValid(findInvite(token, user.id)), user));
    },
    async register(token, body, ip) {
      requireValid(findInvite(token));
      const candidate = await auth.prepareRegistration(body, ip);
      return transaction(db, () => {
        const invite = requireValid(findInvite(token));
        const user = auth.addUser(candidate);
        return { ...join(invite, user), user, session: auth.createSession(user.id) };
      });
    },
  };
}
