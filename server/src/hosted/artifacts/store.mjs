import { userRef } from "../messages.mjs";

const artifactSummary = `SELECT a.id, a.room_id, a.kind, a.title, a.updated_at,
    a.created_by, creator.nickname AS creator_name, head.id AS head_id, head.n AS head_n,
    head.created_at AS head_at, head.author_kind, head.author_id, author.nickname AS author_name
  FROM artifacts a
  JOIN users creator ON creator.id = a.created_by
  JOIN versions head ON head.id = a.head_version_id
  LEFT JOIN users author ON author.id = head.author_id`;
const versionFields = `v.id, v.n, v.parent_id, v.title, v.author_kind, v.author_id, v.message,
  v.stats, v.merged_from, v.reverted_from, v.origin, v.source_messages, v.created_at, author.nickname AS author_name`;
const fromVersions = "FROM versions v LEFT JOIN users author ON author.id = v.author_id";
const selectDraft = `SELECT d.*, u.nickname AS name, b.n AS base_n, b.title AS base_title, b.tree AS base_tree
  FROM drafts d
  JOIN artifacts a ON a.id = d.artifact_id
  JOIN members m ON m.room_id = a.room_id AND m.user_id = d.user_id
  JOIN users u ON u.id = d.user_id
  JOIN versions b ON b.id = d.base_version_id`;

function toArtifact(row) {
  return {
    id: row.id, roomId: row.room_id, kind: row.kind, title: row.title,
    head: {
      id: row.head_id, n: row.head_n, createdAt: row.head_at,
      author: userRef(row.author_id, row.author_name), authorKind: row.author_kind,
    },
    createdBy: userRef(row.created_by, row.creator_name), updatedAt: row.updated_at,
  };
}

function toVersion(row) {
  return {
    id: row.id, n: row.n, parentId: row.parent_id, title: row.title,
    author: userRef(row.author_id, row.author_name), authorKind: row.author_kind,
    message: row.message, stats: JSON.parse(row.stats), merged: row.merged_from !== null,
    revertedFrom: row.reverted_from, origin: row.origin, sourceMessages: JSON.parse(row.source_messages ?? "[]"),
    createdAt: row.created_at,
  };
}

function toSnapshot(row) {
  if (row) return { ...toVersion(row), artifactId: row.artifact_id, tree: JSON.parse(row.tree) };
}

function toDraft(row) {
  if (!row) return;
  return {
    userId: row.user_id, name: row.name, title: row.title, tree: JSON.parse(row.tree),
    rev: row.rev, updatedAt: row.updated_at,
    base: { id: row.base_version_id, n: row.base_n, title: row.base_title, tree: JSON.parse(row.base_tree) },
  };
}

export function createArtifactStore(db) {
  const artifactFields = `SELECT id, room_id AS roomId, head_version_id AS headVersionId, next_n AS nextN FROM artifacts`;
  const findArtifact = db.prepare(artifactFields + " WHERE id = ?");
  const latestDoc = db.prepare(artifactFields + " WHERE room_id = ? AND kind = 'doc' ORDER BY updated_at DESC, rowid DESC LIMIT 1");
  const findSummary = db.prepare(artifactSummary + " WHERE a.id = ?");
  const listArtifacts = db.prepare(artifactSummary + " WHERE a.room_id = ? ORDER BY a.updated_at DESC, a.rowid DESC");
  const insertArtifact = db.prepare(`INSERT INTO artifacts (id, room_id, title, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const swapHead = db.prepare(`UPDATE artifacts
    SET head_version_id = ?, next_n = next_n + 1, title = ?, updated_at = ?
    WHERE id = ? AND head_version_id IS ?`);
  const insertVersion = db.prepare(`INSERT INTO versions
    (id, artifact_id, n, parent_id, merged_from, reverted_from, title, tree, author_kind, author_id, message, stats,
      origin, source_messages, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const versionFieldsWithTree = `SELECT ${versionFields}, v.artifact_id, v.tree ${fromVersions}`;
  const findVersion = db.prepare(versionFieldsWithTree + " WHERE v.id = ?");
  const findVersionByNumber = db.prepare(versionFieldsWithTree + " WHERE v.artifact_id = ? AND v.n = ?");
  const listVersions = db.prepare(`SELECT ${versionFields} ${fromVersions}
    WHERE v.artifact_id = ? AND v.n < ? ORDER BY v.n DESC LIMIT ?`);
  const findDraft = db.prepare(selectDraft + " WHERE d.artifact_id = ? AND d.user_id = ?");
  const listDrafts = db.prepare(selectDraft + " WHERE d.artifact_id = ? ORDER BY d.updated_at DESC, d.user_id");
  const upsertDraft = db.prepare(`INSERT INTO drafts (artifact_id, user_id, base_version_id, title, tree, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (artifact_id, user_id) DO UPDATE SET
      base_version_id = excluded.base_version_id, title = excluded.title, tree = excluded.tree,
      updated_at = excluded.updated_at, rev = drafts.rev + 1`);
  const deleteDraft = db.prepare("DELETE FROM drafts WHERE artifact_id = ? AND user_id = ?");
  const findBlock = db.prepare("SELECT type, text FROM blocks WHERE hash = ?");
  const insertBlock = db.prepare("INSERT OR IGNORE INTO blocks (hash, type, text) VALUES (?, ?, ?)");
  const findUser = db.prepare("SELECT nickname FROM users WHERE id = ?");

  return {
    getArtifact: id => findArtifact.get(id),
    latestDoc: roomId => latestDoc.get(roomId),
    getSummary: id => toArtifact(findSummary.get(id)),
    listArtifacts: roomId => listArtifacts.all(roomId).map(toArtifact),
    addArtifact(id, roomId, title, userId, at) {
      insertArtifact.run(id, roomId, title, userId, at, at);
      return findArtifact.get(id);
    },
    addVersion(version, mergedFrom) {
      const { id, artifactId, n, parentId, revertedFrom, title, tree, authorKind, author, message, stats,
        origin, sourceMessages, createdAt } = version;
      insertVersion.run(id, artifactId, n, parentId, mergedFrom, revertedFrom, title, JSON.stringify(tree), authorKind,
        author?.id ?? null, message, JSON.stringify(stats), origin,
        origin === "auto" ? JSON.stringify(sourceMessages) : null, createdAt);
    },
    swapHead(artifact, version) {
      return swapHead.run(version.id, version.title, version.createdAt, artifact.id, artifact.headVersionId).changes === 1;
    },
    getVersion: id => toSnapshot(findVersion.get(id)),
    versionByNumber: (artifactId, n) => toSnapshot(findVersionByNumber.get(artifactId, n)),
    pageVersions(artifactId, before, limit) {
      const rows = listVersions.all(artifactId, before, limit + 1);
      return { versions: rows.slice(0, limit).map(toVersion), hasMore: rows.length > limit };
    },
    getDraft: (artifactId, userId) => toDraft(findDraft.get(artifactId, userId)),
    listDrafts: artifactId => listDrafts.all(artifactId).map(toDraft),
    saveDraft(artifactId, userId, baseVersionId, { title, tree }, at) {
      upsertDraft.run(artifactId, userId, baseVersionId, title, JSON.stringify(tree), at);
      return toDraft(findDraft.get(artifactId, userId));
    },
    deleteDraft: (artifactId, userId) => deleteDraft.run(artifactId, userId),
    blockOf: hash => findBlock.get(hash),
    addBlock: ({ hash, type, text }) => insertBlock.run(hash, type, text),
    user: id => id ? userRef(id, findUser.get(id).nickname) : null,
  };
}
