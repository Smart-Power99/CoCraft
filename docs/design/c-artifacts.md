# CoCraft C 阶段 · 作品与版本（舞台式共建）

> 设计：Opus 5.5　后端实现：GPT-6.2 Sol　前端实现：Gemini 4 Neon
> 配套文档：[接口契约 api-artifacts.md](api-artifacts.md) · [界面 ui/v3-stage.md](ui/v3-stage.md)
> 前置：B 阶段（[h5-rooms.md](h5-rooms.md)、[api.md](api.md)）已完成，本阶段直接在其上扩展，不改动已有的接口语义。

## 1. 要做成什么

CoCraft 的本意：**参考我的世界的共建、git 的版本控制、直播的布局**。

- **舞台**：房间中间是大家一起看的作品，也就是主线版本。
- **聊天**：右边是聊天，像直播弹幕。版本变化也会以事件的形式插进聊天里。
- **操作台**：下面是我自己的操作台。我可以自己改，也可以私下让 AI 改我的草稿。
- **看得见谁在干什么**：谁正在改哪一块、谁在让 AI 做事、AI 在处理谁的请求，都显示出来。
- **三种改法**：
  1. 自己在草稿里改，改好"推上去"。
  2. 让 AI 改我的草稿，我看过再推。
  3. "排队给 AI"：AI 做出候选版本，大家看过之后采纳。

**本期的默认决定**（以后可以改）：

| 问题 | 默认决定 |
| --- | --- |
| 第一种作品是什么 | **文档**，例如活动方案、计划、纪要。网页作品放到下一期。 |
| 排队给 AI 的结果 | 生成**候选版本**，需要编辑或房主点「采纳」才进入主线。 |
| 隐私 | 我和 AI 在操作台的对话只有自己看得到。**草稿房间里的成员都能看（围观），但不能改**。 |

**本期不做**：

- 多人同时逐字编辑同一块（不做 CRDT）。
- 网页和海报作品。
- 图片块。
- 分享和导出。
- 一个人同时有多份草稿。

## 2. 核心模型：在数据库里按块实现 git

服务器上不运行真正的 git，原因见下表。这里只借用 git 的三个思想：

1. 内容按哈希存储。
2. 版本是不可修改的快照。
3. 版本通过父指针连成历史。

区别在于合并的粒度：git 按"行"合并，我们按"块"合并。

| 为什么不直接用 git | 说明 |
| --- | --- |
| git 按行合并 | 中文的一段话往往就是一行，两人改同一段里的不同句子也会被判为冲突。 |
| AI 需要按块编辑 | AI 要能说"改 b4"，git 里没有稳定的块 id。 |
| 不想维护两份数据 | 权限、事务和 SSE 都已经在 SQLite 里，另开 git 存储等于两份数据。 |

| git | CoCraft | 说明 |
| --- | --- | --- |
| blob | `blocks(hash, type, text)` | 内容按哈希存储，相同内容只存一份 |
| tree | 版本里的块列表 `[{id, hash}]` | 有顺序 |
| commit | `versions` | 不可修改；记录父版本、作者、说明 |
| HEAD / main | `artifacts.head_version_id` | 主线指针 |
| 分支 + 工作区 | `drafts` | 每人每个作品一份，记录基线版本和块列表 |
| PR | `proposals` | AI 排队任务的产出，等待采纳 |

### 2.1 块

```ts
type BlockType = "heading" | "paragraph" | "list" | "quote" | "table" | "code";
type Block = { id: string; type: BlockType; text: string };   // text 是这一块的 Markdown 源码
```

- `id`：块的身份，8 位 base62 随机字符串，在整个作品里唯一。**内容改了 id 也不变**，跨版本保持稳定。
- `hash`：`sha256(type + "\n" + normalizeText(text))` 的十六进制字符串，用来判断内容有没有变。
- 文本规范化：去掉首尾空白，换行统一成 `\n`。
- 限制：

| 项目 | 上限 |
| --- | --- |
| 单块文本 | 8,000 字符 |
| 一个作品的块数 | 400 |
| 作品标题 | 60 字符 |

- 文本和标题长度按 Unicode 码点计算。作品标题去掉首尾空白后长度须为 1–60。
- 规范化后的 `heading` 文本须以 `# `、`## ` 或 `### ` 开头。其余类型按 Markdown 原样存储。服务端只校验 heading 的前缀，不解析完整的 Markdown。
- **把一段 Markdown 切成块**（AI 生成初稿、粘贴导入时使用）：
  - 按空行切分顶层段落。
  - 符合 `heading` 前缀的标题行单独成为一块。
  - 连续的列表项合成一块。
  - 连续的引用行合成一块。
  - 表头、分隔行和连续的表格行组成一块。
  - 代码围栏（三个或更多反引号包起来的部分）作为一块，保留围栏内的空行。未闭合的围栏包含剩余内容。

  这部分写成纯函数 `splitMarkdown(md) → Block[]`，并单独测试。

