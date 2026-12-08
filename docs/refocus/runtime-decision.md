# Agent UI 运行时审计

## Phase A 结论

Hosted 已在用 `ExternalStoreRuntime`。继续用它桥接服务端消息，推进到 Composer、Message parts 和状态展示。普通 Web 保留 `useChat` / `useAISDKRuntime`，优先共享 UI primitive 和安全正文渲染。选型按入口和实际传输契约划分，每个入口只保留一条主适配和一份持久事实。Phase C 的同场景对照仍需完成，当前基线为已有两种实现和两组真实本机业务路径。

| 真实入口 | 已执行的适配 | 传输与事实来源 |
| --- | --- | --- |
| Hosted `/chats/:id` | [RoomPage](../../web/hosted/src/pages/RoomPage.tsx) → `Timeline` 私有分支 → [HostedThreadProjection](../../web/hosted/src/components/HostedThreadProjection.tsx) → `ThreadPrimitive.Messages`。同级手写 `Composer` | `useRoom` 管发送、历史、分支、附件与停止。开启态私聊可走 Run API，关闭态走既有 Room messages/AI。 |
| Hosted 房间私人工作区 | [RoomWorkbench](../../web/hosted/src/components/RoomWorkbench.tsx) 通过 workbench 获取私有 chat ID，再用同一 `useRoom(chatId)`、`Timeline` 和 `Composer`；草稿及已选 base 另有持久命令 | 固定 `baseId`、私有 thread 和房间权限由服务端确认。图片另用 `ImageCreation` 的 Run/状态入口，输出存授权资产。分享仅通过现有候选命令。 |
| Hosted `/rooms/:id` | [Timeline](../../web/hosted/src/components/Timeline.tsx) 直接映射公共消息，保留作者与时间分组；`RoomStudio` 投影公开 Run 汇总。 | 房间快照、独立的 Room journal 游标和已授权消息/贡献事件。普通消息、提及、公开创作的命令语义不同。 |
| 普通 Web / macOS | [Conversation](../../web/src/Conversation.tsx) 用 `DefaultChatTransport`、`useChat`、`useAISDKRuntime(...,{joinStrategy:"none"})`，已使用 Thread、Viewport、Message Parts、Composer.Input/Send/Cancel。 | `POST /api/chat` 的 AI SDK UIMessage 流，`/api/threads/:id` 提供重载历史。图片走现有上传/生成接口；Local 无 Hosted Run 审批、房间成员和跨浏览器共享语义。 |

