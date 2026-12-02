# M0 状态机与恢复守卫

2026-12-02，M0-15～M0-19。沿用独立副本 `worktrees/cocraft-m0`、`chore/m0-audit-baseline` 和 `f3e8c63`。本批实现纯状态转换，不写数据库、不执行模型或工具、不启动定时器，也不接入现有聊天。`HARNESS_ENABLED=1` 仍拒绝启动。

后续M0-20～23已补上 [SQLite原子提交](harness-persistence.md)并闭合M0-17。下文的“尚无Repository”描述保留M0-15～19交付时点的边界，当前验证结果以持久化验收为准。

实际文件：`server/src/harness/core/state-machine.mjs`、`schemas/transitions.mjs`，及既有 contracts/run/errors/runtime/events 契约的必要增量。[验收和未完成项](../validation/m0-state-machine.md)

## Run 转换

`transitionRun(current, command, context)` 先校验完整记录、严格命令和时间，再比较 expectedVersion，计算新值。成功只增加 version 并更新 updatedAt；输入记录、身份、会话、定义快照、作品基线保持不变。lastEventSeq 由后续持久化层分配，本函数不推进。相同输入和显式时钟得到相同结果。

| 当前状态 | 接受的命令 → 后继状态 |
| --- | --- |
| CREATED | queue → QUEUED；fail → FAILED；cancel → CANCELLED |
| QUEUED | start → RUNNING；fail → FAILED；cancel → CANCELLED |
| RUNNING | suspend → SUSPENDED；cancel → CANCELLING；complete → COMPLETED；fail → FAILED |
| SUSPENDED | resume → QUEUED（恢复条件失败时可能明确FAILED）；fail → FAILED；cancel → CANCELLED |
| CANCELLING | cancelled → CANCELLED；fail → FAILED，但错误码仅允许 cancellation_failed |
| COMPLETED / FAILED / CANCELLED | 无后继；重试必须创建新Run |

不存在普通 `recover` 命令，也不允许 RUNNING 直接重新排队。崩溃恢复仍需持久化检查点、租约失效证明和专门命令，尚未实现。非法转换返回安全 invalid_transition；过期版本返回 conflict；任何拒绝都不改输入。

取消优先的线性化边界：取消已被接受后进入CANCELLING，迟到complete或一般模型失败均不能覆盖，只能收到取消确认或明确取消异常。若完成先被接受并进入终态，之后取消不能抹掉结果。两个同版本命令对最新状态依序应用时，第二个报conflict；终态再次用最新版本提交仍报invalid_transition。

**CAS边界：** 函数对调用方传入的最新快照做版本比较；它不拥有数据库。两个调用方各自拿同一旧快照计算候选，都可能计算成功，因此实际写入必须由Repository在一个短事务中用expectedVersion做原子条件更新，只有一份候选可提交，并原子追加事件。当前没有Repository实现，未以单进程交错测试冒充数据库并发CAS。M0-17因此保持部分完成，需M0-22/23闭合。

## 挂起与恢复

Run新增必填 `suspension`：仅SUSPENDED为非null，其余必须null。每次挂起有唯一id和checkpointVersion，并携带具体原因；FAILED必须有同trace的安全error，其他状态error为null。

挂起和恢复都校验checkpoint：属于当前Run、版本匹配、phase=suspended、时间不晚于当前时钟、lastEventSeq不超出当前记录。resume命令还必须带当前checkpointVersion，避免从另一检查点恢复。**这里只验证记录结构与引用，不证明checkpoint已持久化**；后续挂起提交必须把检查点与Run/事件放在同一事务。

| 原因 | 持久字段 | 恢复守卫与失败结果 |
| --- | --- | --- |
| approval | approvalId、expiresAt | 可信审批记录匹配runId/本次suspensionId/approvalId，且有authorizedBy。过期（含恰好到期）→ FAILED/approval_expired；拒绝→ FAILED/approval_denied；缺审批/错对象→ resume_not_ready |
| input | requestId | 可信回执匹配Run/等待/requestId，且命令带非空UserMessage；不能把审批/工具结果或推理部件伪装成补充信息 |
| external | jobId | 可信结果匹配Run/等待/jobId；completed才排队，failed→ FAILED/external_failed；未得到已知结果不恢复 |
| retry | retryAt | 当前时间达到retryAt才排队；此前resume_not_ready。没有后台定时器自动触发 |
| budget | budgetId、budgetRevision、requiredUnits | 可信授权匹配Run/等待/预算，带authorizedBy、严格更新的revision和足额availableUnits；无授权、旧revision或额度不足→ FAILED/budget_exceeded |

外来或不匹配的授权记录会明确拒绝，不把它当成当前Run的有效证明。预算终止、审批拒绝/过期和外部失败会清除suspension并保留错误、增加版本，不能再次resume。调用方必须检查返回状态，不可把所有resume都当作QUEUED。

context里的evidence只能由可信领域服务读取并完成权限验证后注入；一个UUID或authorizedBy字段本身不能证明有权限。客户端ResumeCommand不接受批准或增额标志。运行中的角色撤销和额度事实源校验仍待Runtime/领域服务接入，本函数不发明审批人角色或预算系统。

补充信息仅在转换前验证，不改写原始Run.input。将该信息保存到检查点/审计事件并真正用于下一次模型调用，是持久化与执行接入的后续工作。

## Step 和 ToolCall

`transitionStep` / `transitionToolCall` 使用各自schema和独立记录，均增加expectedVersion校验、version字段及单调时间检查。两者不会自动结束对方或父Run；父任务被取消后，已发生的外部副作用仍需如实核验。

| 当前状态 | 命令 → 状态 |
| --- | --- |
| PENDING | start → RUNNING；deny → DENIED；cancel → CANCELLED |
| RUNNING | complete → COMPLETED；fail → FAILED；unknown → UNKNOWN；cancelled → CANCELLED（必须有匹配的可信取消确认） |
| UNKNOWN | 仅resolve → COMPLETED或FAILED，必须有匹配entityId/runId/outcome的可信核验记录 |
| COMPLETED / FAILED / DENIED / CANCELLED | 无后继 |

RUNNING不接受普通cancel来宣称副作用已取消。无法确认结果时应进入UNKNOWN；UNKNOWN不能start、complete、cancel或盲目重试。已知失败需要重试时建立新的Step/ToolCall，由执行层记录新attempt，不在旧终态上覆写。

事件契约新增step.denied/cancelled/unknown，run.suspended必须带原因，run.failed必须带安全错误且trace与封装一致。本批没有发布事件、分配游标或实现Reducer。

## 兼容和技术选择

当前Harness尚未部署或持久化，新必填字段不添加静默默认兼容层；createRun明确写suspension=null，已有Step/ToolCall测试构造器补version=0。现有Hosted SQLite表、HTTP、SSE及UI未更改。RunInput与ResumeCommand复用抽取的UserMessage校验，既有合法文本行为不变。

调研了成熟的 [XState仓库](https://github.com/statelyai/xstate)（MIT）和官方 [转换](https://stately.ai/docs/xstate/v5/transitions)、[守卫](https://stately.ai/docs/xstate/v5/guards) 文档。当前需要固定的小型转换表、纯守卫及现有Zod验证，没有引入其actor/解释器运行时或新依赖；若后续出现真实层级/并行状态复杂度，再独立评估。

完整测试不等于持久化验收。仍未实现数据库CAS、事务事件、恢复租约、运行期授权/预算事实源、模型/工具执行及实时投影；M0-07和G0保持未勾选。
