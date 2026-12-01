# 自动整理：从聊天里提取信息，自动改方案

> 设计：Opus 5.5　后端：GPT-6.2 Sol　前端：Gemini 4 Neon
> 基于 [c-artifacts.md](c-artifacts.md) 和 [api-artifacts.md](api-artifacts.md) 扩展。即时反馈与预览见 [auto-live.md](auto-live.md)。

## 1. 要做成什么

用户原话："我在聊天框输入「明天去上海」，期待的是自动从聊天提取信息，然后自动改动方案。"

- 成员**正常聊天**，不需要点「问 AI」。
- 聊天里出现能放进方案的信息（时间、地点、人、分工、预算、决定、待定事项）时，AI 自动把它写进舞台上的方案，生成一个新版本。
- 改动的地方在舞台上用**红色**标出，点击可以看原来的内容（沿用工作台已有的做法）。
- 聊天里出现一张卡片：「AI 根据聊天更新了「行程方案」v5：明天去上海」，卡片上有「看改动」和「撤回」两个按钮。
- 闲聊、提问、没有结论的讨论，**不改**方案。
- 房间里还没有作品时，第一次出现能放进方案的信息，就自动新建一份方案。
- 房主可以在房间设置里关掉「自动整理」，默认打开。

## 2. 触发与批处理

- **只看普通消息**：kind 为 user 且 askAi 为 false。问 AI 的消息、AI 的回答、system 消息都不触发。
- 每个房间记录一个整理位置 `auto_seq`，表示整理到了哪条消息。每次整理处理 `seq > auto_seq` 的普通消息，处理完后把 auto_seq 推进到这批消息里最大的 seq，即使结论是"不改"也要推进。
- **防抖**，三个条件满足任意一个就开始整理：
  - 最后一条消息之后 1.5 秒内没有新消息。
  - 第一条未整理的消息已经等了 10 秒。
  - 未整理的消息已经攒到 6 条。
  - 三项阈值可以分别用 `WE_FAMILY_AUTO_IDLE_MS`、`WE_FAMILY_AUTO_MAX_WAIT_MS` 和 `WE_FAMILY_AUTO_BATCH_SIZE` 覆盖。
- **预筛**：一批消息去掉空白后，正文总共不到 4 个字（例如"好""嗯嗯"），就直接推进 auto_seq，不调用模型。
- 并发：和房间里其他 AI 任务共用同一把锁。锁被占用时不报错，等锁释放后再整理。
- 服务重启后：未整理的消息照常在下一次触发时处理，不做任何补跑。
- 模型出错时隔 1.5 秒重试一次（每次最多 75 秒）；仍失败就保留未处理的批次，等下一次普通消息触发再整理。

## 3. 模型和费用

- 使用管理员的**默认模型**，不扣任何个人的额度。
- 每个房间每天最多自动整理 `WE_FAMILY_AUTO_DAILY_LIMIT` 次（默认 150 次），按 `WE_FAMILY_TIMEZONE` 的自然日计算；用完就停止，第二天恢复。
- `WE_FAMILY_AUTO_REASONING_EFFORT` 可设置为 `low`、`medium` 或 `high`，让自动整理请求带上 `reasoning_effort`。默认留空。
- 额度按实际启动的模型任务计次。服务运行时，用完额度后收到的批次会等到次日再处理。额度设为 `0` 时自动整理停止运行。
- 默认模型没有配置时，自动整理不运行，房间的 `auto.status` 为 `unavailable`。
- 模型思考阶段用 `auto.phase` 表示，预览来自模型输出的改动参数。详见 [auto-live.md](auto-live.md)。

## 4. AI 编辑器

### 4.1 自动整理：单请求编辑（`patch-editor.mjs`）

自动整理调用 `runPatchEditor`：模型**一次**调用 `submit` 交回本轮全部改动，服务端一次性应用。返回值和 `runBlockEditor` 相同。

```js
submit({
  no_change?: string,          // 不需要修改时写原因，省略其余字段
  title?: string,              // 新建方案时必填；已有方案只有改名时才填
  ops?: [{ op: "replace" | "insert" | "delete", id?, after?, type?, text? }],
  summary?: string,            // 一句话说明
})
```

- **为什么不用多步工具链**：实测同一条「明天去上海」，多步工具链（建文档 → 插块 → 再插块 → 结束）来回 5 次请求、42 秒；单请求 deepseek-v4.1-flash 约 4 秒、glm-5.3-flash 约 11 秒。
- 没有逐步纠错的机会，所以应用时尽量宽容：
  - `op` 和 `type` 认常见别名（update、add、bullet 等）。
  - `after` 写成 `"null"`、`"root"`、不传等都当作"最前面"；`insert` 可以用 `id` 给新块起临时名，后面的 `insert` 用它当 `after`；同一位置连续插入多块时按顺序排列。
  - 引用不存在的块时：`insert` 追加到末尾；`replace` 当作新增，信息不丢；`delete` 跳过。
  - 标题块只保留第一行，其余拆成下面的段落块。
