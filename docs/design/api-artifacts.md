# CoCraft 接口契约 · C 阶段（作品与版本）

在 [api.md](api.md) 的基础上扩展。通用约定、错误格式、鉴权和来源校验都和 api.md 第 1 节相同。设计说明见 [c-artifacts.md](c-artifacts.md)、[auto-organize.md](auto-organize.md) 和 [auto-live.md](auto-live.md)。

## 1. 数据结构

```ts
type BlockType = "heading" | "paragraph" | "list" | "quote" | "table" | "code";
type Block = { id: string; type: BlockType; text: string };

type ArtifactSummary = {
  id: string; roomId: string; kind: "doc"; title: string;
  head: { id: string; n: number; createdAt: string; author: UserRef | null; authorKind: "user" | "ai" };
  createdBy: UserRef; updatedAt: string;
};

type VersionSummary = {
  id: string; n: number; parentId: string | null; title: string;
  authorKind: "user" | "ai";
  author: UserRef | null;     // 用户版本为提交人，AI 候选为发起人，自动整理为 null
  message: string;
  stats: { added: number; removed: number; changed: number };
  merged: boolean;            // 这个版本是不是合并产生的
  revertedFrom: number | null;
  origin: "push" | "merge" | "revert" | "undo" | "auto" | "create" | "rename";
  sourceMessages: string[];   // auto 版本的普通聊天消息 id，按 seq 排列。其他版本为 []
  createdAt: string;
};
type Version = VersionSummary & { blocks: Block[] };

type DraftSummary = {
  userId: string; name: string; baseN: number; rev: number;
  changed: number;            // 相对基线改动了几块
  updatedAt: string;
};
type Draft = DraftSummary & { baseVersionId: string; title: string; blocks: Block[] };

type Presence = {
  userId: string; name: string; artifactId: string | null;
  view: "head" | "draft" | `draft:${string}` | `version:${number}` | `proposal:${string}`;
  blockId: string | null;
  activity: "viewing" | "editing" | "ai";
  at: string;
};

type Proposal = {
  id: string; artifactId: string; number: number;   // number 是作品内的候选编号，例如 #3
  requestedBy: UserRef; request: string;
  status: "queued" | "working" | "ready" | "adopted" | "discarded" | "failed";
  baseN: number | null;
  summary: string | null;
  stats: { added: number; removed: number; changed: number } | null;
  reasoning: string;
  error: { code: string; message: string } | null;
  adoptedN: number | null; decidedBy: UserRef | null;
  createdAt: string; updatedAt: string;
};

type ConsoleMessage = {
  id: string; role: "user" | "ai"; text: string; reasoning: string;
  status: "streaming" | "done" | "stopped" | "failed" | null;
  edits: { changed: number; added: number; removed: number; summary: string } | null;
  error: { code: string; message: string } | null;
  clientId: string | null; createdAt: string; updatedAt: string;
};

type Conflict = {
  blockId: string;
  kind: "both_changed" | "changed_deleted" | "deleted_changed";
  base: Block | null; mine: Block | null; theirs: Block | null;
};
type Resolution = "mine" | "theirs" | { type: BlockType; text: string };

type DiffEntry = {
  id: string; status: "added" | "removed" | "changed" | "moved" | "same";
  from: Block | null; to: Block | null;
};

type RoomAuto = {
  enabled: boolean;
  status: "idle" | "pending" | "working" | "unavailable" | "limit";
  artifactId: string | null;  // working 时已知的目标作品 id，其余情况为 null
  phase: "waiting" | "reading" | "thinking" | "writing" | null;
  messageIds: string[];       // 待整理或正在整理的普通消息 id，按 seq 排列
  likely: boolean;            // messageIds 中是否有消息满足即时提示规则
  startedAt: string | null;   // working 开始的 ISO 时间
};

type AutoDone = {
  messageIds: string[];
  outcome: "changed" | "no_change" | "failed" | "cancelled";
  artifactId: string | null;
  versionId: string | null;
};

type AutoPreview = {
  artifactId: string | null;
  baseVersionId: string | null;
  title: string;
  blocks: Block[];
  newIds: string[];
  changedIds: string[];
  removedIds: string[];
  typingId: string | null;
};
```

`n` 是版本号，界面上显示为 `v{n}`。

## 2. 新增的错误码

