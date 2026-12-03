# M0 现状调用链与数据边界

M2 最终（2026-12-03）：公开 Room 快照增加公开活动 Run、采用版本与独立游标；通过持久索引接续公开消息和输出，成员撤权后结束订阅。G2 六项通过。 [房间接续](shared-room-recovery.md) · [验收](../validation/m2-final-gate.md)

M2 当前（2026-12-03）：个人对话和私人工作区先读持久消息及 Run 快照，再从各 Run 的序号恢复正文。普通个人对话可从旧问题另建分支，公开房间沿现有业务时间线。房间级恢复继续由 M2-23～26 验收。[Run 流与历史契约](run-stream-and-history.md)

M1最终（2026-12-03）：M1-01～24与G1全部通过，[最终证据](../validation/m1-final-gate.md)。Hosted个人/工作区与明确@AI使用同一真实Runtime组合；公共回复始终显示发起者，新旧执行保存最小观测元数据，前端滚动/输入与双会话通过验证。默认0及旧路径边界不变，M2未开始。以下补充为历史时点。

最新补充：M1-16～18已把Hosted个人/工作区的旧HTTP/SSE接入assistant-ui外部状态投影，服务端仍拥有消息、分支和Run写入；状态元数据使用业务rev，不混用Run seq。[前端接入](chat-projection.md)。用户授权的真实qwen3.7-plus三次调用覆盖完成/停止/公共@AI，[M1-20结果](../validation/m1-real-model.md)；G1未验收。

当前补充（2026-12-03）：M1-13～15已在Hosted开关1下接入个人普通聊天和明确@AI，原HTTP/业务消息/额度/SSE保持职责，默认0和未迁移触发仍走旧链路。详见[实际接入与边界](hosted-runtime.md)。以下M0及前批说明保留各自时点。

核验时间：2026-12-02。基线 `f3e8c63`（最新拉取的 `origin/main`），实施分支 `chore/m0-audit-baseline`。本文件是 M0-01～M0-05 的源码事实，迁移建议见 [函数迁移表](function-migration.md)，决策见 [ADR](harness-adr.md)。没有把未来 Runtime 当作现有能力。

M0收尾状态见[最终验收](../validation/m0-final-gate.md)：后续批次已新增独立Harness schemas/状态机/存储/回放模块，尚未接入下列产品执行链。下文“不存在Harness”等描述仅针对原始f3e8c63基线；当前双人领域关系/权限及业务引用见[共创领域契约](co-creation-domain.md)。

## 环境与真实目录

- 隔离副本：`worktrees/cocraft-m0`。原 `repos/CoCraft` 和 `worktrees/cocraft-main` 均有用户未提交修改，未同步或编辑它们。（2026-12-03 注：repos/CoCraft 时名 repos/we-family，其未提交 rooms 改动当日已按用户指示丢弃，main=8b3c52a。）
- 本轮 Node `v26.0.0`，pnpm `11.25.0`；项目声明 Node `>=24.11.0`、`.nvmrc=24`、Docker `node:24-bookworm-slim`。Node 24 的执行验证尚未做。
- `pnpm-lock.yaml` 格式 `9.0`，`pnpm-workspace.yaml` 只有 `server`、`web`，依赖未升级。锁文件安装已通过。

| 实际锁定依赖 | 版本 |
| --- | --- |
| `ai`（前后端） | `7.0.163` |
| `@ai-sdk/openai` / `@ai-sdk/openai-compatible` | `4.0.109` / `3.0.86` |
| `@ai-sdk/provider` / `@ai-sdk/provider-utils` | `4.0.36` / `5.0.75` |
| `@ai-sdk/react` | `4.0.167` |
| `@assistant-ui/react` / `@assistant-ui/ai-sdk` | `0.15.32` / `0.0.16` |
| Zod / React / Vite / TypeScript | `4.6.7` / `19.3.0` / `7.3.6` / `5.9.3` |

