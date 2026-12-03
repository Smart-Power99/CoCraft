# M0 函数迁移表

M1最终补充：M1-01～24/G1通过，[权威验收](../validation/m1-final-gate.md)。后续批次已接入个人assistant-ui与公共归因/滚动输入；新旧generate终态共用execution-metrics白名单元数据，reportedUsage复用当前模型适配器。旧Hosted generate/askAi-only/automatic/operations/auto-summary与Local仍有真实调用方，未删除；无新的执行循环。以下为各阶段迁移记录。

M1-16～18前端增量：useRoom继续接原HTTP/SSE与pending/分支，消息合并抽入message-projection；HostedThreadProjection调用锁定ExternalStoreRuntime，Timeline实际消费投影，原Composer/停止/版本命令保留。Hosted Runtime只在真实Run状态提交后更新data.runStatus与业务rev。Local执行/UI未改。[契约](chat-projection.md) · [验证](../validation/m1-chat-ui.md)

最新已实现：M1-13～15的hosted/harness-runtime组合现有submit/执行/事件/协议组件；ai.post保留业务事务，start按持久占位行选择唯一消费者。observePersonalResponse移入hosted/model-observation供新旧复用；图片builder新增引用组装方式，读取仍复用原imagePart。Hosted标准/开发启动显式开关1接入，Local及其他触发保留。当前迁移清单与差异见[Hosted Runtime](hosted-runtime.md)，下面为原M0建议及各批历史。

来源：`f3e8c63` 的 `server/src/hosted/ai.mjs`。**下列目标均为后续建议，本轮没有移动执行函数或创建空模块。** 保持现有方法签名、HTTP 状态码、消息 DTO、SSE 名称、额度和权限。先完成 M0 契约与 Gate，M1 才迁移普通聊天及最小房间路径。

| 原函数 / 状态 | 建议新归属 | 兼容策略与关键验证 |
| --- | --- | --- |
| `createAi` | Hosted 应用适配器 | 保留入口并显式注入 Runtime；不让核心导入 Hosted DB/routes |
| `postInput`（Zod） | Hosted HTTP 输入 | `clientId/parentId/skill/reasoningEffort/attachments` 不改；actor 仍来自认证 |
| `observePersonalResponse`、`personalChunk` | `harness/models` 模型适配 | 保留 reasoningStarted、refusal/filter、reasoningTokens 观察，避免泄漏原始网关错误 |
| `generationError`、错误常量 | `harness/models` + 应用错误投影 | 外部仍返回当前安全 code/message，内部未来增加 traceId |
| `imagePart` | 领域附件读取 → Context 输入 | 保留大小校验、取消、销毁 stream；存储能力显式注入 |
| `contextHistory` | `harness/context` + 业务 history reader | 保留房间/分支过滤、24k 预算、24/40 条与 3 条/4 图限制，不混私人历史 |
| `automaticSkillOptions`、`skillInstructions` | `harness/skills` | ≤6000 内联；长技能最多两步，第二步禁工具；不升级 SDK、不叠加第二个 loop |
| `preferredSkill` | Hosted 用户偏好 | 默认技能与 disabled 列表继续按账号应用 |
| `verifyReply` | Hosted 授权/模型选择 + 未来 Run admission | 持续在保存输入前检查容量/模型/额度/技能；公开房间使用 roomAgent |
| `reserveReply` | Hosted 消息/额度投影 | 消息占位和 `models.reserve` 同事务，重试不重复输入；不能先推未提交事件 |
| `prompt` | 场景 Context builder | notes/operation/private/public 四分支；保留 source/base 及成员身份，作品采用权留领域层 |
| `generate` | `harness/models` 执行 + core 生命周期 + Hosted 投影 | 先逐段抽取；保留180秒超时、零自动重试、取消优先、partial text、技能步骤、操作 marker 解析和安全错误 |
| `generate` 内 `markOutput/append/appendReasoning/receive/release` | 输出累计/业务投影 | 首正文或思考扣次；公开思考32k截断；操作30k限制；私人不公开思考文本；不丢技能首步正文 |
| `outputOf` | Hosted DTO 投影 | 继续提供 text/reasoning/reasoningMs；未来 parts 与旧 text 并存的规则需另定 |
| `flush` | Hosted SSE 投影 | 80ms 合并、offset、重连快照去重；operation 不推正文 delta |
| `finish` | 事务化终态及 Hosted 消息/额度适配 | finish + settle 同事务、提交后通知；后续 Run CAS 不能只依赖内存 active |
| `start`、`active`、`activeByRoom`、`roomReplyCount`、`failRoomBusy` | 未来 Run Manager + Hosted 配额适配 | 保留全局/房间/私人并发限制；本轮不替换成虚假持久队列 |
| `queueAutomatic`、`cancelAutomatic`、`automatic` | Hosted 房间触发器 | 保留问题判定、冷却和执行前成员检查；不要迁入通用模型内核 |
| `reply`、`requireReplyPermission` | Hosted 领域授权 | 只允许 writer 且 owner/原发起人，不能仅凭 runId 操作 |
| `post` | Hosted 应用命令 | clientId 幂等、附件绑定、提问/占位/审批写入同事务，保留分支 parent 检查 |
| `stop` | Hosted 命令 → Runtime.cancel | 原 `202` 与异步终态保留，不能把 HTTP 断开当 Hosted 的取消 |
| `retry` | Hosted 命令 → 新 Run | 新建 AI 消息、原输入复用，沿用 skill/effort、扣当前操作者次数；保留群聊身份 |
| `selectBranch`、`feedback` | Hosted 个人消息树 | 只对 model_chat 生效，公共历史不可由个人选分支改写；不并入作品 DAG |
| `withLiveText`、`modelSnapshot`、`page`、`branchAfter`、`snapshots` | Hosted 查询/SSE 投影 | 保留私人分支快照、活动正文及旧客户端事件格式 |
| `recover` | Hosted 恢复适配 → 未来 RunRepository | 现有语义是 interrupted 失败+结算，不能改名后宣称 checkpoint 续跑 |
| `close` | 运行时关闭 + 应用生命周期 | 清 timer、abort、等待全部生成、再关 storage/models/db；不丢结算 |