### 2.2 数据表（迁移到 user_version 4）

迁移编号：思考过程为 2，图片（[images.md](images.md)）为 3，本期为 4。各部分并行开发，合并时由 Opus 保证编号按这个顺序排列。

```sql
artifacts(
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
  kind TEXT NOT NULL DEFAULT 'doc' CHECK (kind IN ('doc')),
  title TEXT NOT NULL,
  head_version_id TEXT,                -- 主线；只在事务里用"比较并交换"的方式修改
  next_n INTEGER NOT NULL DEFAULT 1,   -- 下一个版本号
  next_proposal_n INTEGER NOT NULL DEFAULT 1,  -- 下一个候选编号（#1、#2……）
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
blocks(hash TEXT PRIMARY KEY, type TEXT NOT NULL, text TEXT NOT NULL);
versions(
  id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id),
  n INTEGER NOT NULL,                  -- v1、v2……
  parent_id TEXT REFERENCES versions(id),
  merged_from TEXT,                    -- 合并时记下对方的基线版本 id（仅用于展示）
  reverted_from INTEGER,               -- 回到某一版时，记下那一版的 n
  title TEXT NOT NULL,
  tree TEXT NOT NULL,                  -- JSON：[{ "id": "b4Xk2p9q", "hash": "…" }, …]
  author_kind TEXT NOT NULL CHECK (author_kind IN ('user','ai')),
  author_id TEXT REFERENCES users(id), -- user：推送人；ai：发起请求的人
  message TEXT NOT NULL,               -- 改了什么（一句话）
  stats TEXT NOT NULL,                 -- JSON：{ added, removed, changed }，相对父版本
  created_at TEXT NOT NULL,
  UNIQUE (artifact_id, n)
);
drafts(
  artifact_id TEXT NOT NULL REFERENCES artifacts(id), user_id TEXT NOT NULL REFERENCES users(id),
  base_version_id TEXT NOT NULL REFERENCES versions(id),
  title TEXT NOT NULL, tree TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,      -- 每保存一次加 1，供围观者判断是否需要刷新
  updated_at TEXT NOT NULL,
  PRIMARY KEY (artifact_id, user_id)
);
proposals(
  id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id),
  number INTEGER NOT NULL,             -- 作品内的候选编号
  requested_by TEXT NOT NULL REFERENCES users(id),
  request TEXT NOT NULL,               -- 提的要求
  status TEXT NOT NULL CHECK (status IN ('queued','working','ready','adopted','discarded','failed')),
  base_version_id TEXT REFERENCES versions(id),
  title TEXT, tree TEXT, summary TEXT, -- 状态为 ready 之后才有值
  reasoning TEXT NOT NULL DEFAULT '',
  error_code TEXT, error_message TEXT,
  adopted_version_id TEXT REFERENCES versions(id),
  decided_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
console_messages(                      -- 我和 AI 在操作台的私下对话
  id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','ai')),
  client_id TEXT, text TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '',
  status TEXT CHECK (status IN ('streaming','done','stopped','failed')),
  edits TEXT,                          -- AI 这次应用到草稿上的编辑摘要（JSON）
  error_code TEXT, error_message TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (artifact_id, user_id, client_id)
);
```

索引：`versions(artifact_id, n)`、`proposals(artifact_id, status)`、`console_messages(artifact_id, user_id, created_at)`。

## 3. 操作

所有写操作都在 `BEGIN IMMEDIATE` 事务里完成。

