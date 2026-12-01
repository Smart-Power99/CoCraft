import { randomUUID } from "node:crypto";
import { now, transaction } from "../db.mjs";
import { fail } from "../http.mjs";
import { userRef } from "../messages.mjs";
import { requireWriter } from "../rooms.mjs";
import { BlockError, LIMITS, blockHash, newBlockId, validateBlocks, validateTitle } from "./blocks.mjs";
import { blame, changedCount, describeChange, diffTrees } from "./diff.mjs";
import { merge3, sameTree } from "./merge.mjs";
import { createArtifactStore } from "./store.mjs";

const maxHeadRetries = 3;
const blameCacheLimit = 200;
export const versionMessageLimit = 4000;
class HeadChanged extends Error {}

const versionSummary = ({ tree, artifactId, ...summary }) => summary;

function artifactTitle(value) {
  try { return validateTitle(value); }
  catch (error) {
    if (error instanceof BlockError) fail("invalid_input", error.message);
    throw error;
  }
}

export function createArtifactService({ db, rooms, messages, events, presence }) {
  const store = createArtifactStore(db);
  const blameCache = new Map();
  const { blockOf } = store;

  function access(artifactId, userId) {
    const artifact = store.getArtifact(artifactId);
    if (!artifact) fail("not_found", "没有找到这个作品");
    return { artifact, room: rooms.requireMember(artifact.roomId, userId) };
  }

  function write(artifactId, user, work) {
    try {
      return transaction(db, () => {
        const { artifact, room } = access(artifactId, user.id);
        requireWriter(room);
        return work(artifact);
      });
    } catch (error) {
      if (error instanceof BlockError) fail("block_invalid", error.message);
      throw error;
    }
  }

  function writeHead(artifactId, user, work) {
    for (let attempt = 0; ; attempt++) {
      try { return write(artifactId, user, work); }
      catch (error) {
        if (!(error instanceof HeadChanged)) throw error;
        if (attempt >= maxHeadRetries) fail("head_changed");
      }
    }
  }

  function blocksOf(tree) {
    return tree.map(({ id, hash }) => ({ id, ...blockOf(hash) }));
  }

  function saveBlocks(blocks, addBlock = store.addBlock) {
    return validateBlocks(blocks).map(({ id, type, text }) => {
      const hash = blockHash(type, text);
      addBlock({ hash, type, text });
      return { id, hash };
    });
  }

  function versionByNumber(artifact, n) {
    const version = store.versionByNumber(artifact.id, n);
    if (!version) fail("not_found", "没有找到这个版本");
    return version;
  }

  function versionDetail(version) {
    return { ...versionSummary(version), blocks: blocksOf(version.tree) };
  }

  function draftSummary(draft) {
    const { userId, name, base, rev, updatedAt } = draft;
    const { stats } = diffTrees({ from: base, to: draft, blockOf });
    return { userId, name, baseN: base.n, rev, updatedAt, changed: changedCount(stats) };
  }

  function draftDetail(draft, summary = draftSummary(draft)) {
    return { ...summary, baseVersionId: draft.base.id, title: draft.title, blocks: blocksOf(draft.tree) };
  }

  function requireDraft(artifact, userId, viewerId = userId) {
    const draft = store.getDraft(artifact.id, userId);
    if (!draft) {
      if (userId === viewerId) fail("no_draft");
      fail("not_found", "没有找到这份草稿");
    }
    return draft;
  }

  function headOf(artifact) {
    return store.getVersion(artifact.headVersionId);
  }

  function commitVersion(artifact, parent, { title, tree }, user, {
    origin, message, authorKind = "user", sourceMessages = [], mergedFrom = null, revertedFrom = null,
  }) {
    const { entries, stats } = diffTrees({ from: parent, to: { title, tree }, blockOf });
    if (!message) {
      message = sameTree(parent?.tree ?? [], tree) ? "修改了标题" : describeChange({ entries, blockOf });
      message = Array.from(message).slice(0, versionMessageLimit).join("");
    }
    const version = {
      id: randomUUID(), artifactId: artifact.id, n: artifact.nextN, parentId: parent?.id ?? null, title, tree,
      author: userRef(user?.id, user?.nickname), authorKind, stats, merged: mergedFrom !== null,
      message, revertedFrom, origin, sourceMessages, createdAt: now(),
    };
    store.addVersion(version, mergedFrom);
    if (!store.swapHead(artifact, version)) throw new HeadChanged();
    return versionSummary(version);
  }

  function versionEvent(artifact, version) {
    const { id: versionId, n, message, author: by, authorKind, stats, merged } = version;
    const text = version.origin === "undo" ? `${by.name} ${message}（新版本 v${n}）` : `${by.name} 推了 v${n}：${message}`;
    return messages.add(artifact.roomId, {
      kind: "system", authorId: by.id, text,
      event: "artifact.version", data: { artifactId: artifact.id, versionId, n, message, by, authorKind, stats, merged },
    });
  }

  function draftEvent(roomId, artifactId, { userId, rev, baseN, changed }) {
    events.instant(roomId, "draft", { artifactId, userId, rev, baseN, changed });
  }

  function mergeSnapshots(base, ours, head, resolutions) {
    const { title, tree, conflicts, newBlocks } = merge3({ base, ours, theirs: head, blockOf, resolutions });
    if (conflicts.length) {
      fail("conflict", `有 ${conflicts.length} 块和主线的改动冲突`, { conflicts, head: versionSummary(head) });
    }
    if (tree.length > LIMITS.maxBlocks) throw new BlockError(`作品最多包含 ${LIMITS.maxBlocks} 块`);
    for (const block of newBlocks) store.addBlock(block);
    return { title, tree };
  }

  function mergeDraft(artifact, userId, resolutions) {
    const draft = requireDraft(artifact, userId);
    const head = headOf(artifact);
    const merged = draft.base.id !== head.id;
    const snapshot = merged ? mergeSnapshots(draft.base, draft, head, resolutions) : draft;
    return { draft, head, snapshot, merged };
  }

  function reference(artifact, userId, ref) {
    if (ref === "draft" || /^draft:[^/:]+$/.test(ref)) {
      const draft = requireDraft(artifact, ref === "draft" ? userId : ref.slice(6), userId);
      return { snapshot: draft, version: null, baseVersionId: draft.base.id };
    }
    if (/^proposal:[^/:]+$/.test(ref)) fail("not_found", "没有找到这个候选");
    if (ref === "head") {
      const version = headOf(artifact);
      return { snapshot: version, version, baseVersionId: version.parentId };
    }
    const n = /^v[1-9]\d*$/.test(ref) ? Number(ref.slice(1)) : NaN;
    if (!Number.isSafeInteger(n)) fail("invalid_input", "版本引用格式无效");
    const version = versionByNumber(artifact, n);
    return { snapshot: version, version, baseVersionId: version.parentId };
  }

  function blameFor(head) {
    if (!blameCache.has(head.id)) {
      const byBlock = blame({
        headVersionId: head.id,
        getVersion(id) {
          const version = id === head.id ? head : store.getVersion(id);
          if (version) return { ...version, authorId: version.author?.id ?? null };
        },
      });
      if (blameCache.size === blameCacheLimit) blameCache.delete(blameCache.keys().next().value);
      blameCache.set(head.id, byBlock);
    }
    return blameCache.get(head.id);
  }

  return {
    access,
    list: roomId => ({ artifacts: store.listArtifacts(roomId) }),
    autoTarget(roomId) {
      const artifact = store.latestDoc(roomId);
      if (!artifact) return null;
      const { id, title, tree } = headOf(artifact);
      return { artifactId: artifact.id, versionId: id, snapshot: { title, blocks: blocksOf(tree) } };
    },
    // Called inside the same transaction that advances the chat cursor.
    commitAuto(room, target, { title, blocks, summary }, messageIds) {
      let artifact = target ? store.getArtifact(target.artifactId) : store.latestDoc(room.id);
      const created = !artifact;
      if (created) {
        artifact = store.addArtifact(randomUUID(), room.id, title, room.owner_id, now());
        commitVersion(artifact, null, { title, tree: [] }, null, { origin: "create", authorKind: "ai", message: "新建作品" });
        artifact = store.getArtifact(artifact.id);
      }
      const head = headOf(artifact);
      const proposed = new Map();
      let snapshot = { title, tree: saveBlocks(blocks, block => proposed.set(block.hash, block)) };
      let mergedFrom = null;
      if (!created && target?.versionId !== head.id) {
        // A manually created document also takes precedence over a planned create_doc.
        const base = target ? store.getVersion(target.versionId) : { title: "", tree: [] };
        const merged = merge3({ base, ours: snapshot, theirs: head, blockOf: hash => proposed.get(hash) ?? blockOf(hash) });
        if (merged.tree.length > LIMITS.maxBlocks) throw new BlockError(`作品最多包含 ${LIMITS.maxBlocks} 块`);
        // merge3's result already takes theirs for unresolved conflicts.
        // Derive the summary from landed changes if the model described edits we dropped.
        if (merged.conflicts.length || (title !== base.title && title !== merged.title)) summary = undefined;
        snapshot = merged;
        mergedFrom = target?.versionId ?? null;
      }
      if (snapshot.title === head.title && sameTree(snapshot.tree, head.tree)) return;
      for (const { hash } of snapshot.tree) {
        const block = proposed.get(hash);
        if (block) store.addBlock(block);
      }
      const version = commitVersion(artifact, head, snapshot, null, {
        origin: "auto", authorKind: "ai", message: summary, sourceMessages: messageIds, mergedFrom,
      });
      return messages.add(room.id, {
        kind: "system", authorId: null, event: "artifact.auto",
        text: created ? `AI 根据聊天新建了方案「${version.title}」`
          : `AI 根据聊天更新了「${version.title}」v${version.n}：${version.message}`,
        data: {
          artifactId: artifact.id, versionId: version.id, n: version.n, summary: version.message,
          stats: version.stats, messageIds, created,
        },
      });
    },
    create(roomId, user, input) {
      const { artifact, message } = transaction(db, () => {
        requireWriter(rooms.requireMember(roomId, user.id));
        if (input.source === "chat") fail("not_implemented", "暂未开放从聊天新建作品");
        const title = artifactTitle(input.title);
        const current = store.addArtifact(randomUUID(), roomId, title, user.id, now());
        const tree = saveBlocks([{ id: newBlockId(), type: "heading", text: `# ${title}` }]);
        commitVersion(current, null, { title, tree }, user, { origin: "create", message: "新建作品" });
        const artifact = store.getSummary(current.id);
        const by = artifact.createdBy;
        const message = messages.add(roomId, {
          kind: "system", authorId: user.id, text: `${by.name} 新建了作品「${title}」`,
          event: "artifact.created", data: { artifact, by },
        });
        return { artifact, message };
      });
      events.message(message);
      return { artifact, proposal: null };
    },
    detail({ artifact, room }, userId) {
      const drafts = store.listDrafts(artifact.id);
      const summaries = drafts.map(draftSummary);
      const myIndex = drafts.findIndex(draft => draft.userId === userId);
      return {
        artifact: store.getSummary(artifact.id), head: versionDetail(headOf(artifact)),
        myDraft: myIndex === -1 ? null : draftDetail(drafts[myIndex], summaries[myIndex]),
        drafts: summaries, proposals: [], presence: presence.snapshot(room.id), role: room.role,
      };
    },
    rename(artifactId, user, value) {
      const { artifact, message } = writeHead(artifactId, user, current => {
        const head = headOf(current);
        const title = artifactTitle(value);
        if (title === head.title) return { artifact: store.getSummary(current.id) };
        const version = commitVersion(current, head, { title, tree: head.tree }, user, { origin: "rename", message: "修改了标题" });
        return { artifact: store.getSummary(current.id), message: versionEvent(current, version) };
      });
      events.message(message);
      return { artifact };
    },
    pageVersions: ({ id }, before, limit) => store.pageVersions(id, before, limit),
    versionDetail: (artifact, n) => ({ version: versionDetail(versionByNumber(artifact, n)) }),
    diff(artifact, userId, fromRef, toRef) {
      const to = reference(artifact, userId, toRef);
      let from;
      if (fromRef !== null) from = reference(artifact, userId, fromRef);
      else if (to.baseVersionId) {
        const version = store.getVersion(to.baseVersionId);
        from = { snapshot: version, version };
      }
      return {
        from: from?.version ? versionSummary(from.version) : null,
        ...diffTrees({ from: from?.snapshot ?? null, to: to.snapshot, blockOf }),
      };
    },
    blame(artifact) {
      const head = headOf(artifact);
      const byBlock = blameFor(head);
      const users = new Map();
      const blocks = head.tree.map(({ id }) => {
        const { n, authorId, authorKind, at } = byBlock.get(id);
        if (!users.has(authorId)) users.set(authorId, store.user(authorId));
        return { id, author: users.get(authorId), authorKind, n, at };
      });
      return { n: head.n, blocks };
    },
    revert(artifactId, user, n) {
      const { version, message } = writeHead(artifactId, user, artifact => {
        const old = versionByNumber(artifact, n);
        const version = commitVersion(artifact, headOf(artifact), old, user, {
          origin: "revert", message: `回到 v${n}`, revertedFrom: n,
        });
        const by = version.author;
        const message = messages.add(artifact.roomId, {
          kind: "system", authorId: user.id, text: `${by.name} 回到了 v${n}（新版本 v${version.n}）`,
          event: "artifact.reverted", data: { artifactId, versionId: version.id, n: version.n, toN: n, by },
        });
        return { version, message };
      });
      events.message(message);
      return { version };
    },
    undo(artifactId, user, n, { resolutions }) {
      const { version, timeline } = writeHead(artifactId, user, artifact => {
        const target = versionByNumber(artifact, n);
        if (!target.parentId) fail("cannot_undo");
        const head = headOf(artifact);
        const snapshot = mergeSnapshots(target, store.getVersion(target.parentId), head, resolutions);
        const message = `撤回 v${n}${target.origin === "auto" ? "（AI 自动整理）" : ""}`;
        const version = commitVersion(artifact, head, snapshot, user, { origin: "undo", message });
        return { version, timeline: versionEvent(artifact, version) };
      });
      events.message(timeline);
      return { version };
    },
    watchDraft(artifact, userId, viewerId) {
      return { draft: draftDetail(requireDraft(artifact, userId, viewerId)) };
    },
    saveDraft(artifactId, user, { baseVersionId, title, blocks }) {
      const { draft, roomId } = write(artifactId, user, artifact => {
        if (store.getVersion(baseVersionId)?.artifactId !== artifactId) fail("stale_base");
        const snapshot = { title: artifactTitle(title), tree: saveBlocks(blocks) };
        const draft = store.saveDraft(artifactId, user.id, baseVersionId, snapshot, now());
        return { draft: draftSummary(draft), roomId: artifact.roomId };
      });
      draftEvent(roomId, artifactId, draft);
      return { draft };
    },
    discardDraft(artifactId, user) {
      write(artifactId, user, () => store.deleteDraft(artifactId, user.id));
    },
    push(artifactId, user, { message, resolutions }) {
      // expectedHead is a client hint. The merge always uses the head read inside the transaction.
      const { timeline, version, merged } = writeHead(artifactId, user, artifact => {
        const { draft, head, snapshot, merged } = mergeDraft(artifact, user.id, resolutions);
        if (snapshot.title === head.title && sameTree(snapshot.tree, head.tree)) fail("nothing_to_push");
        const version = commitVersion(artifact, head, snapshot, user, {
          origin: merged ? "merge" : "push", message, mergedFrom: merged ? draft.base.id : null,
        });
        store.deleteDraft(artifactId, user.id);
        return { version, merged, timeline: versionEvent(artifact, version) };
      });
      events.message(timeline);
      return { version, merged };
    },
    rebase(artifactId, user, { resolutions }) {
      const { draft, roomId } = write(artifactId, user, artifact => {
        const { head, snapshot } = mergeDraft(artifact, user.id, resolutions);
        const saved = store.saveDraft(artifactId, user.id, head.id, snapshot, now());
        return { draft: draftDetail(saved), roomId: artifact.roomId };
      });
      draftEvent(roomId, artifactId, draft);
      return { draft };
    },
    updatePresence(roomId, user, input) {
      rooms.requireMember(roomId, user.id);
      if (input.artifactId !== null && store.getArtifact(input.artifactId)?.roomId !== roomId) {
        fail("not_found", "没有找到这个房间的作品");
      }
      presence.update(roomId, user, input);
    },
  };
}