- 模型没调用工具、直接在正文里写了 JSON 时也认。
- 新块的 id 由服务端用 `newBlockId()` 生成；最后用 `validateBlocks` 整体校验。

### 4.2 多步工具链（`ai-editor.mjs`，留给操作台和排队任务）

```js
runBlockEditor({
  settings,              // 用哪个模型
  snapshot,              // { title, blocks: [{ id, type, text }] }
  system,                // 本次任务的说明
  messages,              // 上下文消息（AI SDK 格式）
  signal,
  allowNoChange: true,
}) → {
  changed,               // 是否有改动
  title,
  blocks,                // 改完后的完整块列表
  summary,               // 一句话说明改了什么
  noChangeReason,        // 没有改动时的原因
}
```

工具：

| 工具 | 作用 |
| --- | --- |
| `replace_block(id, text)` | 改一块 |
| `insert_block(after, type, text)` | 在某一块后面插入；after 为 null 时插到最前面 |
| `delete_block(id)` | 删一块 |
| `set_title(title)` | 改标题 |
| `finish(summary)` | 结束并写一句话说明 |
| `no_change(reason)` | 判断不需要修改 |

- 最多执行 8 步。每次工具调用都立即在工作副本上校验（使用 blocks.mjs 的 validateBlocks），出错时把错误作为工具结果返回给模型。

**自动整理的提示词要点：**

- 你在维护房间「{房间名}」的方案文档「{标题}」。下面是文档当前的块（带 id），以及最近的聊天：先给出已经整理过的消息作为背景（最多 20 条），再给出**新消息**，并标明谁在什么时间说的。
- **只记录聊天里明确出现的信息**，不编造，不推测。
- 按"已定、有人提出、仍有分歧"区分：只有一人提议、还没人同意的，写进「待定」，并注明是谁提的。
- 新消息和文档里的内容冲突时，以**新消息**为准，直接改成新的内容。不要在正文里写"原来是…"，历史版本已经记录了。
- 不删除别人写的内容，除非新消息明确推翻了它。
- 文档保持简洁，按需使用以下小节：时间、地点、人员、分工、预算、准备物品、待定。
- 闲聊、提问、玩笑、没有结论的讨论：只填 `no_change`。
- 去 AI 味：不写开场白，不用 emoji。

## 5. 写入方案

1. **确定目标作品**：房间里 `updated_at` 最新的 doc 作品。如果房间里一个作品都没有，模型判断有值得记录的信息时在 `submit` 里填 `title`（例如"行程方案""野餐计划"），服务端先建空白 v1，再把内容提交为 v2。
   - 自动新建的空白 v1 的 `origin` 为 `create`，其 `authorKind` 为 `ai`、`author` 为 `null`。作品的 `createdBy` 记录房主。聊天内容提交到 v2。
   - 如果整理期间有人手工新建作品，提交时把原计划写入的内容合并到房间最新的作品，优先保留人的标题和块。
2. 开始整理时，记下主线版本 H0。编辑完成后：
   - 如果主线还是 H0：直接提交新版本。
   - 如果主线已经变了（这期间有人推送）：执行 `merge3(base = H0, ours = AI 的结果, theirs = 当前主线)`。冲突一律采用 theirs，**人的改动优先**，丢弃 AI 在冲突块上的修改。
   - 合并丢弃部分 AI 改动时，按实际写入内容生成摘要。主线已有相同内容时，只推进整理游标。
3. 新版本的字段：`author_kind = 'ai'`，`author_id = null`，`origin = 'auto'`，`source_messages` 为这批消息的 id 列表，`message` 为 summary。
4. 往聊天里写一条 system 消息，事件为 `artifact.auto`：

```js
data: { artifactId, versionId, n, summary, stats, messageIds, created: boolean /* 是否同时新建了作品 */ }
text: "AI 根据聊天更新了「行程方案」v5：明天去上海"
// 新建作品时："AI 根据聊天新建了方案「行程方案」"
```

## 6. 撤回某一版（git revert 语义）

`POST /api/artifacts/:aid/versions/:n/undo { resolutions? }`，只有编辑和房主可以调用。

