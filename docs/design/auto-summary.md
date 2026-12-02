# AI 总结、取消确认与舞台整版显示（main 版契约）

> 设计：Opus 5.5　后端：GPT-6.2 Sol（max）　前端：Gemini 4 Neon（high）
>
> 背景：feat/h5-rooms 分支做过「自动整理」（聊天里出现能记进方案的信息时，AI 自动把它写进方案，
> 边写边显示，有即时占位、阶段提示、骨架、幽灵纸）。合并进 main 时整套 artifacts/舞台没有进来，
> 这个功能也一起丢了。本文把它按 **main 的作品模型**（作品版本就是 `purpose='operation'` 的消息，
> 版本链靠 `data.baseId`，采用记录在 `room_confirmations`）重新落地，并补上「取消确认/取消采用」。
>
> 参考实现（只读，用 `git show 9922575:<路径>` 查看）：
> - 设计：`docs/design/auto-organize.md`、`docs/design/auto-live.md`
> - 后端：`server/src/hosted/artifacts/auto-organize.mjs`、`patch-editor.mjs`、`blocks.mjs`、`server/scripts/fake-litellm.mjs`
> - 前端：`web/hosted/src/stage/AutoLiveNote.tsx`、`AutoPreviewBlocks.tsx`、`EmptyStage.tsx`、`Stage.tsx`、`stage.css`、
>   `components/MessageBubble.tsx`（整理状态标记）
>
> 界面里统一叫 **「AI 总结」**，不出现 git 术语。

---

## 1. AI 总结（后端：Sol A　前端：Neon A）

### 1.1 行为

- 成员正常聊天即可。普通消息（`kind='user'`、`askAi=false`、`purpose IS NULL`，非个人对话房间）触发。
- 聊天里出现能记进方案的信息（时间、地点、人、分工、预算、决定、待定事项）时，AI 把它写进房间**当前采用**的作品，
  生成一个新版本，并**自动采用**这个新版本（它接着当前采用版往下写）。闲聊、提问、没结论的讨论不改。
- 房间里还没有作品时，模型判断有值得记录的信息就新建一份方案（模型给出标题，如「周末上海行程」），并自动采用。
- 自动生成的版本可以**撤回**：撤回后恢复到之前采用的那一版（之前没有采用版就变成没有采用版），自动版本留在历史里、状态为待采用。
- 房主可以在房间设置里关闭「AI 自动总结」，默认打开。
- 同时采用了多个作品时，选择最近采用的作品。房间没有采用版时，有值得记录的信息会新建作品。
- 关闭会取消当前批次。重新打开后从下一条普通消息开始整理。

### 1.2 调度（照搬 h5 的规则，参数改用 `COCRAFT_` 前缀，旧 `WE_FAMILY_` 也认）

- 房间记录整理位置 `auto_seq`。每轮处理 `seq > auto_seq` 的普通消息，处理完（包括"不改"）推进到这批最大 seq。
  迁移时已有房间的 `auto_seq` 设为当前最大 seq，**不回头总结历史**。
- 防抖，满足任一条就开始：最后一条之后 `COCRAFT_AUTO_IDLE_MS`（默认 1500）内没有新消息；
  第一条未整理消息已等 `COCRAFT_AUTO_MAX_WAIT_MS`（默认 10000）；攒到 `COCRAFT_AUTO_BATCH_SIZE`（默认 6）条。
- 预筛：一批正文去空白后合计不到 4 个字，直接推进 `auto_seq`，不调模型，不发 `auto.done`。
- 每个房间的 AI 总结独立串行，同一时间最多一轮。总结可以和聊天回复同时运行，单独计算次数。
- 用管理员默认模型（房间 AI 的那套配置），不扣个人额度。每房间每天最多 `COCRAFT_AUTO_DAILY_LIMIT`（默认 150）次，
  按 `COCRAFT_TIMEZONE` 自然日。`COCRAFT_AUTO_REASONING_EFFORT` 可选 low/medium/high。
- 出错隔 1.5 秒重试一次（单次最长 75 秒），仍失败就保留批次，等下一条普通消息再试。
- 次数按启动的批次计，批次内重试沿用同一次额度。运行中攒下的消息可在次日额度恢复后继续处理；重启后由下一条普通消息触发。
- 默认模型没配置 → `status='unavailable'`；额度用完 → `status='limit'`。

### 1.3 编辑方式

作品是 Markdown 全文。服务端把它**无损切成块**（标题、段落、列表项/整段列表、表格、引用、代码块……，块之间的空行规则
要能原样拼回），每块带短 id，交给模型；模型**一次**调用 `submit` 交回改动（照搬 h5 `patch-editor.mjs` 的宽容规则）：

```js
submit({ no_change?: string, title?: string, ops?: [{ op: "replace"|"insert"|"delete", id?, after?, text? }], summary?: string })
```

提示词要点照搬 h5 `auto-organize.md` §4（只记录明确出现的信息、已定/提议/分歧要区分、新消息为准、不删别人内容、
按需使用 时间/地点/人员/分工/预算/准备物品/待定 小节、闲聊只填 no_change、不写开场白不用 emoji）。
上下文：作品当前块 + 最近已整理的消息（最多 20 条）作背景 + 本批新消息（标明谁、什么时候说的）。