现有命令：根目录 `pnpm test` → server 的 `node --test test/*.test.mjs`；`pnpm build` → server esbuild + web `tsc --noEmit`、Local 与 Hosted 两次 Vite 构建；`pnpm dev:hosted` → `server/scripts/dev-hosted.mjs`，直接调用 `startHosted`，默认使用本机假网关；`pnpm macos` 是桌面打包，本轮未执行。没有独立测试 wrapper，继续复用原命令。结果见 [回归基线](../validation/m0-baseline.md)。

| 要核对的模块 | 实际职责 |
| --- | --- |
| `server/src/index.mjs` | `admin` CLI 优先；`COCRAFT_MODE=hosted` 选 Hosted，其余选 Local；旧 `WE_FAMILY_*` 由 `shared/env.mjs` 映射 |
| `server/src/hosted/main.mjs` | storage → skills → DB → auth/models/messages/rooms/events/auto-summary/ai/content/routes；启动时 `ai.recover()`，停机等待任务后关库 |
| `server/src/hosted/ai.mjs` | 聊天、房间助手、工作区、笔记和作品生成的混合应用服务；含 SDK 调用和进程内并发集合 |
| `server/src/hosted/events.mjs` | 房间 SSE、当前消息回放、活动任务快照、注销/移除成员断流 |
| `server/src/hosted/db.mjs` | SQLite schema v1～v10、同步 `BEGIN IMMEDIATE` 事务 |
| `server/src/hosted/models.mjs` | 用户模型配置、技能偏好、网关选择、每日次数预扣/结算；房间模型委托 `room-agent.mjs` |
| `server/src/shared/litellm.mjs` | OpenAI chat/image 适配、模型目录、URL 规范化；Hosted 公共回复另走 `hosted/gateway.mjs:createChatModel` |
| `server/src/shared/skills.mjs` | 启动时读取 `SKILL.md` 元数据和正文，校验目录名、长度、UTF-8；没有动态安装/代码执行 |
| `server/src/local/main.mjs` / `store.mjs` | Local HTTP、聊天、生图与编辑；独立 `workspace.sqlite`，没有多人 Room 服务 |

以上路径均存在。不存在 `server/src/harness/`、统一 Run/EventStore/Checkpoint；清单在根目录 `CoCraft_多人AI共创沙盒_开发清单_v2.md`，不在 `docs/`。

## Hosted：个人聊天与房间公开回复

```mermaid
flowchart TD
  H[web/hosted: RoomPage → useRoom → api/client] --> R[hosted/routes → room-routes: authenticate + requireMember]
  R --> P[ai.post: requireWriter / clientId / parentId]
  P --> T[事务: verifyReply → messages.add → reserveReply + models.reserve]
  T --> S[ai.start → generate → prompt]
  S --> C{场景}
  C -->|个人聊天/工作区/作品| O[connectLiteLLM.chat → streamText]
  C -->|公开房间回复| G[createChatModel → streamText]
  O --> F[内存增量 → finish + settle 事务]
  G --> F
  F --> E[events.message → SSE → useRoom]
```