| code | 状态码 | 含义 |
| --- | --- | --- |
| `conflict` | 409 | 推送、同步主线、撤回版本或采纳候选时有冲突需要处理。响应里额外带 `conflicts: Conflict[]` 和 `head: VersionSummary` |
| `cannot_undo` | 409 | 初始版本 v1 无法撤回 |
| `nothing_to_push` | 409 | 草稿和主线完全一样 |
| `no_draft` | 404 | 当前用户在这个作品上没有草稿 |
| `stale_base` | 409 | 保存草稿时，传入的 baseVersionId 不属于这个作品 |
| `block_invalid` | 400 | 块的 id 重复、类型非法、标题块不以 `#` 开头、长度或数量超限 |
| `head_changed` | 409 | 主线指针更新失败，重试 3 次仍未成功。客户端可刷新后再试 |
| `not_implemented` | 501 | 当前服务暂未开放从聊天新建作品 |
| `proposal_not_ready` | 409 | 候选还没有做好，或者已经被处理过 |

冲突响应的示例：

```json
{
  "error": { "code": "conflict", "message": "有 1 块和主线的改动冲突" },
  "conflicts": [ … ],
  "head": { … }
}
```

## 3. 接口

### 房间自动整理

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/rooms/:id` | — | 房间详情增加 `auto: RoomAuto` |
| `PATCH /api/rooms/:id` | `{ name?, autoOrganize?: boolean }`，至少提供一项，仅房主可调用 | `{ room }`。开关变更时产生 `room.auto_organize_changed` 时间线消息和 `auto` 即时事件 |

- `pending` 对应 `phase: "waiting"`，表示等待凑够一批消息或等待房间 AI 空闲。`startedAt` 为 `null`。
- `working` 使用当前批次的 `messageIds` 和 `likely`。期间收到的新消息排入下一批。`reading` 等待模型首段输出，`thinking` 表示模型正在思考，`writing` 表示已收到改动参数或正文。若模型直接输出改动，阶段可以从 `reading` 直接进入 `writing`。
- `idle`、`unavailable` 和 `limit` 的 `phase`、`artifactId`、`startedAt` 均为 `null`，`messageIds` 为 `[]`，`likely` 为 `false`。缺少默认模型时状态为 `unavailable`。当前自然日额度用完时状态为 `limit`，自然日按 `WE_FAMILY_TIMEZONE` 计算。
- `likely` 只供界面判断是否显示整理占位。模型仍会处理通过长度预筛的批次。

| 自动整理配置 | 默认值 | 用途 |
| --- | --- | --- |
| `WE_FAMILY_AUTO_IDLE_MS` | `1500` | 最后一条未整理消息之后的静默时间，单位为毫秒 |
| `WE_FAMILY_AUTO_MAX_WAIT_MS` | `10000` | 第一条未整理消息的最长等待时间，单位为毫秒 |
| `WE_FAMILY_AUTO_DAILY_LIMIT` | `150` | 每个房间每天的整理次数，设为 `0` 时停用 |
| `WE_FAMILY_AUTO_REASONING_EFFORT` | 空 | 可设为 `low`、`medium` 或 `high`，仅自动整理的请求带上 `reasoning_effort` |

### 作品

当前 `source: "chat"` 返回 501 `not_implemented`。作品详情的 `proposals` 返回空数组。

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/rooms/:id/artifacts` | — | `{ artifacts: ArtifactSummary[] }` |
| `POST /api/rooms/:id/artifacts` | `{ title, source: "empty" \| "chat" }` | 201 `{ artifact, proposal: Proposal \| null }`。source 为 chat 时，同时创建一个排队任务"根据最近的聊天整理初稿" |
| `GET /api/artifacts/:aid` | — | `{ artifact, head: Version, myDraft: Draft \| null, drafts: DraftSummary[], proposals: Proposal[], presence: Presence[], role }`。proposals 只包含 queued、working、ready 三种状态，以及最近 10 条已经处理过的 |
| `PATCH /api/artifacts/:aid` | `{ title }` | `{ artifact }`。改标题等于推送一个只改了标题的新版本 |