写入时若期间有人发布/采用了别的版本（目标作品的当前采用版变了）：以人的版本为准，
把 AI 的改动重新应用到同一作品的新采用版上（块 id 找不到的 replace 当 insert，delete 跳过）。整理期间房主或编辑取消了目标作品的采用，或补丁无法应用时，保留批次并发 `auto.done` failed。

### 1.4 写入数据

一轮成功后在一个事务里：

1. 触发消息：`kind='user'`、`purpose='operation'`、`text=<标题>`、作者为房主（`author_id` 不能为空），
   `data = { origin: "auto", baseId: <基于版本 id 或省略>, sourceMessages: [...], summary }`。
2. 版本消息：`kind='ai'`、`purpose='operation'`、`status='done'`、`text=<新 Markdown>`、`reply_to=<触发消息>`。
3. 采用：替换该作品根的 `room_confirmations`（和 `record()` 采用逻辑一致），`confirmed_by` 用房主。
4. 时间线 system 消息：`event='work.auto'`、`reply_to=<版本消息 id>`、
   `text = "CoCraft AI 把 3 条聊天总结进「周末上海行程」：<summary>"`、
   `data = { sourceMessages: [...], previousAdoptedId: <之前采用的版本 id 或 null>, title, summary }`。
   （消息序列化时 `data` 要能到前端；若现有序列化不带 data，请为 `work.auto` 带上 `auto: { sourceMessages, previousAdoptedId, workId, undone }`。）

`work.auto` 消息不触发 AI 总结，也不进普通 AI 回复的上下文（或作为简短 system 行进入，自行判断）。

### 1.5 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/rooms/:id` | 返回里加 `auto: RoomAuto`（非个人对话） |
| PUT | `/api/rooms/:id/auto` | `{ enabled: boolean }`，仅房主；返回 `RoomAuto`；同时广播 `auto` |
| POST | `/api/rooms/:id/auto/undo` | `{ versionId }`，写权限。仅当该自动版本**仍是其作品的当前采用版**时可撤回，否则 `409 conflict`「这一版之后已经有新的改动」。成功：恢复 `previousAdoptedId`（没有就删掉该根的采用记录），写 system 消息 `event='work.auto.undone'`、`reply_to=<versionId>`、text「阿王 撤回了 AI 总结的「标题」」；返回 204 |
| GET | `/api/rooms/:id/stage` | 见第 3 节 |

```ts
type RoomAuto = {
  enabled: boolean;
  status: "idle" | "pending" | "working" | "limit" | "unavailable";
  phase: "waiting" | "reading" | "thinking" | "writing" | null;
  messageIds: string[];      // 这一轮会被总结的普通消息 id（按 seq）；idle 时 []
  likely: boolean;           // messageIds 里有没有像安排的消息（likelyRelevant 规则，见 h5 auto-live.md §1.1）
  startedAt: string | null;  // working 开始时间（ISO）
  workId: string | null;     // 目标作品当前采用版 id；新建方案时 null
};
```

### 1.6 实时事件（SSE，同一条房间事件流，不写时间线、不重放）

- `auto`：`RoomAuto`。状态/阶段变化、每条新普通消息（notify）都广播；SSE 连接建立时也先推一次当前值。`phase` 只在切换时推。
- `auto.preview`（节流 ≤ 每 150ms 一帧，内容不变不发）：

```ts
type AutoPreview = {
  workId: string | null;          // 基于的采用版；新建时 null
  title: string;
  blocks: { id: string; text: string; state: "same" | "new" | "changed" | "removed" }[];
  // 按最终顺序排列；removed 的原块按原位置插回，前端画删除线
  typingId: string | null;        // 正在写的块（前端在末尾放光标）
};
```

  预览块 id 用确定的序号（如 `P0000003`）保证每帧稳定；正式写入无所谓。
- `auto.done`：`{ messageIds: string[]; outcome: "changed" | "no_change" | "failed" | "cancelled"; versionId: string | null; title: string | null; summary: string | null }`。
  `changed` 时 `work.auto` 时间线消息**先于** `auto.done` 发出。

### 1.7 开发假网关

`server/scripts/fake-litellm.mjs` 要能走完整流程：识别 AI 总结请求（比如 system 里的固定标记），先流约 1 秒 reasoning，
再把 `submit` 参数切成 ~6 字一段、40ms 间隔流出；消息含「天气」时返回 no_change；没有作品时带 title 新建。

---

## 2. 取消确认 / 取消采用（后端：Sol B　前端：Neon B）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| DELETE | `/api/rooms/:id/confirmations/:messageId` | 写权限。幂等（本来就没确认 → 204）。 |

- 讨论消息：删除确认记录，写 system 消息 `purpose='notes'`、`event='notes.unconfirmed'`、`reply_to=<消息 id>`、text「阿王 取消了一条结论」。
- 作品版本（取消采用）：删除采用记录，作品进入待采用状态，历史版本保留。写 system 消息 `purpose='operation'`、
  `event='work.unadopted'`、`reply_to=<版本 id>`、text「阿王 取消采用「标题」」。