- 个人对话由 `POST /api/me/chats` 创建 `rooms.private_chat=1`；只有 owner 能读其 Room、历史和事件。普通个人聊天使用 `reply_to` 树、`model_head_id` 和 `model_branch_rev`；工作区虽是私人 Room，却明确排除 `model_chat`，沿用线性历史。
- 公开房间：`askAi` 或 `@CoCraft AI` 显式触发；普通讨论中的问题也可能经 `queueAutomatic` 延迟 2.5 秒触发，执行前重查成员、角色、末条消息和冷却。公开回复采用管理员设置的 `models.roomAgent`，不是发起人的私人网关。
- `prompt` 读当前房间最近讨论、成员和最近作品；个人聊天只读当前分支。公开历史最多 40 条、个人最多 24 条，字符预算 24,000；视觉最多读取最近 3 条中的 4 张图片。思考不进入后续上下文。
- 公共回复可附结构化建议，但不会直接调用作品写工具。`POST /ai-proposals/approve` 由 owner/editor 确认后生成笔记/作品；审批记录位于原消息 `data.approval`，并非持久化的通用审批系统。
- 技能在启动时装入 Map。个人手选单次拼接正文；自动技能总正文 ≤6,000 字符内联，超过时 `load_skill` + SDK 最多两步；账号停用项过滤。房间助手使用管理员启用的技能正文。
- `active/activeByRoom/automatic` 都在内存。全站默认 16、公共房间默认 3（受部署上限 8 约束）、私人对话固定 1。`stop` 只允许原发起人或房主且必须仍有写权限，调用 AbortController；重试新建 AI 消息，原输入不重复。
- 普通回复以约 80ms 合并推送文本；直到 `finish` 才保存正文。服务正常停机会保存当前输出；硬崩溃后 `recover` 只把 streaming 记录标为 interrupted，不续跑，也不能恢复尚未落库的内存正文。

## Workspace、作品版本与双人接续

```mermaid
sequenceDiagram
  participant A as 成员 A
  participant API as Hosted 领域服务
  participant DB as hosted.sqlite
  participant B as 成员 B
  A->>API: POST 房间/workbench
  API->>DB: room_workbenches(roomId,A) → 私人 chatId
  A->>API: 私人 chat/messages → ai.post → streamText
  B->>API: 读取 A 的私人 chat
  API-->>B: 404
  A->>API: POST 房间/works（draftId 或 text）
  API->>DB: publishDraft → publishVersion：新 trigger + version + announcement
  API-->>B: 房间 SSE work.submitted
  A->>API: POST confirmations（versionId）
  API->>DB: record：同 root 替换采用记录 + work.adopted
  B->>API: POST operations（baseId=已采用版本）
  API->>DB: ai.post(purpose=operation) → 新版本
  API-->>A: SSE 完成，原版本仍保留
```

- `/workbench` 按 `(room_id,user_id)` 隔离，是 H5「我的工作区」，不是 Local 桌面的 `workspace.sqlite`。
- 直接生成：`POST /rooms/:id/operations` → `content.serve` 检查 `sourceId/baseId` 同房间、`requireWriter` → `ai.post(purpose='operation')` → `prompt` 装入基线正文 → 新 AI 消息。作品/笔记不推送正文 delta，仅推完成消息。
- 私人草稿发布：`publishDraft` 只读当前用户关联工作区，`draftFingerprint + clientId` 安全重试，事务内产生新版本。直接编辑经 `live-edits.mjs` 按 root 独占，带 revision 的编辑状态仅在内存；publish 后才成版本。
- 作品版本不是独立表：`messages(kind='ai',purpose='operation',status='done')` 为版本，`reply_to` 指生成请求，**请求**的 `data.baseId` 为父版本；递归 SQL 推导 root/版本树。私人对话树和作品版本树语义不同。
- `room_confirmations.work_root` 表示某作品根的当前采用版本，`record` 事务内删旧采用、插新采用、写事件；无 expected-head/CAS 入参，两个授权采用目前可能均成功，最终以最后一次为准。候选正文保留；不能声称冲突检测已通过。
- 手工发布也用 `kind='ai'` 保存，`workAttribution` 仅分 manual/auto，不区分人工编辑者与 AI 执行者。`author_id`、请求、baseId、confirmed_by 可复用，但贡献语义需后续补齐。

## 额外真实链路：AI 自动总结

普通公共消息 `ai.post` → `notifyAuto` → `auto-summary.notify` → idle/maxWait/batch 调度 → `prepare` → `runPatchEditor`（`auto-patch-editor.mjs`，独立 SDK 调用）→ `applyPatch` → `commit` 事务 → 新作品版本、**自动更新采用记录**、推进 `auto_seq`、写 `work.auto` → `auto.preview/auto.done` SSE。有独立房间每日次数，不占聊天并发；失败重试一次，任务进度在内存。

