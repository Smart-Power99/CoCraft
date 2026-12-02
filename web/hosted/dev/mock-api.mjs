/**
 * Development-only in-memory mock server implementing docs/design/api.md.
 * Uses only Node.js built-in modules and is excluded from production builds.
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT || 4318);
const HOST = "127.0.0.1";
const SETUP_CODE = process.env.MOCK_SETUP_CODE || "DEMO-1234";
const DAILY_LIMIT = Number(process.env.MOCK_DAILY_LIMIT || 30);
const ROOM_MAX_MEMBERS = Number(process.env.MOCK_ROOM_MAX_MEMBERS || 10);
const START_NEEDS_SETUP = process.env.MOCK_NEEDS_SETUP === "1";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = path.resolve(__dirname, "../../../skills");

const RESERVED_NICKNAMES = new Set(["ai", "系统", "cocraft", "管理员"]);

function loadSkillsCatalog() {
  const fallback = [
    {
      slug: "shape-a-brief",
      name: "企划共写",
      description: "把散落的讨论整理成一份能执行的计划、活动简报或提案；当成员需要明确取舍、约束或下一步时使用。",
    },
    {
      slug: "edit-the-story",
      name: "叙事编辑",
      description: "把零散记录、草稿或大纲改写得更清楚流畅，保留原意和语气。",
    },
    {
      slug: "compose-a-layout",
      name: "图文编排",
      description: "梳理内容结构、标题层级和版面节奏，方便直接排版输出。",
    },
    {
      slug: "compare-directions",
      name: "同稿试案",
      description: "围绕同一主题给出两到三个有明显差异的方案，列出各自的取舍。",
    },
    {
      slug: "design-supporting-art",
      name: "装饰配图",
      description: "为文案或活动梳理配图思路、画面要点与风格约束。",
    },
  ];
  try {
    const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true });
    const loaded = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const md = fs.readFileSync(path.join(SKILLS_DIR, entry.name, "SKILL.md"), "utf8");
      const fm = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fm) continue;
      const body = fm[1];
      const nameMatch = body.match(/display-name:\s*(.+)/);
      const descMatch = body.match(/description:\s*(.+)/);
      loaded.push({
        slug: entry.name,
        name: nameMatch ? nameMatch[1].trim() : entry.name,
        description: descMatch ? descMatch[1].trim() : "",
      });
    }
    return loaded.length > 0 ? loaded : fallback;
  } catch {
    return fallback;
  }
}

const SKILLS = loadSkillsCatalog();

function uid() {
  return crypto.randomUUID();
}

function normalizeNick(raw) {
  return String(raw ?? "").normalize("NFKC").trim();
}

function nickKey(raw) {
  return normalizeNick(raw).toLowerCase();
}

function previewText(text) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > 80 ? flat.slice(0, 80) : flat;
}

function nextResetIso() {
  const d = new Date();
  d.setHours(24, 0, 0, 0);
  return d.toISOString();
}

// ===== In-memory database =====
const state = {
  users: new Map(), // id -> user
  sessions: new Map(), // token -> { userId, createdAt }
  rooms: new Map(), // id -> room
  artifacts: new Map(), // id -> artifact
  invites: new Map(), // token -> invite
  sseClients: new Map(), // roomId -> Set<{ res, userId }>
  activeAi: new Map(), // roomId -> { messageId, timer, aborted }
  roomAgent: {
    source: "default", platformModel: "studio-chat", available: true, hasApiKey: false,
    instructions: "", replyMode: "automatic", cooldownSeconds: 30,
    temperature: null, maxOutputTokens: null, disabledSkills: [],
  },
};

function createUser({ nickname, password, isAdmin = false, usedQuota = 0 }) {
  const id = uid();
  const user = {
    id,
    nickname,
    nicknameKey: nickKey(nickname),
    password,
    isAdmin,
    modelSource: "default",
    own: null,
    skillPreferences: { disabled: [], defaultSkill: null },
    usedQuota,
  };
  state.users.set(id, user);
  return user;
}

function serializeMe(user) {
  return {
    id: user.id,
    name: user.nickname,
    isAdmin: user.isAdmin,
    skillPreferences: user.skillPreferences,
    model: {
      source: user.modelSource,
      defaultAvailable: process.env.MOCK_DEFAULT_UNAVAILABLE !== "1",
      userGatewayAllowed: process.env.MOCK_DISABLE_USER_GATEWAY !== "1",
      own: user.own
        ? {
            baseURL: user.own.baseURL,
            chatModel: user.own.chatModel,
            models: user.own.models,
            hasApiKey: Boolean(user.own.apiKey),
          }
        : null,
      quota: {
        used: user.usedQuota,
        limit: DAILY_LIMIT,
        resetsAt: nextResetIso(),
      },
    },
  };
}

function userRef(userId) {
  const u = state.users.get(userId);
  return u ? { id: u.id, name: u.nickname } : null;
}

function createRoomRecord({ name, ownerId, createdAt = new Date().toISOString() }) {
  const id = uid();
  const defaultUnavailable = process.env.MOCK_DEFAULT_UNAVAILABLE === "1";
  const room = {
    id,
    name,
    ownerId,
    seq: 0,
    createdAt,
    updatedAt: createdAt,
    auto: {
      enabled: true,
      status: defaultUnavailable ? "unavailable" : "idle",
      artifactId: null,
      phase: null,
      messageIds: [],
      likely: false,
      startedAt: null,
    },
    autoJob: null,
    autoQueue: [],
    members: new Map(), // userId -> { userId, role, joinedAt, lastReadSeq }
    messages: [], // Message[]
  };
  room.members.set(ownerId, {
    userId: ownerId,
    role: "owner",
    joinedAt: createdAt,
    lastReadSeq: 0,
  });
  state.rooms.set(id, room);
  return room;
}

function serializeAuto(room) {
  return {
    enabled: room.auto.enabled,
    status: room.auto.status,
    artifactId: room.auto.artifactId,
    phase: room.auto.phase,
    messageIds: [...room.auto.messageIds],
    likely: room.auto.likely,
    startedAt: room.auto.startedAt,
  };
}

function likelyRelevant(text) {
  const compact = String(text ?? "").replace(/\s+/g, "");
  if (compact.length < 4) return false;
  if (/\d|[一二三四五六七八九十两半][点号日月天人个元块位张晚]/.test(compact)) return true;
  if (
    /今天|明天|后天|大后天|今晚|明早|周[一二三四五六日天]|星期[一二三四五六日天]|下周|这周|月底|上午|下午|晚上|中午/.test(
      compact,
    )
  ) {
    return true;
  }
  if (
    /去|到|集合|见面|出发|回来|住|订|买|带|负责|分工|预算|费用|AA|aa|改成|换成|改到|推迟|提前|取消|不去了|定了|确定/.test(
      compact,
    )
  ) {
    return true;
  }
  return false;
}

function resetAutoToIdle(room) {
  room.auto.status = "idle";
  room.auto.artifactId = null;
  room.auto.phase = null;
  room.auto.messageIds = [];
  room.auto.likely = false;
  room.auto.startedAt = null;
}

function cancelAutoJob(room, emitCancelled = false) {
  const prevJob = room.autoJob;
  const prevIds = [...room.auto.messageIds];
  const wasActive = room.auto.status === "pending" || room.auto.status === "working";
  if (prevJob) {
    prevJob.cancelled = true;
    for (const timer of prevJob.timers) clearTimeout(timer);
    prevJob.timers = [];
    room.autoJob = null;
  }
  room.autoQueue = [];
  if (wasActive) {
    resetAutoToIdle(room);
    broadcast(room.id, "auto", serializeAuto(room));
    if (emitCancelled && prevIds.length > 0) {
      broadcast(room.id, "auto.done", {
        messageIds: prevIds,
        outcome: "cancelled",
        artifactId: null,
        versionId: null,
      });
    }
  }
}

function sameBlock(a, b) {
  return a === b || (Boolean(a) && Boolean(b) && a.type === b.type && a.text === b.text);
}

function diffBlocks(before, after) {
  const oldMap = new Map(before.map((b) => [b.id, b]));
  const newSet = new Set(after.map((b) => b.id));
  const removedBefore = new Map();
  let removed = [];
  for (const b of before) {
    if (newSet.has(b.id)) {
      if (removed.length) removedBefore.set(b.id, removed);
      removed = [];
    } else {
      removed.push({ id: b.id, status: "removed", from: b, to: null });
    }
  }
  const entries = [];
  let added = 0;
  let changed = 0;
  let removedCount = 0;
  for (const b of after) {
    const pre = removedBefore.get(b.id);
    if (pre) {
      removedCount += pre.length;
      entries.push(...pre);
    }
    const prev = oldMap.get(b.id) ?? null;
    if (!prev) {
      added += 1;
      entries.push({ id: b.id, status: "added", from: null, to: b });
    } else if (!sameBlock(prev, b)) {
      changed += 1;
      entries.push({ id: b.id, status: "changed", from: prev, to: b });
    } else {
      entries.push({ id: b.id, status: "same", from: prev, to: b });
    }
  }
  if (removed.length) {
    removedCount += removed.length;
    entries.push(...removed);
  }
  return { entries, stats: { added, removed: removedCount, changed } };
}

function merge3Blocks(base, ours, theirs, resolutions = {}) {
  const baseMap = new Map(base.map((b) => [b.id, b]));
  const oursMap = new Map(ours.map((b) => [b.id, b]));
  const theirsMap = new Map(theirs.map((b) => [b.id, b]));
  const order = [];
  const seen = new Set();
  for (const list of [theirs, ours, base]) {
    for (const b of list) {
      if (!seen.has(b.id)) {
        seen.add(b.id);
        order.push(b.id);
      }
    }
  }
  const conflicts = [];
  const merged = [];
  for (const id of order) {
    const b = baseMap.get(id) ?? null;
    const o = oursMap.get(id) ?? null;
    const t = theirsMap.get(id) ?? null;
    if (sameBlock(o, t)) {
      if (o) merged.push(o);
      continue;
    }
    if (sameBlock(b, o)) {
      if (t) merged.push(t);
      continue;
    }
    if (sameBlock(b, t)) {
      if (o) merged.push(o);
      continue;
    }
    const res = resolutions[id];
    if (res === "mine") {
      if (o) merged.push(o);
    } else if (res === "theirs") {
      if (t) merged.push(t);
    } else if (res && typeof res === "object" && typeof res.text === "string") {
      merged.push({ id, type: res.type || "paragraph", text: res.text });
    } else {
      const kind = !o ? "deleted_changed" : !t ? "changed_deleted" : "both_changed";
      conflicts.push({ blockId: id, kind, base: b, mine: o, theirs: t });
    }
  }
  return { conflicts, blocks: merged };
}

function createArtifactRecord({ roomId, title, createdBy, blocks, authorKind = "user", origin = "create", message = "新建作品", sourceMessages, createdAt = new Date().toISOString() }) {
  const id = uid();
  const v1 = {
    id: uid(),
    n: 1,
    parentId: null,
    title,
    authorKind,
    author: authorKind === "ai" ? null : createdBy,
    message,
    stats: { added: blocks.length, removed: 0, changed: 0 },
    merged: false,
    revertedFrom: null,
    origin,
    ...(sourceMessages ? { sourceMessages } : {}),
    createdAt,
    blocks: blocks.map((b) => ({ ...b })),
  };
  const artifact = {
    id,
    roomId,
    kind: "doc",
    title,
    createdBy,
    updatedAt: createdAt,
    versions: [v1],
    drafts: new Map(), // userId -> Draft
    presence: new Map(), // userId -> Presence
  };
  state.artifacts.set(id, artifact);
  return { artifact, version: v1 };
}

function appendArtifactVersion(artifact, { title, blocks, authorKind = "user", author = null, message = "", merged = false, revertedFrom = null, origin = "push", sourceMessages, createdAt = new Date().toISOString() }) {
  const head = artifact.versions[artifact.versions.length - 1];
  const { stats } = diffBlocks(head.blocks, blocks);
  const version = {
    id: uid(),
    n: head.n + 1,
    parentId: head.id,
    title: title ?? head.title,
    authorKind,
    author,
    message,
    stats,
    merged,
    revertedFrom,
    origin,
    ...(sourceMessages ? { sourceMessages } : {}),
    createdAt,
    blocks: blocks.map((b) => ({ ...b })),
  };
  artifact.versions.push(version);
  artifact.title = version.title;
  artifact.updatedAt = createdAt;
  return version;
}

function versionSummary(v) {
  const { blocks: _blocks, ...summary } = v;
  return summary;
}

function serializeArtifactSummary(artifact) {
  const head = artifact.versions[artifact.versions.length - 1];
  return {
    id: artifact.id,
    roomId: artifact.roomId,
    kind: artifact.kind,
    title: artifact.title,
    head: {
      id: head.id,
      n: head.n,
      createdAt: head.createdAt,
      author: head.author,
      authorKind: head.authorKind,
    },
    createdBy: artifact.createdBy,
    updatedAt: artifact.updatedAt,
  };
}

function serializeArtifactSnapshot(artifact, userId, role) {
  const head = artifact.versions[artifact.versions.length - 1];
  const myDraft = artifact.drafts.get(userId) ?? null;
  const drafts = Array.from(artifact.drafts.values()).map((d) => ({
    userId: d.userId,
    name: d.name,
    baseN: d.baseN,
    rev: d.rev,
    changed: d.changed,
    updatedAt: d.updatedAt,
  }));
  return {
    artifact: serializeArtifactSummary(artifact),
    head,
    myDraft,
    drafts,
    proposals: [],
    presence: Array.from(artifact.presence.values()),
    role,
  };
}

function appendMessage(room, partial) {
  room.seq += 1;
  const n = room.seq;
  const now = partial.createdAt ?? new Date().toISOString();
  const msg = {
    id: partial.id ?? uid(),
    roomId: room.id,
    seq: n,
    rev: n,
    kind: partial.kind,
    text: partial.text ?? "",
    createdAt: now,
    updatedAt: now,
    author: partial.author ?? null,
    clientId: partial.clientId ?? null,
    askAi: Boolean(partial.askAi),
    skill: partial.skill ?? null,
    replyTo: partial.replyTo ?? null,
    status: partial.status ?? null,
    error: partial.error ?? null,
    stoppedBy: partial.stoppedBy ?? null,
    event: partial.event ?? null,
    data: partial.data ?? null,
  };
  room.messages.push(msg);
  room.updatedAt = now;
  return msg;
}

function bumpMessage(room, msg, patch) {
  room.seq += 1;
  Object.assign(msg, patch, {
    rev: room.seq,
    updatedAt: new Date().toISOString(),
  });
  room.updatedAt = msg.updatedAt;
  return msg;
}

function broadcast(roomId, eventName, data, idLine = null) {
  const clients = state.sseClients.get(roomId);
  if (!clients) return;
  let chunk = "";
  if (idLine !== null) chunk += `id: ${idLine}\n`;
  chunk += `event: ${eventName}\n`;
  chunk += `data: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    try {
      client.res.write(chunk);
    } catch {
      // closed
    }
  }
}

function kickUserFromRoom(roomId, userId, reason) {
  const clients = state.sseClients.get(roomId);
  if (!clients) return;
  for (const client of Array.from(clients)) {
    if (client.userId === userId) {
      try {
        client.res.write(`event: revoked\ndata: ${JSON.stringify({ reason })}\n\n`);
        client.res.end();
      } catch {
        // ignore
      }
      clients.delete(client);
    }
  }
}

function serializeRoomSummary(room, userId) {
  const member = room.members.get(userId);
  const last = room.messages.length > 0 ? room.messages[room.messages.length - 1] : null;
  let lastMessage = null;
  if (last) {
    lastMessage = {
      kind: last.kind,
      authorName:
        last.kind === "ai"
          ? "AI"
          : last.kind === "system"
            ? null
            : (last.author?.name ?? null),
      preview: previewText(last.text),
      createdAt: last.createdAt,
    };
  }
  const unread = room.messages.some(
    (m) =>
      m.seq > (member?.lastReadSeq ?? 0) &&
      (m.kind === "user" || m.kind === "ai") &&
      m.author?.id !== userId,
  );
  return {
    id: room.id,
    name: room.name,
    role: member.role,
    memberCount: room.members.size,
    lastMessage,
    updatedAt: room.updatedAt,
    unread,
  };
}

function serializeMembers(room) {
  return Array.from(room.members.values()).map((m) => {
    const u = state.users.get(m.userId);
    return {
      id: m.userId,
      name: u?.nickname ?? "成员",
      role: m.role,
      joinedAt: m.joinedAt,
    };
  });
}

function seedDemoData() {
  const lin = createUser({ nickname: "小林", password: "password123", isAdmin: true, usedQuota: 4 });
  const zhou = createUser({ nickname: "阿周", password: "password123", usedQuota: 2 });
  const qi = createUser({ nickname: "美琪", password: "password123", usedQuota: 0 });

  const now = Date.now();
  const min = (m) => new Date(now - m * 60_000).toISOString();

  // Room 1: 周末野餐 (per UI spec Section 8)
  const picnic = createRoomRecord({ name: "周末野餐", ownerId: lin.id, createdAt: min(90) });
  picnic.members.set(zhou.id, { userId: zhou.id, role: "editor", joinedAt: min(85), lastReadSeq: 0 });
  picnic.members.set(qi.id, { userId: qi.id, role: "viewer", joinedAt: min(80), lastReadSeq: 0 });

  appendMessage(picnic, {
    kind: "system",
    text: "小林 创建了房间",
    author: userRef(lin.id),
    event: "room.created",
    data: { by: userRef(lin.id) },
    createdAt: min(90),
  });
  appendMessage(picnic, {
    kind: "system",
    text: "阿周 加入了房间",
    author: userRef(zhou.id),
    event: "member.joined",
    data: { user: userRef(zhou.id), invitedBy: userRef(lin.id), role: "editor" },
    createdAt: min(85),
  });
  appendMessage(picnic, {
    kind: "user",
    text: "周六去奥森南园野餐怎么样？我查了下场地 18:00 关门。",
    author: userRef(lin.id),
    createdAt: min(32),
  });
  appendMessage(picnic, {
    kind: "user",
    text: "上午 11 点集合的话，时间挺充裕的。",
    author: userRef(lin.id),
    createdAt: min(31),
  });
  appendMessage(picnic, {
    kind: "user",
    text: "我带一块 2×2 米的防潮垫，再带一壶冷泡茶。",
    author: userRef(zhou.id),
    createdAt: min(20),
  });
  const askMsg = appendMessage(picnic, {
    kind: "user",
    text: "另外有人想看日落（17:12），帮我们把目前的讨论整理成分工表和待定项吧。",
    author: userRef(zhou.id),
    askAi: true,
    skill: "shape-a-brief",
    createdAt: min(19),
  });
  appendMessage(picnic, {
    kind: "ai",
    author: userRef(zhou.id),
    replyTo: askMsg.id,
    skill: "shape-a-brief",
    status: "done",
    text: `## 周末奥森野餐简报

### 时间与约束
- **集合时间**：暂定周六 11:00（小林提议，待确认）
- **离场约束**：奥森南园 18:00 闭园；当天日落约 17:12，看完日落后只有约 45 分钟收拾并走到门口，建议 17:20 前收完大部分物品。

### 初步分工

| 事项 | 负责人 | 状态 |
| --- | --- | --- |
| 2×2m 防潮垫、冷泡茶 | 阿周 | 已认领 |
| 午餐主食与水果 | 待定 | 未认领 |
| 垃圾袋、湿巾、纸杯 | 待定 | 未认领 |

> 提示：如果超过 4 人，建议再补一块防潮垫。

### 下一步待定项
1. 确认周六 11:00 集合是否大家都方便。
2. 明确具体入园门（南门地铁最近）与餐食预算。`,
    createdAt: min(18),
  });

  // Add ordinary chat messages that get auto-organized into the room's artifact
  const autoSrc1 = appendMessage(picnic, {
    kind: "user",
    text: "刚刚看天气预报周六北京要下雨，不如明天去上海吧，虹桥站 10:00 集合！",
    author: userRef(lin.id),
    createdAt: min(6),
  });
  const autoSrc2 = appendMessage(picnic, {
    kind: "user",
    text: "好呀！明天去上海我没问题，我顺便订一下静安寺附近的午饭。",
    author: userRef(zhou.id),
    createdAt: min(5),
  });
  const autoSrc3 = appendMessage(picnic, {
    kind: "user",
    text: "那高铁票大家自己买 G11 次，预算先按每人 600 元准备。",
    author: userRef(lin.id),
    createdAt: min(4),
  });

  const { artifact: planDoc } = createArtifactRecord({
    roomId: picnic.id,
    title: "行程方案",
    createdBy: userRef(lin.id),
    origin: "create",
    message: "新建行程方案",
    createdAt: min(35),
    blocks: [
      { id: "blkHead1", type: "heading", text: "# 行程方案" },
      { id: "blkTime1", type: "paragraph", text: "## 时间与地点\n周六上午 11:00 在奥森南园南门集合。" },
      { id: "blkTraff", type: "paragraph", text: "## 交通方式\n地铁 8 号线森林公园南门站 B 口出。" },
      { id: "blkTask1", type: "list", text: "## 分工\n- 阿周：带 2×2m 防潮垫与冷泡茶\n- 午餐主食：待认领" },
    ],
  });
  appendArtifactVersion(planDoc, {
    title: "行程方案",
    authorKind: "user",
    author: userRef(zhou.id),
    origin: "push",
    message: "补充离场提醒和预算",
    createdAt: min(16),
    blocks: [
      { id: "blkHead1", type: "heading", text: "# 行程方案" },
      { id: "blkTime1", type: "paragraph", text: "## 时间与地点\n周六上午 11:00 在奥森南园南门集合，18:00 前离场。" },
      { id: "blkTraff", type: "paragraph", text: "## 交通方式\n地铁 8 号线森林公园南门站 B 口出。" },
      { id: "blkTask1", type: "list", text: "## 分工\n- 阿周：带 2×2m 防潮垫与冷泡茶\n- 午餐主食与水果：待认领" },
      { id: "blkBudg1", type: "paragraph", text: "## 预算\n暂定每人 100 元。" },
    ],
  });
  const autoV3 = appendArtifactVersion(planDoc, {
    title: "行程方案",
    authorKind: "ai",
    author: null,
    origin: "auto",
    sourceMessages: [autoSrc1.id, autoSrc2.id, autoSrc3.id],
    message: "明天去上海，10:00 虹桥站集合",
    createdAt: min(3),
    blocks: [
      { id: "blkHead1", type: "heading", text: "# 行程方案" },
      { id: "blkTime1", type: "paragraph", text: "## 时间与地点\n明天上午 10:00 在上海虹桥站集合（乘坐 G11 次高铁）。" },
      { id: "blkTask1", type: "list", text: "## 分工\n- 阿周：预订静安寺附近的午饭\n- 全体成员：自行购买 G11 次高铁票" },
      { id: "blkBudg1", type: "paragraph", text: "## 预算\n每人 600 元。" },
      { id: "blkNote1", type: "paragraph", text: "## 待定\n下午行程安排（待大家补充）。" },
    ],
  });

  appendMessage(picnic, {
    kind: "system",
    text: `AI 根据聊天更新了「行程方案」v${autoV3.n}：明天去上海，10:00 虹桥站集合`,
    author: null,
    event: "artifact.auto",
    data: {
      artifactId: planDoc.id,
      versionId: autoV3.id,
      n: autoV3.n,
      summary: autoV3.message,
      stats: autoV3.stats,
      messageIds: [autoSrc1.id, autoSrc2.id, autoSrc3.id],
      created: false,
    },
    createdAt: min(3),
  });

  // Mark read for lin up to second-to-last so demo shows realistic state
  picnic.members.get(lin.id).lastReadSeq = picnic.seq;

  // Room 2: 老屋翻新 (60+ messages to test upward pagination)
  const house = createRoomRecord({ name: "老屋翻新记录", ownerId: lin.id, createdAt: min(500) });
  house.members.set(zhou.id, { userId: zhou.id, role: "editor", joinedAt: min(490), lastReadSeq: 0 });
  for (let i = 1; i <= 56; i++) {
    const sender = i % 2 === 0 ? zhou : lin;
    appendMessage(house, {
      kind: "user",
      text: `翻新清单第 ${i} 条：确认水电点位与开关高度（测试历史分页消息）。`,
      author: userRef(sender.id),
      createdAt: min(480 - i * 4),
    });
  }

  // Demo invite tokens
  const futureIso = new Date(now + 7 * 24 * 3600_000).toISOString();
  const pastIso = new Date(now - 3600_000).toISOString();

  state.invites.set("valid-demo", {
    id: uid(),
    token: "valid-demo",
    roomId: picnic.id,
    role: "editor",
    createdBy: lin.id,
    createdAt: min(60),
    expiresAt: futureIso,
    revokedAt: null,
    uses: 1,
  });
  state.invites.set("expired-demo", {
    id: uid(),
    token: "expired-demo",
    roomId: picnic.id,
    role: "editor",
    createdBy: lin.id,
    createdAt: min(1200),
    expiresAt: pastIso,
    revokedAt: null,
    uses: 0,
  });
  state.invites.set("revoked-demo", {
    id: uid(),
    token: "revoked-demo",
    roomId: picnic.id,
    role: "viewer",
    createdBy: lin.id,
    createdAt: min(200),
    expiresAt: futureIso,
    revokedAt: min(100),
    uses: 0,
  });
  state.invites.set("full-demo", {
    id: uid(),
    token: "full-demo",
    roomId: picnic.id,
    role: "editor",
    createdBy: lin.id,
    createdAt: min(200),
    expiresAt: futureIso,
    revokedAt: null,
    uses: 0,
    forceFull: true,
  });
}

if (!START_NEEDS_SETUP) {
  seedDemoData();
}

// ===== HTTP helpers =====
function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function parseCookies(req) {
  const raw = req.headers.cookie || "";
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
  }
  return out;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.cocraft_session;
  if (!token) return null;
  const sess = state.sessions.get(token);
  if (!sess) return null;
  return state.users.get(sess.userId) || null;
}

function makeSessionCookie(userId) {
  const token = crypto.randomBytes(24).toString("base64url");
  state.sessions.set(token, { userId, createdAt: Date.now() });
  return `cocraft_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`;
}

function clearSessionCookie(req) {
  const cookies = parseCookies(req);
  if (cookies.cocraft_session) {
    state.sessions.delete(cookies.cocraft_session);
  }
  return "cocraft_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function startSimulatedAi(room, aiMsg, promptText) {
  const chunks = [
    "### 整理结果\n\n",
    "根据房间里的最新讨论，梳理出以下要点：\n\n",
    "- **核心需求**：" + promptText.slice(0, 60) + "\n",
    "- **已确认事项**：时间与地点已经初步对齐。\n",
    "- **待办跟进**：请各位确认各自负责的条目。\n\n",
    "| 项目 | 说明 | 负责人 |\n",
    "| --- | --- | --- |\n",
    "| 物资准备 | 提前一天核对清单 | 待定 |\n",
    "| 现场协调 | 按约定时间集合 | " + (aiMsg.author?.name ?? "房主") + " |\n",
  ];

  const shouldFail = promptText.includes("[fail-ai]");
  let idx = 0;

  const job = {
    messageId: aiMsg.id,
    aborted: false,
    stoppedBy: null,
    timer: null,
  };
  state.activeAi.set(room.id, job);

  const tick = () => {
    if (job.aborted) {
      state.activeAi.delete(room.id);
      bumpMessage(room, aiMsg, {
        status: "stopped",
        stoppedBy: job.stoppedBy,
      });
      broadcast(room.id, "message", aiMsg, aiMsg.rev);
      return;
    }

    if (shouldFail && idx === 2) {
      state.activeAi.delete(room.id);
      bumpMessage(room, aiMsg, {
        status: "failed",
        error: {
          code: "gateway_error",
          message: "模型网关返回 HTTP 401，请检查密钥或联系管理员。",
        },
      });
      broadcast(room.id, "message", aiMsg, aiMsg.rev);
      return;
    }

    if (idx >= chunks.length) {
      state.activeAi.delete(room.id);
      bumpMessage(room, aiMsg, { status: "done" });
      broadcast(room.id, "message", aiMsg, aiMsg.rev);
      return;
    }

    const piece = chunks[idx++];
    aiMsg.text += piece;
    broadcast(room.id, "delta", { id: aiMsg.id, text: piece });
    job.timer = setTimeout(tick, 320);
  };

  job.timer = setTimeout(tick, 400);
}

function makeMockBlockId() {
  return `blk${crypto.randomBytes(4).toString("hex").slice(0, 5)}`;
}

function scheduleJobTimer(job, fn, delayMs) {
  const timer = setTimeout(() => {
    job.timers = job.timers.filter((t) => t !== timer);
    if (job.cancelled) return;
    fn();
  }, delayMs);
  job.timers.push(timer);
  return timer;
}

function drainAutoQueue(room) {
  if (!room.auto.enabled || room.auto.status !== "idle") return;
  if (room.autoQueue.length === 0) return;
  const queued = room.autoQueue.splice(0, room.autoQueue.length);
  for (const item of queued) {
    enqueueAutoMessage(room, item.msg, item.user);
  }
}

function enqueueAutoMessage(room, userMsg, user) {
  if (!room.auto.enabled || room.auto.status === "unavailable" || room.auto.status === "limit") {
    return;
  }
  const text = userMsg.text || "";
  if (text.includes("[auto-limit]")) {
    cancelAutoJob(room, false);
    room.auto.status = "limit";
    broadcast(room.id, "auto", serializeAuto(room));
    return;
  }
  if (text.includes("[auto-unavailable]")) {
    cancelAutoJob(room, false);
    room.auto.status = "unavailable";
    broadcast(room.id, "auto", serializeAuto(room));
    return;
  }

  if (room.auto.status === "working") {
    room.autoQueue.push({ msg: userMsg, user });
    return;
  }

  let job = room.autoJob;
  if (room.auto.status === "pending" && job && job.stage === "pending") {
    for (const t of job.timers) clearTimeout(t);
    job.timers = [];
    job.batch.push({ msg: userMsg, user });
  } else {
    job = {
      stage: "pending",
      batch: [{ msg: userMsg, user }],
      timers: [],
      cancelled: false,
    };
    room.autoJob = job;
  }

  const batchMsgs = job.batch.map((item) => item.msg);
  room.auto.status = "pending";
  room.auto.artifactId = null;
  room.auto.phase = "waiting";
  room.auto.messageIds = batchMsgs.map((m) => m.id);
  room.auto.likely = batchMsgs.some((m) => likelyRelevant(m.text));
  room.auto.startedAt = null;
  broadcast(room.id, "auto", serializeAuto(room));

  const waitMs = batchMsgs.some((m) => m.text.includes("[auto-slow]")) ? 2500 : 1200;
  scheduleJobTimer(job, () => runAutoWorkingPhase(room, job), waitMs);
}

function runAutoWorkingPhase(room, job) {
  if (job.cancelled || !room.auto.enabled) return;
  const batchMsgs = job.batch.map((item) => item.msg);
  const messageIds = batchMsgs.map((m) => m.id);
  const combinedRaw = batchMsgs.map((m) => m.text).join(" ");
  const compactLen = combinedRaw.replace(/\s+/g, "").length;

  // Pre-filter: total non-whitespace length < 4 skips without auto.done
  if (compactLen < 4) {
    room.autoJob = null;
    resetAutoToIdle(room);
    broadcast(room.id, "auto", serializeAuto(room));
    drainAutoQueue(room);
    return;
  }

  job.stage = "working";
  const roomArtifacts = Array.from(state.artifacts.values())
    .filter((a) => a.roomId === room.id)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const targetArtifact = roomArtifacts[0] ?? null;

  room.auto.status = "working";
  room.auto.artifactId = targetArtifact?.id ?? null;
  room.auto.phase = "reading";
  room.auto.messageIds = messageIds;
  room.auto.likely = batchMsgs.some((m) => likelyRelevant(m.text));
  room.auto.startedAt = new Date().toISOString();
  broadcast(room.id, "auto", serializeAuto(room));

  const readingMs = combinedRaw.includes("[auto-slow]") ? 1200 : 650;
  const thinkingMs = combinedRaw.includes("[auto-slow]") ? 3500 : 2100;

  scheduleJobTimer(
    job,
    () => {
      if (job.cancelled || !room.auto.enabled) return;
      room.auto.phase = "thinking";
      broadcast(room.id, "auto", serializeAuto(room));

      scheduleJobTimer(
        job,
        () => {
          if (job.cancelled || !room.auto.enabled) return;

          if (combinedRaw.includes("[auto-fail]")) {
            room.autoJob = null;
            resetAutoToIdle(room);
            broadcast(room.id, "auto", serializeAuto(room));
            broadcast(room.id, "auto.done", {
              messageIds,
              outcome: "failed",
              artifactId: targetArtifact?.id ?? null,
              versionId: null,
            });
            drainAutoQueue(room);
            return;
          }

          if (combinedRaw.includes("天气")) {
            room.autoJob = null;
            resetAutoToIdle(room);
            broadcast(room.id, "auto", serializeAuto(room));
            broadcast(room.id, "auto.done", {
              messageIds,
              outcome: "no_change",
              artifactId: targetArtifact?.id ?? null,
              versionId: null,
            });
            drainAutoQueue(room);
            return;
          }

          startAutoWritingPhase(room, job, targetArtifact);
        },
        thinkingMs,
      );
    },
    readingMs,
  );
}

function startAutoWritingPhase(room, job, targetArtifact) {
  if (job.cancelled || !room.auto.enabled) return;
  const batchMsgs = job.batch.map((item) => item.msg);
  const messageIds = batchMsgs.map((m) => m.id);
  const lastUser = job.batch[job.batch.length - 1]?.user ?? null;
  const combinedRaw = batchMsgs.map((m) => m.text).join("；");
  const cleanText =
    combinedRaw.replace(/\[auto-[a-z-]+\]/g, "").trim() || combinedRaw.trim() || "聊天补充";

  room.auto.phase = "writing";
  broadcast(room.id, "auto", serializeAuto(room));

  const frames = [];
  let commitFn;

  if (!targetArtifact) {
    const title = `${room.name}方案`;
    const headText = `# ${title}`;
    const bodyText = `## 安排\n${cleanText}`;
    const bodyChars = Array.from(bodyText);

    frames.push({
      artifactId: null,
      baseVersionId: null,
      title,
      blocks: [{ id: "P0000001", type: "heading", text: headText }],
      newIds: ["P0000001"],
      changedIds: [],
      removedIds: [],
      typingId: "P0000001",
    });

    for (let end = 6; end < bodyChars.length; end += 6) {
      frames.push({
        artifactId: null,
        baseVersionId: null,
        title,
        blocks: [
          { id: "P0000001", type: "heading", text: headText },
          { id: "P0000002", type: "paragraph", text: bodyChars.slice(0, end).join("") },
        ],
        newIds: ["P0000001", "P0000002"],
        changedIds: [],
        removedIds: [],
        typingId: "P0000002",
      });
    }
    frames.push({
      artifactId: null,
      baseVersionId: null,
      title,
      blocks: [
        { id: "P0000001", type: "heading", text: headText },
        { id: "P0000002", type: "paragraph", text: bodyText },
      ],
      newIds: ["P0000001", "P0000002"],
      changedIds: [],
      removedIds: [],
      typingId: "P0000002",
    });

    commitFn = () => {
      const ownerRef = userRef(room.ownerId) ?? (lastUser ? userRef(lastUser.id) : null);
      const { artifact } = createArtifactRecord({
        roomId: room.id,
        title,
        createdBy: ownerRef,
        authorKind: "ai",
        origin: "create",
        message: "新建空白方案",
        blocks: [],
      });
      const version = appendArtifactVersion(artifact, {
        title,
        blocks: [
          { id: makeMockBlockId(), type: "heading", text: headText },
          { id: makeMockBlockId(), type: "paragraph", text: bodyText },
        ],
        authorKind: "ai",
        author: null,
        origin: "auto",
        sourceMessages: messageIds,
        message: cleanText.slice(0, 32),
      });
      return { artifact, version, created: true };
    };
  } else {
    const head = targetArtifact.versions[targetArtifact.versions.length - 1];
    const baseBlocks = head.blocks.map((b) => ({ ...b }));
    const wantDelete =
      (combinedRaw.includes("取消") ||
        combinedRaw.includes("删掉") ||
        combinedRaw.includes("[auto-delete]")) &&
      baseBlocks.length >= 3;
    const removedBlock = wantDelete ? baseBlocks[baseBlocks.length - 1] : null;
    const removedIds = removedBlock ? [removedBlock.id] : [];
    const workingBase = removedBlock ? baseBlocks.slice(0, -1) : baseBlocks;

    const editIndex = workingBase.length >= 2 ? 1 : workingBase.length > 0 ? 0 : -1;
    const wantAdd =
      workingBase.length < 2 ||
      combinedRaw.includes("新增") ||
      combinedRaw.includes("待定") ||
      combinedRaw.includes("[auto-add]");

    const addition = `\n补充：${cleanText}`;
    const addChars = Array.from(addition);
    const modBlock = editIndex >= 0 ? workingBase[editIndex] : null;

    if (modBlock) {
      for (let end = 6; end < addChars.length; end += 6) {
        const partialBlocks = workingBase.map((b, idx) =>
          idx === editIndex ? { ...b, text: b.text + addChars.slice(0, end).join("") } : { ...b },
        );
        frames.push({
          artifactId: targetArtifact.id,
          baseVersionId: head.id,
          title: head.title,
          blocks: partialBlocks,
          newIds: [],
          changedIds: [modBlock.id],
          removedIds,
          typingId: modBlock.id,
        });
      }
      const fullModBlocks = workingBase.map((b, idx) =>
        idx === editIndex ? { ...b, text: b.text + addition } : { ...b },
      );
      frames.push({
        artifactId: targetArtifact.id,
        baseVersionId: head.id,
        title: head.title,
        blocks: fullModBlocks,
        newIds: [],
        changedIds: [modBlock.id],
        removedIds,
        typingId: modBlock.id,
      });
    }

    const newBlockText = `## 新增事项\n${cleanText}`;
    if (wantAdd) {
      const baseWithMod = modBlock
        ? workingBase.map((b, idx) => (idx === editIndex ? { ...b, text: b.text + addition } : { ...b }))
        : workingBase;
      const newChars = Array.from(newBlockText);
      const changedIds = modBlock ? [modBlock.id] : [];
      for (let end = 6; end < newChars.length; end += 6) {
        frames.push({
          artifactId: targetArtifact.id,
          baseVersionId: head.id,
          title: head.title,
          blocks: [
            ...baseWithMod,
            { id: "P0000001", type: "paragraph", text: newChars.slice(0, end).join("") },
          ],
          newIds: ["P0000001"],
          changedIds,
          removedIds,
          typingId: "P0000001",
        });
      }
      frames.push({
        artifactId: targetArtifact.id,
        baseVersionId: head.id,
        title: head.title,
        blocks: [...baseWithMod, { id: "P0000001", type: "paragraph", text: newBlockText }],
        newIds: ["P0000001"],
        changedIds,
        removedIds,
        typingId: "P0000001",
      });
    }

    commitFn = () => {
      const latestHead = targetArtifact.versions[targetArtifact.versions.length - 1];
      const latestBase = latestHead.blocks.map((b) => ({ ...b }));
      const trimmed = removedBlock
        ? latestBase.filter((b) => b.id !== removedBlock.id)
        : latestBase;
      const finalBlocks = modBlock
        ? trimmed.map((b) => (b.id === modBlock.id ? { ...b, text: b.text + addition } : b))
        : trimmed;
      if (wantAdd) {
        finalBlocks.push({ id: makeMockBlockId(), type: "paragraph", text: newBlockText });
      }
      const version = appendArtifactVersion(targetArtifact, {
        title: latestHead.title,
        blocks: finalBlocks,
        authorKind: "ai",
        author: null,
        origin: "auto",
        sourceMessages: messageIds,
        message: cleanText.slice(0, 32),
      });
      return { artifact: targetArtifact, version, created: false };
    };
  }

  let frameIndex = 0;
  const emitNextFrame = () => {
    if (job.cancelled || !room.auto.enabled) return;
    if (frameIndex < frames.length) {
      broadcast(room.id, "auto.preview", frames[frameIndex++]);
      scheduleJobTimer(job, emitNextFrame, 150);
      return;
    }

    const { artifact, version, created } = commitFn();
    const sysMsg = appendMessage(room, {
      kind: "system",
      text: created
        ? `AI 根据聊天新建了方案「${artifact.title}」`
        : `AI 根据聊天更新了「${artifact.title}」v${version.n}：${version.message}`,
      author: null,
      event: "artifact.auto",
      data: {
        artifactId: artifact.id,
        versionId: version.id,
        n: version.n,
        summary: version.message,
        stats: version.stats,
        messageIds,
        created,
      },
    });
    // Per auto-live.md 1.3: artifact.auto is sent before auto.done
    broadcast(room.id, "message", sysMsg, sysMsg.rev);
    room.autoJob = null;
    resetAutoToIdle(room);
    broadcast(room.id, "auto", serializeAuto(room));
    broadcast(room.id, "auto.done", {
      messageIds,
      outcome: "changed",
      artifactId: artifact.id,
      versionId: version.id,
    });
    drainAutoQueue(room);
  };

  emitNextFrame();
}

// ===== Request handler =====
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const method = req.method || "GET";
  const pathname = url.pathname;

  // Enforce write headers per api.md section 1
  if (method !== "GET" && method !== "HEAD" && pathname.startsWith("/api/")) {
    const ct = req.headers["content-type"] || "";
    if (!ct.includes("application/json")) {
      return sendError(res, 400, "invalid_input", "写请求必须携带 Content-Type: application/json。");
    }
    if (!req.headers.origin) {
      return sendError(res, 403, "bad_origin", "请求缺少 Origin 头。");
    }
  }

  let body = {};
  if (method !== "GET" && method !== "HEAD") {
    try {
      body = await readJsonBody(req);
    } catch {
      return sendError(res, 400, "invalid_input", "请求体不是有效的 JSON。");
    }
  }

  // Health & Setup
  if (method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, { ok: true });
  }

  if (method === "GET" && pathname === "/api/setup") {
    return sendJson(res, 200, { needsSetup: state.users.size === 0 });
  }

  if (method === "POST" && pathname === "/api/setup") {
    if (state.users.size > 0) {
      return sendError(res, 409, "setup_done", "已经完成首次设置，请直接登录。");
    }
    if (String(body.code ?? "").trim() !== SETUP_CODE) {
      return sendError(res, 403, "setup_code_invalid", "设置码不对，请看服务器启动日志。");
    }
    const nick = normalizeNick(body.nickname);
    if (!nick || nick.length > 20 || nick.includes("@")) {
      return sendError(res, 400, "invalid_input", "昵称格式不对。");
    }
    if (RESERVED_NICKNAMES.has(nickKey(nick))) {
      return sendError(res, 400, "nickname_reserved", "这个昵称不能使用。");
    }
    if (String(body.password ?? "").length < 8) {
      return sendError(res, 400, "invalid_input", "密码至少 8 位。");
    }
    const admin = createUser({ nickname: nick, password: String(body.password), isAdmin: true });
    const cookie = makeSessionCookie(admin.id);
    return sendJson(res, 201, { me: serializeMe(admin) }, { "Set-Cookie": cookie });
  }

  // Session
  if (method === "POST" && pathname === "/api/session") {
    const key = nickKey(body.nickname);
    const pass = String(body.password ?? "");
    const user = Array.from(state.users.values()).find((u) => u.nicknameKey === key);
    if (!user || user.password !== pass) {
      return sendError(res, 401, "bad_credentials", "昵称或密码不对。");
    }
    const cookie = makeSessionCookie(user.id);
    return sendJson(res, 200, { me: serializeMe(user) }, { "Set-Cookie": cookie });
  }

  if (method === "DELETE" && pathname === "/api/session") {
    res.writeHead(204, { "Set-Cookie": clearSessionCookie(req), "Cache-Control": "no-store" });
    return res.end();
  }

  // Public invite preview & registration
  const invitePreviewMatch = pathname.match(/^\/api\/invites\/([^/]+)$/);
  if (method === "GET" && invitePreviewMatch) {
    const token = decodeURIComponent(invitePreviewMatch[1]);
    const inv = state.invites.get(token);
    if (!inv) {
      return sendError(res, 404, "invite_invalid", "链接无效。");
    }
    const room = state.rooms.get(inv.roomId);
    if (!room) {
      return sendError(res, 404, "invite_invalid", "链接无效。");
    }
    const me = getSessionUser(req);
    const alreadyMember = Boolean(me && room.members.has(me.id));
    let status = "valid";
    if (inv.revokedAt) status = "revoked";
    else if (new Date(inv.expiresAt).getTime() <= Date.now()) status = "expired";
    else if (inv.forceFull || (!alreadyMember && room.members.size >= ROOM_MAX_MEMBERS)) {
      status = "full";
    }
    return sendJson(res, 200, {
      invite: {
        status,
        room: { name: room.name, memberCount: room.members.size },
        inviter: state.users.get(inv.createdBy)?.nickname ?? "成员",
        role: inv.role,
        expiresAt: inv.expiresAt,
        alreadyMember,
        roomId: alreadyMember ? room.id : null,
      },
    });
  }

  const inviteRegisterMatch = pathname.match(/^\/api\/invites\/([^/]+)\/register$/);
  if (method === "POST" && inviteRegisterMatch) {
    const token = decodeURIComponent(inviteRegisterMatch[1]);
    const inv = state.invites.get(token);
    if (!inv) return sendError(res, 404, "invite_invalid", "链接无效。");
    const room = state.rooms.get(inv.roomId);
    if (!room) return sendError(res, 404, "invite_invalid", "链接无效。");
    if (inv.revokedAt) return sendError(res, 410, "invite_revoked", "这条邀请链接已被撤销。");
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      return sendError(res, 410, "invite_expired", "这条邀请链接已过期。");
    }
    if (inv.forceFull || room.members.size >= ROOM_MAX_MEMBERS) {
      return sendError(res, 409, "room_full", "房间人数已满。");
    }

    const nick = normalizeNick(body.nickname);
    const key = nickKey(nick);
    if (!nick || nick.length > 20 || nick.includes("@")) {
      return sendError(res, 400, "invalid_input", "昵称格式不对。");
    }
    if (RESERVED_NICKNAMES.has(key)) {
      return sendError(res, 400, "nickname_reserved", "这个昵称不能使用。");
    }
    if (Array.from(state.users.values()).some((u) => u.nicknameKey === key)) {
      return sendError(res, 409, "nickname_taken", "这个昵称已经有人用了，换一个吧。");
    }
    if (String(body.password ?? "").length < 8) {
      return sendError(res, 400, "invalid_input", "密码至少 8 位。");
    }

    const user = createUser({ nickname: nick, password: String(body.password) });
    room.members.set(user.id, {
      userId: user.id,
      role: inv.role,
      joinedAt: new Date().toISOString(),
      lastReadSeq: room.seq,
    });
    inv.uses += 1;
    const sysMsg = appendMessage(room, {
      kind: "system",
      text: `${user.nickname} 加入了房间`,
      author: userRef(user.id),
      event: "member.joined",
      data: { user: userRef(user.id), invitedBy: userRef(inv.createdBy), role: inv.role },
    });
    broadcast(room.id, "message", sysMsg, sysMsg.rev);
    const cookie = makeSessionCookie(user.id);
    return sendJson(
      res,
      201,
      { roomId: room.id, me: serializeMe(user) },
      { "Set-Cookie": cookie },
    );
  }

  // ===== Authenticated routes =====
  const user = getSessionUser(req);
  if (!user) {
    return sendError(res, 401, "unauthenticated", "未登录或会话已过期，请重新登录。");
  }

  if (method === "GET" && pathname === "/api/me") {
    return sendJson(res, 200, { me: serializeMe(user) });
  }

  if (pathname === "/api/admin/room-agent" && (method === "GET" || method === "PUT")) {
    if (!user.isAdmin) return sendError(res, 403, "forbidden", "需要管理员权限。");
    if (method === "PUT") {
      const { apiKey, ...settings } = body;
      state.roomAgent = {
        ...state.roomAgent, ...settings, available: true,
        hasApiKey: apiKey === undefined ? state.roomAgent.hasApiKey : Boolean(apiKey),
      };
    }
    return sendJson(res, 200, state.roomAgent);
  }

  if (method === "PATCH" && pathname === "/api/me") {
    const nick = normalizeNick(body.nickname);
    const key = nickKey(nick);
    if (!nick || nick.length > 20 || nick.includes("@")) {
      return sendError(res, 400, "invalid_input", "昵称格式不对。");
    }
    if (RESERVED_NICKNAMES.has(key)) {
      return sendError(res, 400, "nickname_reserved", "这个昵称不能使用。");
    }
    const conflict = Array.from(state.users.values()).find(
      (u) => u.nicknameKey === key && u.id !== user.id,
    );
    if (conflict) {
      return sendError(res, 409, "nickname_taken", "这个昵称已经有人用了，换一个吧。");
    }
    user.nickname = nick;
    user.nicknameKey = key;
    return sendJson(res, 200, { me: serializeMe(user) });
  }

  if (method === "PUT" && pathname === "/api/me/password") {
    if (String(body.currentPassword ?? "") !== user.password) {
      return sendError(res, 403, "password_incorrect", "当前密码不对。");
    }
    if (String(body.newPassword ?? "").length < 8) {
      return sendError(res, 400, "invalid_input", "新密码至少 8 位。");
    }
    user.password = String(body.newPassword);
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }

  if (method === "PUT" && pathname === "/api/me/model") {
    if (body.source === "default") {
      user.modelSource = "default";
      return sendJson(res, 200, { me: serializeMe(user) });
    }
    if (body.source === "own") {
      if (process.env.MOCK_DISABLE_USER_GATEWAY === "1") {
        return sendError(res, 403, "user_gateway_disabled", "管理员关闭了自定义网关。");
      }
      if (Object.keys(body).length === 1) {
        if (!user.own) return sendError(res, 422, "model_not_configured", "请先保存个人网关模型。");
        user.modelSource = "own";
        return sendJson(res, 200, { me: serializeMe(user) });
      }
      const baseURL = String(body.baseURL ?? "").trim();
      const chatModel = String(body.chatModel ?? "").trim();
      if (!baseURL.startsWith("https://")) {
        return sendError(res, 400, "gateway_url_invalid", "网关地址必须是 https 公网地址。");
      }
      if (!chatModel) {
        return sendError(res, 400, "invalid_input", "请填写对话模型。");
      }
      const urlChanged = user.own && user.own.baseURL !== baseURL;
      if (urlChanged && user.own?.apiKey && body.apiKey === undefined) {
        return sendError(res, 400, "gateway_key_required", "换了网关地址，需要重新填写密钥。");
      }
      let nextKey = user.own?.apiKey ?? "";
      if (body.apiKey === "") nextKey = "";
      else if (typeof body.apiKey === "string") nextKey = body.apiKey;

      const models = body.models ?? [...new Set([chatModel, ...(urlChanged ? [] : user.own?.models ?? [])])];
      if (!Array.isArray(models) || !models.includes(chatModel) || models.length > 50 ||
          new Set(models).size !== models.length) {
        return sendError(res, 400, "invalid_input", "模型 ID 不能重复，默认模型须在已保存列表里。");
      }
      if (body.activate !== false) user.modelSource = "own";
      user.own = { baseURL, chatModel, apiKey: nextKey, models };
      return sendJson(res, 200, { me: serializeMe(user) });
    }
    return sendError(res, 400, "invalid_input", "无效的模型来源。");
  }

  if (method === "POST" && pathname === "/api/me/model/check") {
    const baseURL = String(body.baseURL ?? "").trim();
    if (!baseURL.startsWith("https://")) {
      return sendError(res, 400, "gateway_url_invalid", "网关地址必须是 https 公网地址。");
    }
    if (baseURL.includes("unreachable")) {
      return sendError(res, 502, "gateway_unreachable", "无法读取网关的模型列表，请检查地址和密钥。");
    }
    return sendJson(res, 200, {
      models: ["studio-chat", "gpt-4.1-mini", "claude-sonnet-4", "gemini-2.5-flash"],
    });
  }

  if (method === "GET" && pathname === "/api/skills") {
    return sendJson(res, 200, { skills: SKILLS });
  }
  if (method === "PUT" && pathname === "/api/me/skills") {
    const { disabled, defaultSkill } = body;
    const known = slug => SKILLS.some(skill => skill.slug === slug);
    if (!Array.isArray(disabled) || disabled.some(slug => !known(slug)) ||
        (defaultSkill !== null && !["auto", "none"].includes(defaultSkill) &&
          (!known(defaultSkill) || disabled.includes(defaultSkill)))) {
      return sendError(res, 400, "invalid_input", "请选择可用的技能，默认技能需要启用。");
    }
    user.skillPreferences = { disabled: [...new Set(disabled)], defaultSkill };
    return sendJson(res, 200, { me: serializeMe(user) });
  }

  // Accept invite (authenticated)
  const inviteAcceptMatch = pathname.match(/^\/api\/invites\/([^/]+)\/accept$/);
  if (method === "POST" && inviteAcceptMatch) {
    const token = decodeURIComponent(inviteAcceptMatch[1]);
    const inv = state.invites.get(token);
    if (!inv) return sendError(res, 404, "invite_invalid", "链接无效。");
    const room = state.rooms.get(inv.roomId);
    if (!room) return sendError(res, 404, "invite_invalid", "链接无效。");
    if (room.members.has(user.id)) {
      return sendJson(res, 200, { roomId: room.id });
    }
    if (inv.revokedAt) return sendError(res, 410, "invite_revoked", "这条邀请链接已被撤销。");
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      return sendError(res, 410, "invite_expired", "这条邀请链接已过期。");
    }
    if (inv.forceFull || room.members.size >= ROOM_MAX_MEMBERS) {
      return sendError(res, 409, "room_full", "房间人数已满。");
    }
    room.members.set(user.id, {
      userId: user.id,
      role: inv.role,
      joinedAt: new Date().toISOString(),
      lastReadSeq: room.seq,
    });
    inv.uses += 1;
    const sysMsg = appendMessage(room, {
      kind: "system",
      text: `${user.nickname} 加入了房间`,
      author: userRef(user.id),
      event: "member.joined",
      data: { user: userRef(user.id), invitedBy: userRef(inv.createdBy), role: inv.role },
    });
    broadcast(room.id, "message", sysMsg, sysMsg.rev);
    return sendJson(res, 200, { roomId: room.id });
  }

  // Rooms collection
  if (method === "GET" && pathname === "/api/rooms") {
    const list = Array.from(state.rooms.values())
      .filter((r) => r.members.has(user.id))
      .map((r) => serializeRoomSummary(r, user.id))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    return sendJson(res, 200, { rooms: list });
  }

  if (method === "POST" && pathname === "/api/rooms") {
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 40) {
      return sendError(res, 400, "invalid_input", "房间名需在 1 到 40 个字之间。");
    }
    const room = createRoomRecord({ name, ownerId: user.id });
    appendMessage(room, {
      kind: "system",
      text: `${user.nickname} 创建了房间`,
      author: userRef(user.id),
      event: "room.created",
      data: { by: userRef(user.id) },
    });
    room.members.get(user.id).lastReadSeq = room.seq;
    return sendJson(res, 201, { room: serializeRoomSummary(room, user.id) });
  }

  // Artifact-scoped routes (/api/artifacts/:aid...)
  const artifactMatch = pathname.match(/^\/api\/artifacts\/([^/]+)(\/.*)?$/);
  if (artifactMatch) {
    const aid = decodeURIComponent(artifactMatch[1]);
    const asub = artifactMatch[2] || "";
    const artifact = state.artifacts.get(aid);
    if (!artifact) return sendError(res, 404, "not_found", "作品不存在。");
    const room = state.rooms.get(artifact.roomId);
    const member = room?.members.get(user.id);
    if (!room || !member) return sendError(res, 403, "not_member", "你已不在这个房间。");

    if (method === "GET" && asub === "") {
      return sendJson(res, 200, serializeArtifactSnapshot(artifact, user.id, member.role));
    }

    if (method === "PATCH" && asub === "") {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只读成员不能改标题。");
      const title = String(body.title ?? "").trim();
      if (!title || title.length > 60) return sendError(res, 400, "invalid_input", "标题需在 1 到 60 个字之间。");
      const head = artifact.versions[artifact.versions.length - 1];
      const v = appendArtifactVersion(artifact, {
        title,
        blocks: head.blocks,
        authorKind: "user",
        author: userRef(user.id),
        origin: "rename",
        message: `把标题改为「${title}」`,
      });
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 更新了「${title}」v${v.n}`,
        author: userRef(user.id),
        event: "artifact.version",
        data: { artifactId: artifact.id, n: v.n, by: userRef(user.id) },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      return sendJson(res, 200, { artifact: serializeArtifactSummary(artifact) });
    }

    if (method === "GET" && asub === "/versions") {
      const before = url.searchParams.get("before") ? Number(url.searchParams.get("before")) : Infinity;
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 20)));
      const list = artifact.versions
        .filter((v) => v.n < before)
        .slice()
        .reverse();
      const slice = list.slice(0, limit).map(versionSummary);
      return sendJson(res, 200, { versions: slice, hasMore: list.length > slice.length });
    }

    const undoMatch = asub.match(/^\/versions\/(\d+)\/undo$/);
    if (method === "POST" && undoMatch) {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只有编辑和房主可以撤回版本。");
      const n = Number(undoMatch[1]);
      if (n <= 1) return sendError(res, 409, "cannot_undo", "第 1 版不能撤回。");
      const targetIdx = artifact.versions.findIndex((v) => v.n === n);
      if (targetIdx < 1) return sendError(res, 404, "not_found", "找不到对应的版本。");
      const target = artifact.versions[targetIdx];
      const parent = artifact.versions[targetIdx - 1];
      const head = artifact.versions[artifact.versions.length - 1];
      const { conflicts, blocks } = merge3Blocks(target.blocks, parent.blocks, head.blocks, body.resolutions || {});
      if (conflicts.length > 0) {
        return sendJson(res, 409, {
          error: { code: "conflict", message: `有 ${conflicts.length} 块和主线的改动冲突` },
          conflicts,
          head: versionSummary(head),
        });
      }
      const msgText =
        target.origin === "auto" ? `撤回 v${n}（AI 自动整理）` : `撤回 v${n}`;
      const v = appendArtifactVersion(artifact, {
        title: head.title,
        blocks,
        authorKind: "user",
        author: userRef(user.id),
        origin: "undo",
        message: msgText,
      });
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 撤回了「${artifact.title}」v${n}（生成 v${v.n}）`,
        author: userRef(user.id),
        event: "artifact.version",
        data: { artifactId: artifact.id, n: v.n, by: userRef(user.id) },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      return sendJson(res, 201, { version: versionSummary(v) });
    }

    const verMatch = asub.match(/^\/versions\/(\d+)$/);
    if (method === "GET" && verMatch) {
      const n = Number(verMatch[1]);
      const v = artifact.versions.find((item) => item.n === n);
      if (!v) return sendError(res, 404, "not_found", "版本不存在。");
      return sendJson(res, 200, { version: v });
    }

    if (method === "GET" && asub === "/diff") {
      const toRef = url.searchParams.get("to") || "head";
      const fromRef = url.searchParams.get("from");
      const resolveRef = (ref) => {
        if (ref === "head") return artifact.versions[artifact.versions.length - 1];
        if (ref === "draft") return artifact.drafts.get(user.id) ?? null;
        if (ref.startsWith("draft:")) return artifact.drafts.get(ref.slice(6)) ?? null;
        if (ref.startsWith("v")) return artifact.versions.find((v) => v.n === Number(ref.slice(1))) ?? null;
        return null;
      };
      const toObj = resolveRef(toRef);
      if (!toObj) return sendError(res, 404, "not_found", "找不到目标版本。");
      let fromVer = null;
      if (fromRef) {
        fromVer = resolveRef(fromRef);
      } else if ("parentId" in toObj) {
        fromVer = toObj.parentId ? artifact.versions.find((v) => v.id === toObj.parentId) ?? null : null;
      } else if ("baseN" in toObj) {
        fromVer = artifact.versions.find((v) => v.n === toObj.baseN) ?? null;
      }
      const { entries, stats } = diffBlocks(fromVer ? fromVer.blocks : [], toObj.blocks);
      return sendJson(res, 200, {
        from: fromVer && "n" in fromVer ? versionSummary(fromVer) : null,
        entries,
        stats,
      });
    }

    if (method === "GET" && asub === "/blame") {
      const head = artifact.versions[artifact.versions.length - 1];
      const blocks = head.blocks.map((block) => {
        for (let i = artifact.versions.length - 1; i >= 0; i--) {
          const cur = artifact.versions[i];
          const prev = i > 0 ? artifact.versions[i - 1] : null;
          const curB = cur.blocks.find((b) => b.id === block.id);
          const prevB = prev ? prev.blocks.find((b) => b.id === block.id) : null;
          if (curB && (!prevB || !sameBlock(curB, prevB))) {
            return { id: block.id, author: cur.author, authorKind: cur.authorKind, n: cur.n, at: cur.createdAt };
          }
        }
        return { id: block.id, author: head.author, authorKind: head.authorKind, n: head.n, at: head.createdAt };
      });
      return sendJson(res, 200, { n: head.n, blocks });
    }

    if (method === "POST" && asub === "/revert") {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只读成员不能回退版本。");
      const n = Number(body.n);
      const target = artifact.versions.find((v) => v.n === n);
      if (!target) return sendError(res, 404, "not_found", "版本不存在。");
      const v = appendArtifactVersion(artifact, {
        title: target.title,
        blocks: target.blocks,
        authorKind: "user",
        author: userRef(user.id),
        origin: "revert",
        revertedFrom: n,
        message: `回到 v${n}`,
      });
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 把「${artifact.title}」回到了 v${n}（v${v.n}）`,
        author: userRef(user.id),
        event: "artifact.reverted",
        data: { artifactId: artifact.id, n: v.n, by: userRef(user.id) },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      return sendJson(res, 201, { version: versionSummary(v) });
    }

    if (method === "PUT" && asub === "/draft") {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只读成员不能编辑草稿。");
      const baseVer = artifact.versions.find((v) => v.id === body.baseVersionId);
      if (!baseVer) return sendError(res, 409, "stale_base", "基线版本无效。");
      const prevDraft = artifact.drafts.get(user.id);
      const blocks = Array.isArray(body.blocks) ? body.blocks : [];
      const { stats } = diffBlocks(baseVer.blocks, blocks);
      const draft = {
        userId: user.id,
        name: user.nickname,
        baseN: baseVer.n,
        baseVersionId: baseVer.id,
        rev: (prevDraft?.rev ?? 0) + 1,
        changed: stats.added + stats.removed + stats.changed,
        title: String(body.title ?? baseVer.title),
        blocks,
        updatedAt: new Date().toISOString(),
      };
      artifact.drafts.set(user.id, draft);
      broadcast(room.id, "draft", {
        artifactId: artifact.id,
        userId: draft.userId,
        rev: draft.rev,
        baseN: draft.baseN,
        changed: draft.changed,
      });
      return sendJson(res, 200, {
        draft: {
          userId: draft.userId,
          name: draft.name,
          baseN: draft.baseN,
          rev: draft.rev,
          changed: draft.changed,
          updatedAt: draft.updatedAt,
        },
      });
    }

    if (method === "DELETE" && asub === "/draft") {
      artifact.drafts.delete(user.id);
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    }

    const draftUserMatch = asub.match(/^\/drafts\/([^/]+)$/);
    if (method === "GET" && draftUserMatch) {
      const targetUid = decodeURIComponent(draftUserMatch[1]);
      const draft = artifact.drafts.get(targetUid);
      if (!draft) return sendError(res, 404, "no_draft", "对方没有草稿。");
      return sendJson(res, 200, { draft });
    }

    if (method === "POST" && asub === "/push") {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只读成员不能推送。");
      const draft = artifact.drafts.get(user.id);
      if (!draft) return sendError(res, 404, "no_draft", "还没有草稿。");
      const head = artifact.versions[artifact.versions.length - 1];
      const baseVer = artifact.versions.find((v) => v.id === draft.baseVersionId) ?? head;
      let nextBlocks = draft.blocks;
      let merged = false;
      if (head.id !== baseVer.id) {
        const resMerge = merge3Blocks(baseVer.blocks, draft.blocks, head.blocks, body.resolutions || {});
        if (resMerge.conflicts.length > 0) {
          return sendJson(res, 409, {
            error: { code: "conflict", message: `有 ${resMerge.conflicts.length} 块和主线的改动冲突` },
            conflicts: resMerge.conflicts,
            head: versionSummary(head),
          });
        }
        nextBlocks = resMerge.blocks;
        merged = true;
      }
      const v = appendArtifactVersion(artifact, {
        title: draft.title,
        blocks: nextBlocks,
        authorKind: "user",
        author: userRef(user.id),
        origin: merged ? "merge" : "push",
        merged,
        message: String(body.message ?? "").trim() || "更新了方案",
      });
      artifact.drafts.delete(user.id);
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 推了「${artifact.title}」v${v.n}${v.message ? `：${v.message}` : ""}`,
        author: userRef(user.id),
        event: "artifact.version",
        data: { artifactId: artifact.id, n: v.n, by: userRef(user.id) },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      return sendJson(res, 201, { version: versionSummary(v), merged });
    }

    if (method === "POST" && asub === "/rebase") {
      if (member.role === "viewer") return sendError(res, 403, "forbidden", "只读成员不能同步主线。");
      const draft = artifact.drafts.get(user.id);
      if (!draft) return sendError(res, 404, "no_draft", "还没有草稿。");
      const head = artifact.versions[artifact.versions.length - 1];
      const baseVer = artifact.versions.find((v) => v.id === draft.baseVersionId) ?? head;
      const resMerge = merge3Blocks(baseVer.blocks, draft.blocks, head.blocks, body.resolutions || {});
      if (resMerge.conflicts.length > 0) {
        return sendJson(res, 409, {
          error: { code: "conflict", message: `有 ${resMerge.conflicts.length} 块和主线的改动冲突` },
          conflicts: resMerge.conflicts,
          head: versionSummary(head),
        });
      }
      const { stats } = diffBlocks(head.blocks, resMerge.blocks);
      const nextDraft = {
        ...draft,
        baseN: head.n,
        baseVersionId: head.id,
        rev: draft.rev + 1,
        blocks: resMerge.blocks,
        changed: stats.added + stats.removed + stats.changed,
        updatedAt: new Date().toISOString(),
      };
      artifact.drafts.set(user.id, nextDraft);
      return sendJson(res, 200, { draft: nextDraft });
    }

    return sendError(res, 404, "not_found", "接口不存在。");
  }

  // Room-scoped routes
  const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)(\/.*)?$/);
  if (!roomMatch) {
    return sendError(res, 404, "not_found", "接口不存在。");
  }

  const roomId = decodeURIComponent(roomMatch[1]);
  const sub = roomMatch[2] || "";
  const room = state.rooms.get(roomId);
  if (!room) {
    return sendError(res, 404, "not_found", "房间不存在。");
  }
  const member = room.members.get(user.id);
  if (!member) {
    return sendError(res, 403, "not_member", "你已不在这个房间。");
  }

  // SSE stream
  if (method === "GET" && sub === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      Connection: "keep-alive",
    });
    res.write("retry: 3000\n\n");

    const lastEventHeader = req.headers["last-event-id"];
    const afterParam = url.searchParams.get("after");
    const after = Number(lastEventHeader ?? afterParam ?? 0) || 0;

    const missed = room.messages.filter((m) => m.rev > after).sort((a, b) => a.rev - b.rev);
    if (missed.length > 500) {
      res.write(`event: reset\ndata: ${JSON.stringify({ reason: "too_far_behind" })}\n\n`);
      return res.end();
    }
    for (const m of missed) {
      res.write(`id: ${m.rev}\nevent: message\ndata: ${JSON.stringify(m)}\n\n`);
    }
    for (const m of room.messages) {
      if (m.kind === "ai" && m.status === "streaming") {
        res.write(`event: snapshot\ndata: ${JSON.stringify({ id: m.id, text: m.text })}\n\n`);
      }
    }

    if (!state.sseClients.has(room.id)) {
      state.sseClients.set(room.id, new Set());
    }
    const entry = { res, userId: user.id };
    state.sseClients.get(room.id).add(entry);

    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(heartbeat);
      }
    }, 20_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      state.sseClients.get(room.id)?.delete(entry);
    });
    return;
  }

  // GET room snapshot
  if (method === "GET" && sub === "") {
    const total = room.messages.length;
    const recent = room.messages.slice(-50);
    return sendJson(res, 200, {
      room: { id: room.id, name: room.name, ownerId: room.ownerId, createdAt: room.createdAt },
      role: member.role,
      members: serializeMembers(room),
      messages: recent,
      hasMore: total > recent.length,
      rev: room.seq,
      auto: serializeAuto(room),
    });
  }

  // Rename room / update autoOrganize
  if (method === "PATCH" && sub === "") {
    if (member.role !== "owner") {
      return sendError(res, 403, "forbidden", "只有房主可以修改房间设置。");
    }
    if (typeof body.autoOrganize === "boolean") {
      if (room.auto.status === "unavailable") {
        return sendError(res, 422, "default_model_unavailable", "管理员还没有配置默认模型。");
      }
      room.auto.enabled = body.autoOrganize;
      if (!body.autoOrganize) {
        cancelAutoJob(room, true);
      }
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} ${body.autoOrganize ? "打开了自动整理" : "关闭了自动整理"}`,
        author: userRef(user.id),
        event: "room.auto_organize",
        data: { by: userRef(user.id), autoOrganize: body.autoOrganize },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      broadcast(room.id, "auto", serializeAuto(room));
      return sendJson(res, 200, {
        room: { id: room.id, name: room.name, ownerId: room.ownerId, createdAt: room.createdAt },
        auto: serializeAuto(room),
      });
    }
    const name = String(body.name ?? "").trim();
    if (!name || name.length > 40) {
      return sendError(res, 400, "invalid_input", "房间名需在 1 到 40 个字之间。");
    }
    room.name = name;
    const sysMsg = appendMessage(room, {
      kind: "system",
      text: `${user.nickname} 把房间名改为「${name}」`,
      author: userRef(user.id),
      event: "room.renamed",
      data: { by: userRef(user.id), name },
    });
    broadcast(room.id, "message", sysMsg, sysMsg.rev);
    return sendJson(res, 200, {
      room: { id: room.id, name: room.name, ownerId: room.ownerId, createdAt: room.createdAt },
    });
  }

  // Room artifacts list & create
  if (method === "GET" && sub === "/artifacts") {
    const list = Array.from(state.artifacts.values())
      .filter((a) => a.roomId === room.id)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(serializeArtifactSummary);
    return sendJson(res, 200, { artifacts: list });
  }

  if (method === "POST" && sub === "/artifacts") {
    if (member.role === "viewer") {
      return sendError(res, 403, "forbidden", "只读成员不能新建作品。");
    }
    const title = String(body.title ?? "").trim();
    if (!title || title.length > 60) {
      return sendError(res, 400, "invalid_input", "标题需在 1 到 60 个字之间。");
    }
    const { artifact } = createArtifactRecord({
      roomId: room.id,
      title,
      createdBy: userRef(user.id),
      origin: "create",
      message: "新建作品",
      blocks: [{ id: "blkInit1", type: "heading", text: `# ${title}` }],
    });
    const sysMsg = appendMessage(room, {
      kind: "system",
      text: `${user.nickname} 新建了「${title}」`,
      author: userRef(user.id),
      event: "artifact.created",
      data: { artifact: serializeArtifactSummary(artifact), by: userRef(user.id) },
    });
    broadcast(room.id, "message", sysMsg, sysMsg.rev);
    return sendJson(res, 201, { artifact: serializeArtifactSummary(artifact), proposal: null });
  }

  if (method === "POST" && sub === "/presence") {
    const aid = body.artifactId;
    if (typeof aid === "string") {
      const artifact = state.artifacts.get(aid);
      if (artifact && artifact.roomId === room.id) {
        const entry = {
          userId: user.id,
          name: user.nickname,
          artifactId: aid,
          view: body.view || "head",
          blockId: body.blockId ?? null,
          activity: body.activity || "viewing",
          at: new Date().toISOString(),
        };
        artifact.presence.set(user.id, entry);
        broadcast(room.id, "presence", entry);
      }
    }
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }

  // Paginated older messages
  if (method === "GET" && sub === "/messages") {
    const before = Number(url.searchParams.get("before") || Number.MAX_SAFE_INTEGER);
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
    const older = room.messages.filter((m) => m.seq < before);
    const slice = older.slice(-limit);
    return sendJson(res, 200, {
      messages: slice,
      hasMore: older.length > slice.length,
    });
  }

  // Post message
  if (method === "POST" && sub === "/messages") {
    if (member.role === "viewer") {
      return sendError(res, 403, "forbidden", "只读成员不能发言。");
    }
    const clientId = String(body.clientId ?? "");
    const text = String(body.text ?? "").trim();
    const askAi = Boolean(body.askAi);
    const skill = askAi ? String(body.skill ?? user.skillPreferences.defaultSkill ?? "auto") : null;

    if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientId)) {
      return sendError(res, 400, "invalid_input", "clientId 格式无效。");
    }
    if (!text || text.length > 4000) {
      return sendError(res, 400, "invalid_input", "消息长度需在 1 到 4000 个字之间。");
    }

    const dup = room.messages.find(
      (m) => m.kind === "user" && m.author?.id === user.id && m.clientId === clientId,
    );
    if (dup) {
      return sendJson(res, 200, { message: dup, aiMessage: null });
    }

    if (askAi) {
      if (user.skillPreferences.disabled.includes(skill)) {
        return sendError(res, 400, "invalid_input", "该技能已停用，请在设置中启用。");
      }
      if (state.activeAi.has(room.id)) {
        return sendError(res, 409, "ai_busy", "AI 还在回复上一条，等它结束再问。");
      }
      if (text.includes("[capacity]")) {
        return sendError(res, 503, "ai_capacity", "现在用 AI 的人太多，稍后再试。");
      }
      if (text.includes("[global-quota]")) {
        return sendError(res, 429, "quota_exceeded_global", "今天全站的默认额度用完了，明天恢复。");
      }
      if (user.modelSource === "own") {
        if (!user.own?.baseURL || !user.own?.chatModel) {
          return sendError(res, 422, "model_not_configured", "你的网关还没设置完整。");
        }
      } else {
        if (process.env.MOCK_DEFAULT_UNAVAILABLE === "1") {
          return sendError(res, 422, "default_model_unavailable", "管理员还没有配置默认模型。");
        }
        if (user.usedQuota >= DAILY_LIMIT) {
          return sendError(
            res,
            429,
            "quota_exceeded",
            `今天的默认额度用完了（${user.usedQuota}/${DAILY_LIMIT}）。`,
          );
        }
      }
    }

    const userMsg = appendMessage(room, {
      kind: "user",
      text,
      author: userRef(user.id),
      clientId,
      askAi,
      skill,
    });
    member.lastReadSeq = Math.max(member.lastReadSeq, userMsg.seq);
    broadcast(room.id, "message", userMsg, userMsg.rev);

    let aiMsg = null;
    if (askAi) {
      if (user.modelSource === "default") {
        user.usedQuota += 1;
      }
      aiMsg = appendMessage(room, {
        kind: "ai",
        text: "",
        author: userRef(user.id),
        skill,
        replyTo: userMsg.id,
        status: "streaming",
      });
      broadcast(room.id, "message", aiMsg, aiMsg.rev);
      startSimulatedAi(room, aiMsg, text);
    } else {
      enqueueAutoMessage(room, userMsg, user);
    }

    return sendJson(res, 201, { message: userMsg, aiMessage: aiMsg });
  }

  // Mark read
  if (method === "POST" && sub === "/read") {
    const seq = Number(body.seq || 0);
    if (seq > member.lastReadSeq) {
      member.lastReadSeq = seq;
    }
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }

  // Stop AI
  const stopMatch = sub.match(/^\/ai\/([^/]+)\/stop$/);
  if (method === "POST" && stopMatch) {
    const msgId = decodeURIComponent(stopMatch[1]);
    const aiMsg = room.messages.find((m) => m.id === msgId && m.kind === "ai");
    if (!aiMsg || aiMsg.status !== "streaming") {
      return sendError(res, 409, "not_streaming", "这条回复已经结束。");
    }
    if (member.role !== "owner" && aiMsg.author?.id !== user.id) {
      return sendError(res, 403, "forbidden", "只有提问人或房主可以停止回复。");
    }
    const job = state.activeAi.get(room.id);
    if (job && job.messageId === msgId) {
      job.aborted = true;
      job.stoppedBy = userRef(user.id);
    }
    return sendJson(res, 202, {});
  }

  // Retry AI
  const retryMatch = sub.match(/^\/ai\/([^/]+)\/retry$/);
  if (method === "POST" && retryMatch) {
    const msgId = decodeURIComponent(retryMatch[1]);
    const prevAi = room.messages.find((m) => m.id === msgId && m.kind === "ai");
    if (!prevAi || (prevAi.status !== "failed" && prevAi.status !== "stopped")) {
      return sendError(res, 409, "cannot_retry", "这条回复不能重试。");
    }
    if (member.role !== "owner" && prevAi.author?.id !== user.id) {
      return sendError(res, 403, "forbidden", "只有提问人或房主可以重试。");
    }
    if (state.activeAi.has(room.id)) {
      return sendError(res, 409, "ai_busy", "AI 还在回复上一条，等它结束再问。");
    }
    if (user.modelSource === "default") {
      if (user.usedQuota >= DAILY_LIMIT) {
        return sendError(
          res,
          429,
          "quota_exceeded",
          `今天的默认额度用完了（${user.usedQuota}/${DAILY_LIMIT}）。`,
        );
      }
      user.usedQuota += 1;
    }
    const triggerMsg = room.messages.find((m) => m.id === prevAi.replyTo);
    const cleanPrompt = (triggerMsg?.text || "重新整理讨论内容").replace("[fail-ai]", "");
    const aiMsg = appendMessage(room, {
      kind: "ai",
      text: "",
      author: userRef(user.id),
      skill: prevAi.skill,
      replyTo: prevAi.replyTo,
      status: "streaming",
    });
    broadcast(room.id, "message", aiMsg, aiMsg.rev);
    startSimulatedAi(room, aiMsg, cleanPrompt);
    return sendJson(res, 201, { aiMessage: aiMsg });
  }

  // Member role change / remove / leave
  const memberMatch = sub.match(/^\/members\/([^/]+)$/);
  if (memberMatch) {
    const targetId = decodeURIComponent(memberMatch[1]);
    const targetMember = room.members.get(targetId);
    if (!targetMember) {
      return sendError(res, 404, "not_found", "成员不存在。");
    }

    if (method === "PATCH") {
      if (member.role !== "owner" || targetId === user.id || targetMember.role === "owner") {
        return sendError(res, 403, "forbidden", "只有房主可以修改其他成员的角色。");
      }
      if (body.role !== "editor" && body.role !== "viewer") {
        return sendError(res, 400, "invalid_input", "角色只能是编辑或只读。");
      }
      targetMember.role = body.role;
      const targetUser = state.users.get(targetId);
      const roleText = body.role === "viewer" ? "只读" : "编辑";
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 把 ${targetUser?.nickname ?? "成员"} 设为${roleText}`,
        author: userRef(user.id),
        event: "member.role_changed",
        data: { user: userRef(targetId), by: userRef(user.id), role: body.role },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      return sendJson(res, 200, {
        member: {
          id: targetId,
          name: targetUser?.nickname ?? "成员",
          role: targetMember.role,
          joinedAt: targetMember.joinedAt,
        },
      });
    }

    if (method === "DELETE") {
      const isSelf = targetId === user.id;
      if (isSelf) {
        if (member.role === "owner") {
          return sendError(res, 409, "owner_cannot_leave", "房主不能离开房间。");
        }
        room.members.delete(user.id);
        const sysMsg = appendMessage(room, {
          kind: "system",
          text: `${user.nickname} 离开了房间`,
          author: userRef(user.id),
          event: "member.left",
          data: { user: userRef(user.id) },
        });
        broadcast(room.id, "message", sysMsg, sysMsg.rev);
        kickUserFromRoom(room.id, user.id, "left");
        res.writeHead(204, { "Cache-Control": "no-store" });
        return res.end();
      }
      if (member.role !== "owner") {
        return sendError(res, 403, "forbidden", "只有房主可以移除成员。");
      }
      const targetUser = state.users.get(targetId);
      room.members.delete(targetId);
      const sysMsg = appendMessage(room, {
        kind: "system",
        text: `${user.nickname} 移除了 ${targetUser?.nickname ?? "成员"}`,
        author: userRef(user.id),
        event: "member.removed",
        data: { user: userRef(targetId), by: userRef(user.id) },
      });
      broadcast(room.id, "message", sysMsg, sysMsg.rev);
      kickUserFromRoom(room.id, targetId, "removed");
      res.writeHead(204, { "Cache-Control": "no-store" });
      return res.end();
    }
  }

  // Room invites
  if (method === "GET" && sub === "/invites") {
    if (member.role === "viewer") {
      return sendError(res, 403, "forbidden", "只读成员不能查看邀请链接。");
    }
    const nowMs = Date.now();
    const list = Array.from(state.invites.values())
      .filter(
        (inv) =>
          inv.roomId === room.id &&
          !inv.revokedAt &&
          !inv.forceFull &&
          new Date(inv.expiresAt).getTime() > nowMs &&
          (member.role === "owner" || inv.createdBy === user.id),
      )
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((inv) => ({
        id: inv.id,
        role: inv.role,
        path: `/invite/${inv.token}`,
        createdBy: userRef(inv.createdBy) ?? { id: inv.createdBy, name: "成员" },
        createdAt: inv.createdAt,
        expiresAt: inv.expiresAt,
        uses: inv.uses,
      }));
    return sendJson(res, 200, { invites: list });
  }

  if (method === "POST" && sub === "/invites") {
    if (member.role === "viewer") {
      return sendError(res, 403, "forbidden", "只读成员不能生成邀请。");
    }
    const role = body.role === "viewer" ? "viewer" : "editor";
    const daysMap = { "1d": 1, "7d": 7, "30d": 30 };
    const days = daysMap[body.expiresIn] ?? 7;
    const token = crypto.randomBytes(12).toString("base64url");
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + days * 24 * 3600_000).toISOString();
    const inv = {
      id: uid(),
      token,
      roomId: room.id,
      role,
      createdBy: user.id,
      createdAt: nowIso,
      expiresAt,
      revokedAt: null,
      uses: 0,
    };
    state.invites.set(token, inv);
    return sendJson(res, 201, {
      invite: {
        id: inv.id,
        role: inv.role,
        path: `/invite/${inv.token}`,
        createdBy: userRef(user.id),
        createdAt: inv.createdAt,
        expiresAt: inv.expiresAt,
        uses: inv.uses,
      },
    });
  }

  const revokeInviteMatch = sub.match(/^\/invites\/([^/]+)$/);
  if (method === "DELETE" && revokeInviteMatch) {
    const inviteId = decodeURIComponent(revokeInviteMatch[1]);
    const inv = Array.from(state.invites.values()).find(
      (item) => item.id === inviteId && item.roomId === room.id,
    );
    if (!inv) return sendError(res, 404, "not_found", "邀请不存在。");
    if (member.role !== "owner" && inv.createdBy !== user.id) {
      return sendError(res, 403, "forbidden", "只能撤销自己生成的邀请。");
    }
    inv.revokedAt = new Date().toISOString();
    res.writeHead(204, { "Cache-Control": "no-store" });
    return res.end();
  }

  return sendError(res, 404, "not_found", "接口不存在。");
});

server.listen(PORT, HOST, () => {
  console.log(`[mock-api] listening on http://${HOST}:${PORT}`);
  if (START_NEEDS_SETUP) {
    console.log(`[mock-api] 首次设置模式已开启，设置码：${SETUP_CODE}`);
  } else {
    console.log(`[mock-api] 已预置示例账号（密码均为 password123）：小林（房主）、阿周（编辑）、美琪（只读）`);
    console.log(`[mock-api] 示例邀请链接：/invite/valid-demo, /invite/expired-demo, /invite/revoked-demo, /invite/full-demo`);
  }
});