- `GET /api/rooms/:id/notes` 的 `confirmed[]` 增加 `confirmedBy: string`（昵称）、`confirmedAt: string`（ISO）。
- 操作记录 `operations` 里 `work.unadopted` 显示为 `kind: "unadopt"`，`work.auto` 显示为 `kind: "auto"`，`work.auto.undone` 为 `kind: "undo"`。
- 导出确认事项不受影响（只导出仍有效的记录）。

---

## 3. 舞台整版显示（后端：Sol B　前端：Neon A）

现在 `GET /stage` 把每个版本截成 2400 字的 `preview`，舞台卡片也只显示一截，"采用的版本"看起来不完整。改为：

```ts
type StageWork = {
  id: string; rootId: string; title: string; author: string;   // 自动版本 author 为 "CoCraft AI"
  origin: "auto" | "manual";
  adopted: boolean;
  preview: string;              // 保留，卡片摘要用（去掉首个标题）
  text?: string;                // adopted 为 true 时给**全文**（≤30000 字）
  createdAt: string;
  adoptedAt: string | null; adoptedBy: string | null;
  versionCount: number;         // 同一作品根下的版本数
};
type StageSnapshot = { works: StageWork[]; pending: { id: string; title: string; author: string }[] };
```

- 标题优先取正文首个 `#`/`##`/`###` 标题，缺省时取触发消息文字。预览去掉该标题后最多保留 2400 个字符。
- 舞台最多展示 12 张作品卡片，采用版优先，两组均按版本创建顺序从新到旧。每根展示当前采用版。最新完成版晚于采用版时也展示它，尚未采用的作品展示最新完成版。
- `GET /works/:id` 的 `RoomWork` 增加 `origin`、`author`、`createdAt`、`versions: { id, createdAt, author, origin, adopted }[]`（同根全部版本，新→旧，最多 50）。
- 版本是 AI 总结生成的、且仍是当前采用版时，`RoomWork` 增加 `autoUndo: boolean`（true 表示可以撤回）。

---

## 4. 前端约定（两个 Neon 共用）

- 颜色、字体、纸张沿用 main 的 Looseleaf 令牌（`--ll-*`）。h5 分支的视觉（便签、幽灵纸、骨架、红墨水改动标记）按 main 的令牌重做，不引入 h5 的 `ink/` 换肤。
- 动效都要尊重 `prefers-reduced-motion`。
- 不在界面上出现"提交/分支/合并/commit"等 git 词。

---

## 5. 房间 AI 并发（后端：Sol B　前端：Neon B）

现状：`ai.mjs` 的 `active` 以房间 id 为键，房间里有一条 AI 回复在生成时，别人再问 AI 直接 `409 ai_busy`；
前端 `useRoom` 也只有一个 `streamingAiMessage`。改为：

- rooms 新增 `ai_concurrency`（整数，默认 **3**），房主在房间设置里改，范围 `1 … COCRAFT_ROOM_AI_CONCURRENCY_MAX`（默认 8）。
  个人对话房间固定 1（分支树一次只长一枝）。迁移放在 v10（v9 留给 AI 总结），两个迁移都要幂等，合并时按版本顺序执行。
- 服务端按**回复消息**跟踪任务（`active` 改为 messageId → job，另有 roomId → Set）。同房间进行中的数量达到上限 → `409 ai_busy`，
  文案「房间里已有 N 个 AI 回答在进行，请稍后再试」；全站上限 `COCRAFT_AI_CONCURRENCY` 仍然生效（`503 ai_capacity`），默认值提高到 16。
- 停止、重试、重新生成、切换分支等按消息 id 定位任务，不再"停掉房间里那一个"。重试/重新生成只要求**这条**回复不在生成中。
- 每个回复的上下文照旧截到它自己的触发消息为止；同时进行的另一条回复还没写完，不进上下文。
- AI 总结（第 1 节）**不占**聊天回复的名额，也不被它们阻塞：每个房间单独一条串行通道，同一时间最多一轮总结。
  操作（生成/改版）和聊天笔记仍占聊天名额。
- `GET /api/rooms/:id` 在响应顶层返回 `aiConcurrency: number` 和 `aiConcurrencyMax: number`。个人对话两项均为 1。
  `PATCH /api/rooms/:id` 接受 `{ aiConcurrency }`（仅房主，越界 400），响应带更新后的并发配置。变更后广播带修订号的
  `room.ai_concurrency_changed` 系统消息，其 `data` 包含 `{ by, aiConcurrency }`。
- 前端：`streamingAiMessage` 改为列表；时间线里可以同时有多条 AI 回复在流式输出；输入框只在**本房间进行中的数量达到上限**时
  才禁止 @AI（并提示「AI 正在回答 3/3，稍等一下」），重试/切换分支按钮只看那条消息自己的状态；房主在房间设置里用步进器设置「AI 同时回答数」，
  旁边说明「数字越大越费额度」。