这是现有行为，**并非所有采用都需逐次人工确认**。提交时会检查 auto 开关与游标，若人工版本变化则重应用补丁；这与清单「AI 不拥有采用权」存在产品语义差距。本轮不改动此行为，列入 ADR 和后续领域契约验收，避免重构时遗漏或悄悄改变。

## Local：桌面聊天、生图与图片编辑

`desktop/main.swift` 启动内置 Node + `index.mjs`，设置 `COCRAFT_DESKTOP=1`、本机 token 与数据目录。Local 绑定 `127.0.0.1`，校验 Host/Origin 和 `wf_desktop` cookie。

```text
web/src/Conversation.tsx: useChat + DefaultChatTransport('/api/chat')
 → local/main.mjs: route → chat → settings + store.messages
 → connectLiteLLM.chat → streamText → pipeUIMessageStreamToResponse
 → onEnd(completed) → store.saveMessage → workspace.sqlite

POST /api/threads/:id/images
 → 引用去重、同 thread 校验 → provider.image → generateImage
 → LiteLLM /images/generations 或 /images/edits
 → store.saveImage（BLOB + image_references）→ GET /api/images/:id
```

Local 每 thread 的 `busy` 仅约束聊天；断开 HTTP 触发取消，只有完整完成才保存 assistant 文本，停止不保存部分回复；无 Run 状态、独立取消 API、次数额度或多人身份。技能可手选、关闭或最多两步自动加载。

Hosted `file-routes → storage(local/s3) → files` 只有上传、清理、授权读取与视觉输入，**没有 Hosted 生图 endpoint**。不能用 Hosted 图片上传测试代替 Local 生图回归。

## 数据库、权限和事件审计

Hosted `openDatabase` 自动升级到 `user_version=10`，开启 WAL、foreign_keys、5 秒 busy_timeout。Local `createStore` 是幂等建表，`user_version=0`，没有版本迁移框架。本轮只对临时测试库操作。

| Hosted 表 / 字段组 | 可复用事实 | 缺口 |
| --- | --- | --- |
| `users/sessions` | nickname/password hash/session hash、管理员；个人网关 key 加密、模型列表/推理/技能偏好 | 不能将解密后的 settings 存入未来 Run 快照 |
| `rooms/members/invites` | owner/editor/viewer、私人标志、人数、seq、个人分支头、auto 游标/开关、并发；邀请 token hash+加密 | 无共同目标 revision、业务 Task |
| `messages` | UUID、seq/rev、kind/text/reasoning、reply_to、purpose/data、附件、状态及操作者；唯一 `(room,author,clientId)` | 消息兼任作品/状态/事件；无独立 Run/Step/ToolCall/Checkpoint；无终态 CAS |
| `room_workbenches` | `(room,user)` → 唯一私人 chat | 不能把私人工作区全量投影进公共房间 |
| `room_confirmations` | `(room,message)` 唯一，work_root、confirmed_by、时间 | 同 root 单 head 由应用事务维持，无唯一 root 索引和采用版本 CAS |
| `usage_daily/ai_pending_usage` | 共享网关按配置时区预扣次数；首正文/思考标记，失败无输出返还，重启结算 | 非 token/费用预算；自有网关不扣共享次数；运行内存与额度无统一 Run |
| `files/upload_usage_daily` | storage_key、sha256、宽高、uploader/room/message、状态和上传次数；一张附件只绑定一次 | DB 快照不包含对象文件；S3 需独立备份 |
| `room_agent/auto_usage` | 管理员共享助手设置、加密 key；自动总结按房间独立计费 | 与普通聊天是独立执行路径 |