## 必须同时覆盖的调用方

- `hosted/main.mjs` 创建/恢复/关闭；`room-routes.mjs` 发消息、stop/retry/regenerate/select/feedback、历史和订阅。
- `room-content.mjs` 的 operations/notes/approve、工作区发布、采用/取消采用；作品始终经领域授权，不迁入 Harness 核心。
- `models.mjs` 的 select/reserve/markOutput/settle 与 `room-agent.mjs`；`messages.mjs` 的树、当前消息回放及文件绑定。
- `events.mjs`、`web/hosted/src/state/useRoom.ts` 和 `api/client.ts` 是旧协议消费者，本轮不改 UI。
- `local/main.mjs:chat/route` 与 `local/store.mjs` 使用不同状态/协议；Local 生图不是 `ai.mjs` 的函数，不能在迁移表里伪造。
- `auto-summary.mjs` / `auto-patch-editor.mjs` 是另外一条真实模型执行与作品采用链路；M1 首批暂不迁移，但原测试必须一直跑。
- 对应测试包括 `hosted-ai`、`hosted-message`、`hosted-rooms`、`hosted-room-agent`、`hosted-room-content`、`hosted-events`、`hosted-images-ai`、`hosted-auto-summary` 和 `foundation`；完整基线统一 `pnpm test`。

## M0-24～26 增量记录

本批未迁移或替换旧入口。新增`events/reducer.mjs`的createProjection/reduceEvent/replayEvents消费内部已提交事件，旧Room SSE和UI reducer保持原链；新增`core/persistence-policy.mjs`的authorizeRun/persistenceGuard/observeRun只服务Harness内部边界。前批createSQLiteRepositories工厂新增必填授权策略选项，尚无产品调用方；已更新全部测试/子进程夹具。迁移/状态图/备份原函数复用不改签名。[验收与未完成项](../validation/m0-replay-recovery.md)

## M0-27～31 收尾记录

本批只在既有Scope schema补房间引用/水位成对校验，没有迁移旧执行函数。领域/权限事实源见[共创领域契约](co-creation-domain.md)，新增hosted-m0-domain.test.mjs实际消费现有HTTP/SSE和Harness契约。M0最终验收见[Gate报告](../validation/m0-final-gate.md)；后续M1-01～03才抽取模型适配，真实开关切换由M1-15/G1-4验证。

## M1-01～03 实际迁移

connectLiteLLM与createChatModel已原样抽到harness/models/ai-sdk-adapter.mjs，旧文件原名重导出；新增executeStep请求/输出转换并满足ModelExecutor，原Hosted/Local/auto-summary调用点不变。generate、observePersonalResponse、automaticSkillOptions及应用生命周期尚未迁移，不将上表建议误报为已完成。[实现与限制](model-adapter.md)

## M1-04～06 实际迁移

automaticSkillOptions/skillInstructions已移至harness/skills/options，prompt/contextHistory/imagePart移至harness/context/hosted-context并通过createHostedContextBuilder注入原读取器；旧Hosted实际调用已接回，原分支/字符预算/图片与错误关闭逻辑逐段比对一致。RunManager.submit新实现入队，executeSkillLoop复用原技能选项与SDK，不迁移generate/start/finish/recover或Local/auto-summary，不虚报完整Runtime。[本批契约](run-admission-loop.md)

## M1-07～09 实际增量

新core/run-execution消费注入的SDK执行器，处理Run/Step、AbortController、限制和最终Checkpoint；models/errors统一模型错误，原Hosted generationError与stop/finish保持原入口。没有把新服务存在当作这些HTTP业务函数已经迁移，也没有删除原额度结算。[控制与未完成项](run-controls.md)

## M1-10～12 实际增量

新输出缓冲/reader/legacy-adapters接入内部执行消费者和真实协议测试；原Hosted flush/finish、Room events.delta/subscribe、Local pipeUIMessageStreamToResponse调用尚未替换。SQLite commit保留单事件接口并新增受限终态pair，Checkpoint新增streaming；新旧业务入口不双执行。[事件与协议边界](output-events.md)