| 操作 | 做法 |
| --- | --- |
| 新建作品 | 生成 v1，没有父版本。来源有两种：**空白**（一个标题块）；或者**从聊天整理**（作品先以空白的 v1 建立，再自动创建一个排队任务"根据最近的聊天整理初稿"，见第 6 节）。 |
| 开始草稿 | 第一次保存草稿时创建，基线是当时的主线。 |
| 保存草稿 | 客户端发送**完整的块列表**和 `baseVersionId`。服务端规范化文本、存入块内容（`INSERT OR IGNORE`）、写入草稿，草稿的 rev 加 1。基线必须是这个作品的某个版本。前端防抖 800 毫秒自动保存。 |
| 推送 | 见 3.1。 |
| 同步主线（rebase） | 把主线的新改动合进我的草稿：base = 草稿的基线，ours = 草稿，theirs = 主线。没有冲突就更新草稿，并把基线改成主线；有冲突就返回冲突，处理方式和推送一样。 |
| 丢弃草稿 | 删除草稿这一行。 |
| 回到某一版 | 新建一个版本：块列表和标题等于旧版本，父版本是当前主线，说明写"回到 v7"。历史只增不改。 |
| 比较版本 | 见 3.3。 |
| 谁写的 | 沿父版本链遍历一次，找到主线上每个块的 hash 最近发生变化或块最近加入主线的版本，取该版本的作者。合并或回到某一版带来的改动归到新版本。结果按版本 id 缓存在内存里，最多缓存 200 份。 |

### 3.1 推送

```
POST push { expectedHead, message?, resolutions? }

1. 读取草稿 D 和主线 H。
2. 如果 D.base == H：快进，tree = D.tree，title = D.title。
   否则：三方合并 merge(base = D.base, ours = D, theirs = H)。
   - 有冲突，并且 resolutions 没有覆盖全部冲突：返回 409 conflict，附上冲突列表和当前主线。
   - 用 resolutions 处理冲突，得到 tree 和 title。
3. 如果 tree 和 title 分别与 H.tree 和 H.title 完全相同：返回 409 nothing_to_push。
4. 新建版本 V（parent = H，n = next_n），然后：
   UPDATE artifacts SET head_version_id = V, next_n = next_n + 1
     WHERE id = ? AND head_version_id = H
   如果影响的行数是 0，说明在读取之后有人抢先推送了：回滚，从第 1 步重试，最多重试 3 次。
5. 删除草稿；写一条 system 消息到房间（见第 7 节）；广播事件。
```

- `expectedHead` 是客户端看到的主线版本 id，只用来判断"合并之前要不要先提示用户"。它不一致时不会直接失败，仍然按第 2 步执行。
- `message` 是可选的。不传时，服务端按改动自动生成。只有标题变化时使用「改了标题」。有块改动时见 3.3。

### 3.2 三方合并（纯函数，重点测试）

```ts
type Snapshot = { title: string; tree: Array<{ id: string; hash: string }> };

merge3({ base, ours, theirs, blockOf, resolutions? })
  → { tree, title, conflicts: Conflict[], newBlocks: Array<{ hash; type; text }> }

type Conflict = {
  blockId: string;
  kind: "both_changed" | "changed_deleted" | "deleted_changed";
  base: Block | null; mine: Block | null; theirs: Block | null;
};
```

**内容规则**：对三方中出现过的每一个 id，令 b、o、t 分别为 base、ours、theirs 里这一块的 hash（不存在时为 null）。

| 情况 | 结果 |
| --- | --- |
| o == t | 采用 o（两边一样，或者两边做了同样的改动）。 |
| o == b | 采用 t（只有对方改了，包括对方删除了这一块）。 |
| t == b | 采用 o（只有我改了，包括我删除了这一块）。 |
| 其他 | 冲突。o 为 null 时 kind 为 `deleted_changed`（我删了，对方改了）；t 为 null 时为 `changed_deleted`（我改了，对方删了）；否则为 `both_changed`。 |

**顺序规则**（简单、确定，不追求完美）：

1. 以 theirs 的顺序为骨架，去掉结果中被删除的块。
2. 分别比较 ours、theirs 与 base 共有块的相对顺序。如果只有 ours 调整了顺序，在骨架中按 ours 的顺序重新排列两边共有的块，保留 theirs 独有块的槽位。
3. 对于结果里要保留但骨架里没有的块（我新增的块，或解决冲突后保留的块），按 ours 的顺序逐个插到它在 ours 中最近的已入结果的前驱块后。如果没有前驱，就放在最前面。

**标题**：和块一样按三方规则处理；两边改得不一样时，采用对方的标题，不算冲突。

**冲突的处理方式**：`resolutions` 的格式为 `{ [blockId]: "mine" | "theirs" | { type, text } }`。

- 传 `{ type, text }`，表示采用一段新内容，通常是"让 AI 合并"的结果。合并函数校验、规范化这段内容，将它和哈希放进 `newBlocks`，由调用方存储。
- 采用的一方如果是"已删除"，这一块就删除。
- 未解决的冲突暂用对方的状态，包括删除。调用方在 `conflicts` 为空且合并后的块数符合上限时保存结果。

### 3.3 比较