### 版本

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/artifacts/:aid/versions?before=<n>&limit=<1..100>` | — | `{ versions: VersionSummary[], hasMore }`，从新到旧排列 |
| `GET /api/artifacts/:aid/versions/:n` | — | `{ version: Version }` |
| `GET /api/artifacts/:aid/diff?from=<ref>&to=<ref>` | — | `{ from: VersionSummary \| null, entries: DiffEntry[], stats }` |
| `GET /api/artifacts/:aid/blame` | — | `{ n, blocks: Array<{ id, author: UserRef \| null, authorKind, n, at }> }`，针对主线 |
| `POST /api/artifacts/:aid/revert` | `{ n }` | 201 `{ version: VersionSummary }` |
| `POST /api/artifacts/:aid/versions/:n/undo` | `{ resolutions? }`，编辑或房主可调用 | 201 `{ version: VersionSummary }`；或者 409 `conflict` / `cannot_undo` / `head_changed` |

撤回会在当前主线上反向应用 `v{n}` 相对其父版本的改动。冲突响应中的 `base` 是 `v{n}` 的块，`mine` 是其父版的块，`theirs` 是当前主线的块。客户端可沿用推送的 `resolutions` 格式重试。新版本的 `origin` 为 `undo`，撤回自动整理版本时，`message` 例如 `撤回 v5（AI 自动整理）`。

diff 的 `ref` 可以是以下几种：

| ref | 含义 |
| --- | --- |
| `v12` | 某个版本 |
| `head` | 主线 |
| `draft` | 我的草稿 |
| `draft:<userId>` | 某人的草稿 |
| `proposal:<id>` | 某个候选。当前返回 404 `not_found` |

`from` 不传时，默认取 to 的基线：草稿和候选的基线是它开始时的版本，版本的基线是它的父版本。

### 草稿

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `PUT /api/artifacts/:aid/draft` | `{ baseVersionId, title, blocks: Block[] }` | `{ draft: DraftSummary }`。新块的 id 由**客户端**生成（8 位 base62，用 `crypto.getRandomValues`），服务端校验格式和唯一性 |
| `DELETE /api/artifacts/:aid/draft` | `{}` | 204 |
| `GET /api/artifacts/:aid/drafts/:userId` | — | `{ draft: Draft }`，用于围观（只读） |
| `POST /api/artifacts/:aid/push` | `{ expectedHead, message?, resolutions? }`。自定义说明去掉首尾空白后最多 4,000 个 Unicode 字符 | 201 `{ version: VersionSummary, merged: boolean }`。推送也可能返回 409 `conflict` / `nothing_to_push` / `head_changed` |
| `POST /api/artifacts/:aid/rebase` | `{ resolutions? }` | `{ draft: Draft }`；或者 409 `conflict` |
| `POST /api/artifacts/:aid/merge-ai` | `{ blockId, base, mine, theirs }`（三个 Block，可以为 null） | `{ block: { type, text } }`。由 AI 给出合并后的一块，非流式，超时 60 秒，算一次额度，**不写库** |

当前房间成员访问 `merge-ai`、`console`、`tasks` 和 `proposals` 端点时，返回 404 `not_found`。

### 操作台（只有本人可见）

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/artifacts/:aid/console?before=<iso>&limit=<1..100>` | — | `{ messages: ConsoleMessage[], hasMore }`，从旧到新排列 |
| `POST /api/artifacts/:aid/console` | `{ clientId, text, skill? }` | 201 `{ message, aiMessage }`。用户消息立即返回；AI 在我的草稿上工作（没有草稿就以主线为基线新建），过程通过 `console*` 事件推送，结束后发出一个 `draft` 事件 |
| `POST /api/artifacts/:aid/console/:messageId/stop` | `{}` | 202 `{}`。已经应用到草稿上的编辑保留 |

### 排队与候选

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/artifacts/:aid/tasks` | `{ clientId, text, skill? }` | 201 `{ proposal }`，状态为 queued |
| `GET /api/artifacts/:aid/proposals/:pid` | — | `{ proposal, blocks: Block[] \| null }`。状态为 ready 之后才有 blocks |
| `POST /api/artifacts/:aid/proposals/:pid/adopt` | `{ resolutions? }` | 201 `{ version, merged }`；或者 409 `conflict` / `proposal_not_ready` |
| `POST /api/artifacts/:aid/proposals/:pid/discard` | `{}` | 204 |
| `POST /api/artifacts/:aid/proposals/:pid/stop` | `{}` | 202。只能在 working 状态下调用，任务变为 failed，错误码为 `stopped` |

### 在线状态

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/rooms/:id/presence` | `{ artifactId, view, blockId, activity }` | 204。服务端按用户限流，每秒最多 2 次 |