Local 表为 `settings/threads/messages/images/image_references`：消息是 UIMessage JSON，images 是 BLOB；`settings` 的网关 key 明文保存在本机库，依赖文件访问权限，不能沿用 Hosted 的「加密」描述。消息与图片查询依赖 rowid 顺序，备份/恢复必须保留。

| 操作 | owner | editor | viewer / 非成员 |
| --- | --- | --- | --- |
| 共享历史/事件/已绑定附件/作品 | 允许 | 允许 | viewer 允许；非成员拒绝 |
| 发消息、请求 AI、发版本、采用/取消采用 | 允许 | 允许 | 拒绝 |
| 停止/重试 AI | 所有房间回复 | 仅自己发起且仍可写 | 拒绝 |
| 改角色、移除别人、房间设置、auto 开关 | 允许 | 拒绝 | 拒绝 |
| 离开房间 | 房主不能直接离开 | 可离开，记录保留 | viewer 可离开 |
| 别人的个人聊天/工作区 | 无房主特权 | 拒绝 | 拒绝 |
| 全站助手配置 | 必须全站管理员身份 | 必须全站管理员身份 | 拒绝 |

HTTP 先认证和检查成员，读 body 后写操作再次 `access()`。移除成员调用 `events.kick`，会话失效由发送/心跳检查。**已经开始的生成未逐步重查成员权限，离开后任务可能继续写公共结果**；后续需明确契约并测试，不能把入口鉴权等同运行期授权。

SSE 的 `id` 是消息当前 `rev`（分配自 `rooms.seq`），按 `Last-Event-ID` 或 `after` 查询当前消息行，最多 500 行，过远 reset；每用户最多 6 连接、20 秒心跳、16MiB backlog 断流。delta、snapshot、work-edit、auto 事件没有持久化游标。回放是**当前快照投影**而非不可变事件日志，不能保证补齐每次历史状态变更；私人分支变化用 `chat-branch` 全量快照。公共房间和私人工作区有各自 roomId/seq，未来公共 Run 事件还需独立的可见性和游标设计。

## M1-01～03 增量

从合并后main 5782d98建立feat/m1-model-executor。两个模型工厂已抽到harness/models/ai-sdk-adapter.mjs，原shared/litellm和hosted/gateway重导出同一函数；以上生产入口仍保留原SDK循环、模型选择和HTTP/SSE协议。新增executeStep供ModelExecutor单步消费，没有接入聊天或新增另一套Loop。[模型契约](model-adapter.md) · [验收](../validation/m1-model-adapter.md)

## M1-04～06 增量

hosted/ai的prompt/contextHistory/imagePart与技能选项已分别抽到harness/context/hosted-context和harness/skills/options，旧createAi注入原读取器后继续使用，业务调用链、采用和原SSE不变。新增core/run-manager的submit写真实QUEUED，以及SDK唯一拥有的executeSkillLoop；二者目前由内部测试组合使用，不是新的生产入口或Worker。[契约](run-admission-loop.md) · [验收](../validation/m1-admission-loop.md)

## M1-07～09 增量

新增core/run-execution内部消费者：QUEUED CAS→Run/Step运行→现有SDK循环→Step结论→终态Run与最终正文Checkpoint；取消由同一实例控制器桥接。原HTTP与SSE没有改用此服务，尚无连续增量落库或通用外部工具。限制、每Run授权和安全错误见[控制契约](run-controls.md)，双人内部组合已使用实际服务而非测试手工提交终态。[验收](../validation/m1-controls.md)

## M1-10～12 增量

内部执行器现写message.started、合并message.delta+streaming Checkpoint，并原子提交message.completed/run.completed；失败/取消保留已提交前缀。committed-reader复用Reducer授权回放，legacy-adapters生成旧Hosted frame/真实业务rev和SDK UIMessage chunks/outcome。双人组件测试通过真实业务行和原SSE HTTP回放验证；生产routes与模型执行入口仍未迁移，未创建另一套Loop或Worker。[契约](output-events.md) · [验收](../validation/m1-output-events.md)