```ts
diffTrees({ from, to, blockOf }) → {
  entries: Array<{ id; status: "added" | "removed" | "changed" | "moved" | "same"; from: Block | null; to: Block | null }>,
  stats: { added, removed, changed }
}
```

- `from` 和 `to` 是快照。`from` 为 `null` 时，目标版本的块均为新增。
- 输出按 `to.tree` 的顺序排列。删除块按 `from.tree` 的顺序插到各自的前驱块后面，开头的删除块放在最前面。
- 对两边共有的块 id 求最长公共子序列（LCS）。有多个等长结果时优先匹配目标版本中靠前的块。内容相同且在 LCS 外的块标记为 `moved`，内容发生变化的块标记为 `changed`。统计只包含 `added`、`removed` 和 `changed`。
- 变更说明只涉及块。纯新增、纯删除和纯移动用数量描述。有内容修改或同时增删时，取改动块中的第一个标题块并去掉标题前缀，否则取第一块的前 12 个字。修改和新增用新内容，删除用旧内容。
- 块内的逐字比较由**前端**完成：后端返回两边的全文，前端用一个不超过 80 行的 LCS 或 Myers 实现，中文按字符比较，英文按词比较。

## 4. 权限

| 操作 | 房主 | 编辑 | 只读 |
| --- | --- | --- | --- |
| 看作品、版本、比较、谁写的、围观草稿 | ✓ | ✓ | ✓ |
| 新建作品、改自己的草稿、推送、同步主线、回到某一版 | ✓ | ✓ | ✗ |
| 操作台（私下让 AI 改我的草稿） | ✓ | ✓ | ✗ |
| 排队给 AI | ✓ | ✓ | ✗ |
| 采纳候选 | ✓ | ✓ | ✗ |
| 丢弃候选 | 任意 | 自己提的 | ✗ |

被移出房间后，这个人的草稿保留但不可见；如果之后重新加入，可以继续使用。

## 5. AI 改作品：按块编辑

**不让 AI 重写全文**，而是让它发出按块的编辑指令。这样 AI 没碰过的块 hash 不变，比较结果干净，也很少和别人冲突。

**给 AI 的上下文**：

- 作品标题。
- 当前的块列表，每块前面带上 id，例如 `[b4Xk2p9q] 14:00 南门集合……`。
- 最近 20 条房间聊天，作为背景。
- 本次的要求。

**提供的工具**（使用 AI SDK 的 tool，最多 8 步）：

```
replace_block(id, text)                  改一块
insert_block(after: id | null, type, text) 在某一块后面插入；after 为 null 时插到最前面
delete_block(id)
set_title(title)
finish(summary)                           一句话说明改了什么，例如"把集合时间改到 14:30，并加上日落安排"
```

- 每次工具调用都在服务端的工作副本上立即生效，并立即校验：id 是否存在、长度是否超限。校验失败就把错误作为工具结果返回给模型，让它修正。
- 如果模型在调用 finish 之前就结束了，用最后一段正文的前 60 个字作为 summary。
- 系统提示词沿用 B 阶段的"去 AI 味"要求，另外加上："只改被要求的部分；不要动无关的块；保留成员写的原话"。
- 思考过程沿用 B 阶段的做法，通过 `reasoning` 字段流式推送。

**AI 在三个地方工作**（共用同一套编辑器）：

| 入口 | 改什么 | 谁看得到过程 | 结果 |
| --- | --- | --- | --- |
| 聊天里「问 AI」 | 不改作品，只回答 | 房间所有人 | 沿用 B 阶段 |
| 操作台「让 AI 改我的草稿」 | 我的草稿（没有就以主线为基线新建） | 只有我；别人看到在线状态"小林 正在让 AI 改" | 直接改进我的草稿，由我决定是否推送 |
| 「排队给 AI」 | 以当时的主线为基线的一份副本 | 房间所有人 | 生成候选（proposal），由大家决定是否采纳 |

**并发**：每个房间同一时间只运行一个 AI 任务，三个入口共用这把锁。

- 排队任务遇到 AI 忙碌时，自动排在后面，按先后顺序执行。
- 操作台和聊天遇到 AI 忙碌时，返回 409 `ai_busy`（沿用 B 阶段）。

AI 每次修改作品（操作台或排队任务）都按 B 阶段的方式检查并扣除额度。用谁的模型，就由谁发起请求决定：**操作台**用我的模型；**排队任务**用提要求的人的模型。

## 6. 排队与候选

