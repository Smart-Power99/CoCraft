# M0 执行与存储契约

2026-12-03接入更新：Hosted开关1已组合真实Runtime组件，详见[应用接入](hosted-runtime.md)。新增安全错误interrupted区分停服与用户取消；ModelExecutionOptions.onOutput只通知产出以接原次数账本；核心validateOutput允许应用验证已有结构化结果（公开操作建议），默认仍拒绝空文本。旧协议保留code/message与业务rev，Run/Checkpoint不拥有采用权。下文M0及前批说明保留当时边界。

2026-12-02，M0-08～M0-14，沿用 `f3e8c63` 和 `chore/m0-audit-baseline`。这是可验证的数据与接口边界，尚不是可运行的 Harness。`HARNESS_ENABLED=1` 继续显式拒绝；现有 Hosted/Local 聊天、作品、SSE 和数据库保持原行为。

后续M0-15～19新增的挂起字段、独立实体版本及转换规则见 [状态机说明](harness-state-machine.md)；本页保留接口边界和M0-08～14交付时点的说明。

后续M0-20～23已实现 [SQLite持久化](harness-persistence.md)，并扩展commit的可选实体参数；本页中的未实现列表是早期接口交付时点，不代表最新存储进度。

M0已完成，[最终验收](../validation/m0-final-gate.md)为当前状态。M0-28复用本页RunInput/Scope/Run.actorId定义[业务映射](co-creation-domain.md#run业务引用契约)，并要求roomId/roomContextRevision成对，公共Run仍必须二者齐全；私有工作区可携带父Room引用而保持private。没有另建平行DTO、Task表或生产Runtime。

M1-01～03已实现[模型单步适配](model-adapter.md)：ModelRequest新增可选工具描述，ModelChunk新增私有工具请求与tool-calls结束；ModelExecutor新增可信运行期图片/私有协议/摘要能力。原文未实现列表保留M0交付时点，当前Runtime仍未接入。

M1-04～06实现[RunManager.submit子集、SDK技能循环及ContextBuilder](run-admission-loop.md)：未改变Submission/Principal形状，submit新增可信readDefinition依赖，缺省无放行策略；executeStep接口保持单步。完整AgentRuntime及产品入口仍未接入。

M1-07～09实现[执行服务与取消桥](run-controls.md)，cancel复用原CancelCommand及签名，新增ExecutionLimits/ExecutionBudget和明确错误码。最终Checkpoint与Run状态同事务；尚无公共message事件桥或增量写入，不能据此声称完整AgentRuntime已经接入。

M1-10～12接入[输出事件及增量契约](output-events.md)：复用message事件，取消payload可选cancelledBy只用于取消事件；Checkpoint增加streaming；Repository.commit兼容单事件并支持受限message.completed/run.completed原子pair。Run.version与事件seq分离，Room业务rev仍独立；完整生产入口仍未迁移。

## 实际模块

| 文件（相对 `server/src/`） | 本轮内容 |
| --- | --- |
| `harness/schemas/contracts.mjs` | Zod + 推导的 JSDoc 类型：AgentDefinition、RunInput、Run、Step、ToolCall、MessagePart、Checkpoint、Usage；配置与 Scope |
| `harness/core/run.mjs` | `createRun` 校验并生成 CREATED 初始值，绑定可信主体/触发来源/Agent 版本，建立独立配置快照及父子归属 |
| `harness/core/errors.mjs` | 安全文案表、HarnessError、publicError；内部 trace/cause 与客户端投影分开 |
| `harness/core/runtime.mjs` | AgentRuntime/RuntimeDependencies 的 JSDoc 接口；Submission、Principal、Cancel/Resume 命令校验 |
| `harness/events/contracts.mjs` | HarnessEvent 的版本、归属、游标、事件类型及对应载荷校验 |
| `harness/persistence/contracts.mjs` | RunRepository/EventStore/CheckpointStore 的 JSDoc 端口，严格查询结构 |
| `harness/models/executor.mjs` | ModelExecutor 端口、ModelRequest/ModelChunk 校验、仅运行期连接类型 |
| `shared/model-options.mjs` | 从现有 LiteLLM 模块抽取推理档位；`shared/litellm.mjs` 原名重导出，原调用方无需修改 |

各目录都包含被测试使用的契约，无空目录、未实现方法或假执行器。核心依赖图测试通过 esbuild metafile 确认：不包含 Hosted/Local 实现、SQLite 或模型 SDK。模型连接、持久化和鉴权端口通过显式依赖注入描述，不让业务路由反向进入核心。

## Run 初始化与多人范围

客户端内容与可信上下文分开：

```js
createRun(clientInput, serverSelectedDefinition, {
  actorId: authenticatedUser.id,
  trigger: { kind: "room-mention", messageId },
  // parent: 已查询并授权的父 Run，可选
});
```

调用应用层必须先认证、选定 Agent、授权会话/房间/附件/作品基线，再调用初始化函数。`createRun` 不自行授权、不写库、不扣额度、不执行模型。仅凭 schema 通过不代表拥有房间权限。

| 字段 | 契约 |
| --- | --- |
| `input.clientRequestId` | 保留现有 clientId 的8～64位格式；未来幂等范围为 `(actorId, scope.sessionId, clientRequestId)`，不能跨用户共用 |
| `actorId` | 来自可信应用上下文；RunInput 严格拒绝客户端 actorId、trigger、status、definition、parentRunId 等字段 |
| `agentId/agentVersion/definition` | 与定义快照的 id/version 必须一致；校验会复制内容，原配置对象后续变化不改本轮快照 |
| `trigger` | 可信来源：chat、room-mention、room-auto、workspace、image、schedule、subagent；可关联源消息。枚举不代表相应执行功能已实现 |
| `rootRunId/parentRunId` | 根/父执行任务引用；根指向自己且无 parent，子任务继承 root。业务 `taskId` 是另一个可选引用，不等同 Run，也不创建业务任务表 |
| `input.scope` | sessionId + visibility；room 需要 roomId 和 roomContextRevision。private 可保留所属房间引用，但不因此获得公开权限 |
| `artifactId/baseVersionId` | 只有业务引用，没有采用权；baseVersionId 必须伴随 artifactId。存在性、同房间归属由领域服务验证 |
| `version/lastEventSeq` | 初始0；这里只定义数值域，没有实现CAS、分配游标或状态转换 |
| `usage` | 未知 token/费用不填，不以0冒充；费用和币种必须成对，estimated 明确区分估计 |

父 Run 由可信应用提供并先校验；子任务不能改变主体、会话、所属房间，不能把私人可见性扩大成房间共享。这里仅建立引用和约束，尚未实现 Subagent、预算继承或 Worker。定义版本的持久唯一性及实际幂等仍待 Repository 实现。

配置快照使用严格白名单：model 仅含 connectionId/modelId 与生成选项；没有 baseURL、apiKey、headers 或任意扩展 metadata。密钥在 ModelConnection 中由可信 resolver 临时提供，不能进入 Run/事件/Checkpoint。自由文本和结构化作品内容可能含用户主动提供的敏感材料，仍需可见性与保留策略；**严格字段校验不能保证任意文本都不含秘密**。

## MessagePart 与旧 text

支持 text、公开 reasoning-summary、tool-call 引用、file/image 引用、citation、approval 引用和 data。文件只引用 fileId，没有 storage_key、Base64 或带凭据 URL。审批部件是状态展示引用，不授予执行权限。

`Message.parse({text})` 自动生成对应 text part；已提供 parts 时，所有 text part 按换行连接必须等于旧 text，避免两个正文来源分歧。非文字部件不伪装为旧正文，结构化结果可以 `text=''`。旧客户端 text 字段不删除，现有客户端尚未接入此转换。

不接受原始 reasoning 部件；reasoning-summary 必须声明 public。该标签不是自动脱敏或授权证明，适配器仍需确认允许公开。客户端 RunInput 进一步拒绝 reasoning-summary、tool-call、approval，防止用户伪造工具执行或审批结果。

## 命令、查询与依赖端口

| AgentRuntime 方法 | 分类 | 输入 / 结果 |
| --- | --- | --- |
| `submit` | 命令 | 服务端构建 Submission + Principal；返回 Run，重复提交以主体/会话/请求号幂等 |
| `getRun` | 查询 | RunQuery + Principal；不存在或不可访问返回 null，防止枚举私人运行 |
| `cancel` | 命令 | runId + expectedVersion + Principal；请求取消，不承诺立即到终态 |
| `resume` | 命令 | runId + expectedVersion + checkpointVersion，可补充 Message；不能在输入里附带批准或增加预算 |
| `subscribe` | 查询 | runId + afterSeq + limit、Principal、AbortSignal；按授权读已提交事件，撤权后必须终止 |

RuntimeDependencies 明确注入 runs/events/checkpoints/models/authorize。鉴权在每个方法和后续副作用前重查；本轮只定义责任，没有把类型声明当作已实现授权。

| 端口 | 约束 |
| --- | --- |
| RunRepository | get/create/commit；create 负责主体隔离的幂等，输入变化报 conflict；commit 必须比较 expectedVersion，事务内更新 Run、追加事件及可选 Checkpoint |
| EventStore | 只读已提交事件，单 Run `afterSeq` 严格递增读取、升序、limit 1～500；通知只能发生在 commit 成功后 |
| CheckpointStore | 按 runId + 可选 version 读，省略读最新已提交值；写入统一经 RunRepository.commit，避免独立写入与事件分叉 |
| ModelExecutor | 单次文本/视觉模型调用，必须响应 AbortSignal，不含内部重试或工具 loop；失败抛 HarnessError，不能返回成功 finish；连接运行期注入 |

ModelRequest 当前只有模型输入用的文本与图片引用，不接收 UI 审批或配置凭据。工具协议、生图执行及 SDK 适配未实现，待对应阶段增量扩展，未把 Local 现有能力删除或迁入此接口。

## 事件与错误

HarnessEvent 具有 schemaVersion=1、id、runId、actorId、scope、正整数 seq、ISO timestamp、traceId、可选 stepId。scope 内含 sessionId/roomId/visibility；复用统一 Scope，避免顶层再存另一组可能分歧的字段。时间用现有服务的 ISO 格式，外部协议映射以后独立实现。

事件包括 Run/Step/Message/Tool/Approval/Context/Artifact/Checkpoint/Usage 族。状态与名称必须一致，例如 tool.unknown 不能冒充 completed；步骤事件的顶层与载荷 stepId 必须一致。严格载荷不接受任意扩展密钥或原始 reasoning。内部事件不是公共房间 SSE，seq 不是 roomSeq；公共投影仍需单独授权与游标，本轮不接入 events.mjs。

HarnessError 包含 code、retryable、安全 userMessage、内部 traceId。已知错误使用固定文案，未知错误归 internal_error；publicError 仅投影 code/retryable/userMessage，不读上游 message/cause。toJSON 同样不输出 trace、堆栈或 cause。内部诊断可以关联 trace，但不得直接打印含请求体/凭据的 cause。现有 Hosted 错误协议保持不变，后续由适配层转换，不能直接把新 userMessage 字段替换旧 message。

## 验证和未实现范围

- `node --test test/harness-*.test.mjs`（server目录）：12项独立契约、隔离及依赖图测试。
- `pnpm check:harness`（根目录）：复用 web 已安装的 TypeScript，通过编译期消费者验证 JSDoc 接口和 schema；带预期类型错误的反例。只检查这些边界，不等于全服务端JS类型检查。
- `pnpm test`：包含全部旧功能、双人和备份回归及新契约；结果见 [本批验收](../validation/m0-contracts.md)。

M0-08～14交付时未实现状态转换/取消竞态/挂起原因；后续纯状态规则见上方状态机说明。数据库migration/实际事务/事件回放、Runtime实现、模型SDK调用、HTTP接入、真实权限撤销与预算重检仍未实现，不勾选G0、不启用Harness。