## 4. SSE 新增事件

继续使用房间的 `GET /api/rooms/:id/events`。

- **新的 system 消息**：仍然通过 `event: message` 推送（带 id 行，可以回放），新的 `event` 字段取值见 c-artifacts.md 第 7 节。客户端看到 `artifact.*` 或 `proposal.*` 类型的 system 消息时，刷新作品数据。

| system 消息的 `event` | `data` | `text` 示例 |
| --- | --- | --- |
| `artifact.auto` | `{ artifactId, versionId, n, summary, stats, messageIds: string[], created: boolean }` | AI 根据聊天更新了「行程方案」v5：明天去上海 |
| `room.auto_organize_changed` | `{ by: UserRef, autoOrganize: boolean }` | 小林 关闭了自动整理 |

`artifact.auto` 的 `messageIds` 与该版的 `sourceMessages` 相同。新建作品时 `created` 为 `true`，此时 `text` 例如 `AI 根据聊天新建了方案「行程方案」`。撤回成功时写入 `artifact.version`，沿用已有的 `data` 格式。

- **新的即时事件**（不带 id 行，不回放）：

| event | data | 发给谁 |
| --- | --- | --- |
| `presence` | `Presence`，或者 `{ userId, activity: "gone" }` | 房间所有人 |
| `auto` | `RoomAuto`，普通消息保存后即时发送，阶段和状态变化时也发送 | 房间所有人 |
| `auto.done` | `AutoDone`，每轮实际发起模型请求的整理结束时发送一次 | 房间所有人 |
| `auto.preview` | `AutoPreview`，`writing` 阶段每 150 毫秒最多发送一帧 | 房间所有人 |
| `draft` | `{ artifactId, userId, rev, baseN, changed }` | 房间所有人 |
| `proposal` | `{ artifactId, proposal: Proposal }` | 房间所有人 |
| `proposal.delta` / `proposal.reasoning` | `{ artifactId, id, text }`，追加文本 | 房间所有人 |
| `console` | `{ artifactId, message: ConsoleMessage }` | 只发给本人 |
| `console.delta` / `console.reasoning` | `{ artifactId, id, text }`，追加文本 | 只发给本人 |

`auto.done` 的 `changed` 结果带有提交的 `artifactId` 和 `versionId`，在 `artifact.auto` 时间线消息之后到达。`no_change` 表示整理结束且主线没有新版本。`failed` 表示重试后仍失败，批次保留到下次整理。`cancelled` 表示本轮被关闭开关或服务停机打断。这三种结果的版本和作品 ID 均为 `null`。

`auto.preview` 的 `blocks` 是基于 `baseVersionId` 得出的完整块列表。新建方案时 `artifactId` 和 `baseVersionId` 均为 `null`。`newIds`、`changedIds`、`removedIds` 对应预览相对基线的新增、修改和删除块。新增块的临时 ID 以 `P` 开头，后跟七位数字。`typingId` 是最后一个操作正在写入的块，若无写入则为 `null`。收到正式版本的 `artifact.auto` 消息或 `auto.done` 后清除预览。

- **连接建立时的快照**：除了 B 阶段的 snapshot，如果有正在进行的操作台回复或候选生成，也各发一次，带上当前的全文：
  - 操作台：`event: console`。
  - 候选：`event: proposal`。

客户端初次进入或重连时通过房间详情获取 `auto`。候选和操作台的 SSE 事件及快照随对应端点开放。

## 5. 客户端要点

- **打开作品**：先调用 `GET /api/artifacts/:aid`；之后靠房间 SSE 的 system 消息和即时事件做增量更新。
- **编辑草稿**：在本地修改块列表，防抖 800 毫秒后用 PUT 保存整份草稿；收到保存响应之前，不再发起下一次保存，最新的改动排在后面。
- **新块的 id**：在客户端生成。
- **推送流程**：
  1. 发起 `push`。
  2. 如果返回 409 `conflict`，进入冲突界面。用户逐块选择「用我的」「用他的」或「让 AI 合并」（调用 merge-ai 拿到合并后的文本，用户确认后作为 `{ type, text }`）。
  3. 带上 resolutions 再推一次。
- **同步主线**：草稿的基线落后于主线时，草稿视图顶部提示"主线已经到 v12 了"，并提供「先合并主线」按钮（调用 rebase）。
