# M2 Worker 调度与单步循环

续批 M2-07～09 已接入[Checkpoint 与恢复分派](run-checkpoint-recovery.md)。下文保留 M2-04～06 交付时点。

对应 M2-04～06。Hosted 显式 `HARNESS_ENABLED=1` 时，个人聊天、个人工作区和明确 `@CoCraft AI` 共用同一个 Run Worker。服务端认证、现有消息树、Room 投影与每日额度仍由 Hosted 持有。独立 Run API 接纳后即可返回 202，即使任务此时还未领取。原聊天入口仍保留原有并发忙提示和 SSE 协议。

## 调度和取消

Worker 先按最近获得执行机会的用户排序，再按接纳顺序领取。没有获得过机会的等待者优先。被房间或用户额度挡住的任务不占用执行槽，其他合格任务可继续。私有会话每次执行一条，后续任务在执行前沿已固定的消息分支重读已提交历史，不把新消息插入正在运行的模型请求。

站点上限复用 `COCRAFT_AI_CONCURRENCY`，房间上限读取当前房间配置，每个账号同时执行最多 2 个 Harness Run。进程内计入原协议执行槽，SQLite 领取事务再次检查同一数据库中的有效 Harness 租约。独立接口在进程内待处理和执行总数达到全站并发上限的 5 倍时返回 503 `ai_capacity`，保留已提交请求的幂等重放。背压在创建消息和预占额度之前生效。

显式停止先提交 Run 取消事件，再唤醒 Worker。排队项直接进入 CANCELLED，释放尚未使用的共享次数，不调用模型。在途任务先进入 CANCELLING，由持有效租约的执行者关闭模型流、保留已提交输出并确认终态。当前进程的 HTTP 入口直接唤醒执行者。SQLite 轮询负责补足其他连接提交的状态变化。SSE 断线只释放各自订阅，不改变任何 Run 状态。Worker 领取前重新确认成员与写权限，已撤权的等待项以明确失败结算。

队列元数据和许可状态来自 SQLite。当前 Hosted Worker 的执行上下文仍由接纳进程提供，服务退出后尚未领取的任务在恢复启动时结算为 `FAILED/interrupted`。M2-07～14 承接跨进程恢复、过期在途租约和安全重试。强杀后在途任务可能保留 RUNNING/CANCELLING，旧 M1 未终态任务没有新的租约，也不会触发自动执行。这个阶段只验收单 Hosted 进程的公平顺序。多进程部署及性能压测仍待验证。

## 循环所有权

CoCraft 的 `executeSkillLoop` 决定何时调用下一步。每次 SDK 调用只运行单步且禁用重试。首步只向模型提供已授权的 `load_skill` 描述，不把它的执行函数交给 SDK。模型响应收束后，CoCraft 对工具名、参数、调用 ID 和当前权限分别检查，再依次执行只读技能。所有结果返回后，下一次模型调用才开始，第二步不再暴露技能工具。同一 Run 共用原有执行限额，按实际报告累加用量。原始推理不进入工具续步或公共输出，供应商协议和工具结果仍只存在实际运行期间。

Run 易失执行边界由一个循环决定，流式正文和终态仍由 `createRunExecution` 写入唯一 Checkpoint 入口。本阶段的 Step 记录仍覆盖整个执行，尚未记录每次模型或工具调用的可恢复 phase、响应引用和结果引用。M2-07 具体化 Checkpoint phase，M2-08 将它们与事件及状态一起提交，M2-09 按 phase 分派恢复。仅能靠 SDK `stopWhen` 和 `prepareStep` 自动驱动的旧方案无法提供这些明确的应用控制点。[AI SDK 手动循环](https://ai-sdk.dev/docs/agents/loop-control)

调度参考了 BullMQ 的按用户轮转思路，同时沿用项目的 SQLite 原子队列事务。BullMQ 的 Groups 是 Pro 功能，现有 Hosted 部署不需要为本批引入另一套队列后端。[BullMQ 源码](https://github.com/taskforcesh/bullmq) · [BullMQ Groups](https://docs.bullmq.io/bullmq-pro/groups/)

## Room 接口影响

R1-02 可消费已接纳和等待状态、持久停止及独立订阅。R1-07 仍需前端接线和刷新恢复验收。私人工作区与公共 Room 保持各自授权范围，作品继续使用业务的固定 `baseVersionId`。R2-08 的 Room 快照与独立事件游标仍由 M2-23～26 提供。R2-10/12 的成员权限和业务范围依旧由 Room 服务持有。R3 可复用已授权的 Run 状态来源，创作现场投影及其游标独立实施。