- 计算 `merge3(base = Vn, ours = Vn 的父版本, theirs = 当前主线)`，也就是把这一版的改动从主线上反向撤掉，同时保留它之后其他人的改动。
- 有冲突时返回 409 `conflict`，格式和推送相同；带上 resolutions 再提交一次。
- 成功后生成新版本并返回 201 `{ version: VersionSummary }`。新版本的 `origin` 为 `undo`，`message` 为「撤回 v5」。如果被撤回的是自动整理版本，`message` 为「撤回 v5（AI 自动整理）」。成功后写一条 system 消息 `artifact.version`。
- 这个接口适用于任何版本，不只用于自动整理。
- v1 不能撤回：返回 409 `cannot_undo`。

## 7. 房间设置和状态

- `PATCH /api/rooms/:id { autoOrganize: boolean }`：只有房主可以修改。修改后写一条 system 消息：「小林 关闭了自动整理」或「小林 打开了自动整理」。
  - 房主也可以在同一次请求中传 `name`。响应为 `{ room }`。开关变化时，system 消息的 `event` 为 `room.auto_organize_changed`，`data` 为 `{ by, autoOrganize }`。
  - 关闭时取消当前整理，并从重新打开后的普通消息开始整理。
- `GET /api/rooms/:id` 返回 `auto: RoomAuto`。`artifactId` 在 `working` 且已知目标作品时返回作品 id，其余情况为 `null`。
- 即时 SSE 通过 `auto`、`auto.preview` 和 `auto.done` 向房间成员推送状态、预览和结果。字段见 [api-artifacts.md](api-artifacts.md)。
- 版本数据增加字段：`VersionSummary.origin: "push" | "merge" | "revert" | "undo" | "auto" | "create" | "rename"`，以及 `sourceMessages: string[]`（只有 auto 版本才有值）。

## 8. 数据迁移（user_version 5）

```sql
ALTER TABLE rooms ADD COLUMN auto_organize INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rooms ADD COLUMN auto_seq INTEGER NOT NULL DEFAULT 0;   -- 迁移时设为房间当前的 seq，不回溯整理历史消息
ALTER TABLE versions ADD COLUMN origin TEXT;                         -- 已有的版本按 merged_from、reverted_from 回填
ALTER TABLE versions ADD COLUMN source_messages TEXT;
CREATE TABLE auto_usage (room_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (room_id, day));
```

迁移时无父版本的记录标记为 `create`，有 `reverted_from` 的标记为 `revert`，有 `merged_from` 的标记为 `merge`，其余标记为 `push`。旧数据里的改名和纯标题推送都归为 `push`。迁移后通过改名接口提交的版本标记为 `rename`。

## 9. 前端（Gemini）

- **聊天里的 `artifact.auto` 卡片**：小便签样式，内容为「AI 根据聊天更新了「行程方案」v5：明天去上海」，按钮「看改动」和「撤回」。撤回只有编辑和房主能看到，点了要行内确认，确认后调用 undo；遇到冲突时进入工作台的冲突界面。
- **舞台**：
  - 查看 auto 版本时（包括新版本刚到来时），默认打开「显示改动」，对比它的父版本，用红色标出，点击可以看原来的内容。这个能力已有，需要确认它对版本视图同样生效。
  - 舞台顶部贴一张便签：「这一版是 AI 根据 小林、阿周 的 3 条聊天整理的」，以及「看来源消息」（聊天栏滚动到这几条消息并高亮）和「撤回这一版」。
- **状态**：舞台和聊天按 [auto-live.md](auto-live.md) 展示整理占位、阶段和预览。`auto.status` 为 `limit` 时，在设置里提示「今天的自动整理次数用完了」。
- **设置**：在房间的成员与邀请面板里，加一个房主可以操作的开关「自动整理聊天」，说明文字为「大家聊到的时间、地点、分工等，会被 AI 自动写进方案；改动可以查看和撤回」。默认模型不可用时，开关禁用并说明原因。
- 版本列表：auto 版本加一个印章「自动整理」，undo 版本加「撤回」。

## 10. 测试（后端）

使用假上游的工具调用，覆盖以下场景：

- 防抖的三个条件；问 AI 的消息不触发；预筛直接跳过。
- 模型调用 no_change 时，不生成新版本，但 auto_seq 推进。
- 房间没有作品时，自动新建作品并写入。
- 整理期间有人推送了新版本，冲突时人的改动优先。
- 每天的次数上限；关闭开关后不再整理；默认模型不可用时状态为 unavailable。
- undo：撤回中间某一版，同时保留它之后的改动；冲突时返回 409，带上 resolutions 后成功；v1 不能撤回。
- system 消息和 `auto` 事件的格式。
- 之前的测试全部继续通过。