1. `POST tasks { text }` 创建一个 `queued` 状态的 proposal，同时往聊天里写一条 system 消息「美琪 请 AI：加一个雨天方案」。
2. 每个房间有一个调度器：AI 空闲时，取最早的 queued 任务，状态改为 `working`，以当时的主线为基线运行第 5 节的编辑器。
3. 完成后状态改为 `ready`，记录 tree、title、summary，并往聊天里写一条 system 消息「AI 做好了 美琪 的请求：……（候选 #3）」。失败时状态改为 `failed`，同样写一条 system 消息。
4. **采纳**：把这个 proposal 当作一份基线为 `base_version_id` 的草稿，按 3.1 推送，冲突处理也一样。成功后状态改为 `adopted`，新版本的 `author_kind` 为 `ai`、`author_id` 为提要求的人，说明使用 summary。
5. **丢弃**：状态改为 `discarded`。
6. 服务重启时，`working` 状态的任务改回 `queued`，然后重新调度。

## 7. 实时事件与聊天里的事件

**写入房间时间线的 system 消息**：复用 B 阶段的 messages 和 SSE，可以回放。新增以下 `event` 类型：

| event | data | text 示例 |
| --- | --- | --- |
| `artifact.created` | `{ artifact, by }` | 小林 新建了作品「活动方案」 |
| `artifact.version` | `{ artifactId, versionId, n, message, by, authorKind, stats, merged }` | 阿周 推了 v11：改了集合时间 |
| `artifact.reverted` | `{ artifactId, versionId, n, toN, by }` | 小林 回到了 v7（新版本 v12） |
| `proposal.queued` | `{ artifactId, proposalId, request, by }` | 美琪 请 AI：加一个雨天方案 |
| `proposal.ready` | `{ artifactId, proposalId, summary, stats }` | AI 做好了 美琪 的请求：…… |
| `proposal.failed` | `{ artifactId, proposalId, error }` | AI 没能完成 美琪 的请求：…… |
| `proposal.adopted` | `{ artifactId, proposalId, versionId, n, by }` | 阿周 采纳了候选 #3（v13） |
| `proposal.discarded` | `{ artifactId, proposalId, by }` | 美琪 丢弃了候选 #3 |

**不写库的即时事件**：通过房间的 SSE 推送，不带 id 行，断线重连后不补发，客户端重新拉取即可。

| event | 发给谁 | data |
| --- | --- | --- |
| `presence` | 房间所有人 | `{ userId, artifactId, view, blockId, activity, at }`；activity 的取值为 `viewing`、`editing` 或 `ai` |
| `draft` | 房间所有人 | `{ artifactId, userId, rev, baseN, changed }`；草稿保存后发出，供围观者刷新 |
| `proposal` | 房间所有人 | `{ artifactId, proposal }`；状态变化或生成进度 |
| `console` | **只发给本人的连接** | `{ artifactId, message }`；操作台消息新增或变化 |
| `console.delta` / `console.reasoning` | **只发给本人的连接** | `{ artifactId, id, text }`；追加文本，80 毫秒合并一次 |

**在线状态**：

- 客户端在以下时机调用 `POST presence`：切换视图、开始或结束编辑某一块时；在页面可见期间，每 15 秒再上报一次。
- 服务端在内存中保存 `(roomId, userId) → 状态`，状态更新时广播；45 秒没有更新就广播一次 `activity: "gone"`，然后删除这条记录。
- `GET /api/artifacts/:id` 返回当前的在线状态快照。

## 8. 测试要点

- **`merge` 和 `diff`**：纯函数，表驱动测试，至少覆盖：
  - 快进。
  - 两人改了不同的块。
  - 两人对同一块做了同样的修改。
  - 三种冲突。
  - 一边新增、一边删除。
  - 新增块插入的位置。
  - 调整顺序。
  - 标题。
- **`splitMarkdown`**：标题、段落、列表、表格、代码块、空行。
- **接口**：两人从同一版本开草稿并推送：
  - 改的是不同的块：第二个推送的人自动合并，生成 v3。
  - 改的是同一块：返回 409 和冲突列表；用 resolutions 处理后推送成功。
  - 同时推送：用 `Promise.all` 发起，两个都成功，版本号连续，没有改动丢失。
- **回到某一版**、**谁写的**、**只读成员被拒绝**。
- **AI 编辑器**（用假上游输出工具调用）：
  - 只有被改的块 hash 变化。
  - 非法 id 会被纠正。
  - 操作台的事件只发给本人。
  - 排队任务按顺序执行；采纳后进入主线；重启后 working 状态的任务恢复。
- **在线状态**的广播和过期。
- B 阶段的全部测试继续通过，Mac 版的 foundation 测试不能改。