[锁定版本](../../web/package.json) 使用 assistant-ui React 0.15.32、AI SDK 适配 0.0.16、`@ai-sdk/react` 4.0.167、`ai` 7.0.163、React 19.3.0。适配包的已安装 peer 为 `ai ^7.0.101`、React 18/19。服务端的 `ai-sdk-adapter.mjs` 是模型执行适配，和浏览器的 assistant-ui AI SDK Runtime 属于不同位置。外部文档支持外部 store/AI SDK v7 两种组织方式，新增 API 以锁定包导出及类型为准。 [官方 ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store) · [官方 AI SDK v7](https://www.assistant-ui.com/docs/runtimes/ai-sdk/v7)

## 事件、状态与命令

| 现有文件 | 状态来源与边界 | Phase C 处理 |
| --- | --- | --- |
| `web/hosted/src/state/AppContext.tsx` | 启动、会话身份、房间列表、未读、授权开关、模型及技能；角色和范围来自 API。 | 保持账号与站点上下文职责，从这里按已授权范围派生导航，不缓存跨身份 Run。 |
| `state/useRoom.ts`、`message-projection.ts` | Room/私有 chat 快照、本地幂等发送 ID、乐观 Pending、分页、消息版本归并、引用和分支；切会话清订阅。Room `room-event` 含独立游标，旧态仍读 `message`、`delta`、`snapshot` 等。撤权处理 `revoked`，重连和可见性变化对账。 | 复用此 store 及现有客户端命令。归并规则由稳定的服务端 ID、revision、序号判定，adapter 只做投影和回调。 |
| `state/run-stream.ts`、`api/client.ts`、`server/src/hosted/run-routes.mjs` | GET Run 快照含 `lastEventSeq`，独立 `run-event` 读取 `message.delta`、`message.completed`、`run.*`、私人白名单 `tool.*`。去重序号，缺口重拉，终态关闭流，401/403/404 收敛。Server 的 Run 级命令按所属 session 和 scope 授权。 | 保留 `watchRun` 的订阅/终结，解绑 UI 时只关闭订阅。审批和输入继续使用真实审批/输入命令。活动入口按授权 scope 重新读取现有 Run。 |
| `state/chat-projection.ts`、`components/HostedThreadProjection.tsx` | `toAssistantMessage` 投影 text 与消息状态，`onNew` 只接受正文，过滤 adapter 自带乐观占位，现有 Timeline 提供自定义渲染。没有给 adapter 绑定 `onCancel`、编辑/重生成/附件。 | 在同一 Provider 中试接输入及受控附件。先桥接既有 `onSend` 和 outbox，用 Run ID 和作用域决定停止目标；拒绝用组件层本地状态填充服务器尚未确认的数据。 |
| `components/{Composer,RunWaitCard,AiMessageBlock,RunToolProgress,PersonalRunStatus}.tsx` | 自定义 IME、图片选择/粘贴/拖放、上传重试、排队/停止、Run 级审批和输入、旧 Room「确认执行」入口。消息小状态还叠加工具折叠卡、Run 列表和开始/停止控件。 | 每线程留一个发送/停止或当前审批主操作。多 Run 保留逐条取消，失败/未知/待连接/等待审批分别映射，保留公私投影差异。不要把旧 Room 建议确认当作 Run 审批。 |
| `server/src/local/{main,chat-runtime,store}.mjs`、`harness/events/legacy-adapters.mjs` | `HARNESS_ENABLED=1` 在 Local 被拒绝，Local 使用独立默认关闭开关 `COCRAFT_HARNESS_LOCAL_CHAT`。Local 新旧聊天均通过现有 UIMessage 边界，图片仍在 Local 原接口。 | 保留普通 Web 适配，域差异通过回调补充。不能让 Hosted 假设把 Local 流断开与持久 Run 取消混为一类。 |
| `server/src/hosted/{harness-runtime,run-worker,run-views,room-journal,events}.mjs` 和 `server/src/harness/` | Hosted `HARNESS_ENABLED` 与 `COCRAFT_HARNESS_ROOM_OPERATIONS` 分别默认关闭，后者依赖前者。队列 claim/lease/fence、Run 状态与检查点、模型路由、审批/工具白名单与额度均在服务端。图片等通过已存在的服务和同域 Run 接入。 | Phase B～D 无需改执行底座或 schema。公共投影不得引入私人 Run id、工具参数、附件、隐藏推理或正文。 |

现有 `replyState` 对话投影主要映射消息的 queued/generating/stopping/completed/stopped/failed，审批和 reconnect 是独立来源。`SUSPENDED` 还可能是输入、外部等待或审批。以权威 suspension reason 和授权快照识别。失败后只在实际允许时重试，未知外部结果不得自动重放。公开 Run 摘要显示发起人/任务语义，私有信息只进已授权线程。

## M5R-09 对照与回退

1. 在现有 Hosted 私聊的同一模拟服务和相同 fixture 上比较现有渲染、支持的扩展 ExternalStoreRuntime 和 AI SDK adapter。AI SDK 对照仅隔离验证如何消费同一 CoCraft 合法输出，不创建第二套持久 store，不把公开多人 Timeline 当单线程。
2. 对照基准为文字/工具顺序和终态、断线快照与增量、附件失败重试、停止确认、审批/输入及过期、固定基线、多线程独立、离页恢复和服务端请求数。标记两种现有入口已经验证的能力，区分只有 Hosted 支持的业务。
3. 无架构收益时保留现有 Hosted ExternalStoreRuntime，按 Thread/Composer 纵向迁移。重点是让 UI primitive 复用现有 command 和 projector，同时移除迁移过的自定义通用输入。能力受限时保留当下能跑的最小按钮或渲染实现并记录。现阶段没有 AG-UI 互操作需求，未添加依赖或 transport。
4. 每批提交可独立回退 UI 注册与调用方。先在隔离库恢复开关 0/1 再考虑发布。保持 API、存量消息、Run 和作品文件可读取；迁移后以失败、已停止和待确认分别验收，避免用重复请求作恢复。
