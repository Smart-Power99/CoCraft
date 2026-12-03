# M2 失约、中断与重试

对应 M2-10～14。适用于 Hosted 开关 1 的 Runtime。保留原独立 Run API、业务消息、Room SSE 和共享额度事务。没有新增依赖、数据库表或迁移。Harness 独立版本仍为 2，Hosted 仍为 10。

## 失约接管

Worker 在 Run、Step、ToolCall、事件及 Checkpoint 的写事务内同时校验 owner、fencing token 和租约有效期。Hosted 的业务阶段更新、推理状态通知、额度产出标记和终态投影也检验当前归属。公开取消请求仍可独立提交，只有拥有有效执行租约的运行者才能确认模型已经停止。清理端基于真实已提交状态投影，失约 Worker 不再回写它自己的结果或清理业务行。

接管分为两条明确路径。能够安全恢复的 Checkpoint 允许新 Worker 在过期后领取，递增 attempt 和 fencing token，保留 Run、消息 ID 和事件水位。取用原快照前提交上次 attempt 的 `attempt.interrupted`。其他失约 Run 只领取结算租约，递增 fencing token，保持模型 attempt 数量。结算租约限制为中断失败或外部效果待核实事务，不能执行模型。旧 M1 数据若没有队列租约，Hosted 只结算已绑定业务行的遗留状态。

启动后由同一个 Hosted 服务检查未收束 Run。正常租约仍有效时，除关闭连接外，不抢占任务或伪造终态。有过模型调用意图的 `streaming` Checkpoint 保留原正文及已知用量。接管时同事务追加 `attempt.interrupted`、必要的 `step.unknown` 和 `run.failed`。如果持久取消已经提交，但原 Worker 在确认前退出，Run 以 `cancellation_failed` 结算。调用结果不确定时不承诺 token 续跑，也不据部分指标推算完整用量。供应商私有续步签名缺失时沿相同中断边界处理。

## 外部副作用

给后续可信工具适配器保留 `ToolCall.idempotencyKey`、`externalJobId` 和 `UNKNOWN`。`externalEffectKey(runId, toolCallId)` 由内部标识生成稳定键。`tool.receipt` 在工具运行中一次性记录供应商回执 ID，不能覆盖已有 ID。外部工具状态不确定时，允许恢复进程把对应 ToolCall 置为 UNKNOWN，并在同一事务把 Run 挂起在 `external` 及其 Checkpoint。已经有回执就用外部 job ID 对账，尚无回执则用稳定幂等键。没有证据或证据关联到其他工具时，恢复请求拒绝。取消也不把未知结果改成已取消。Run API 只显示 `waitReason=external`，不暴露任务 ID、工具参数和幂等键。

本批的真实 Hosted 只执行既有 `load_skill`。外部效果使用测试夹具注入待核实状态，正式适配器、核验入口与审批归后续阶段。这里的原则与 Temporal 关于执行可能重复、稳定幂等键和明确核验边界的设计一致。实现复用已有的 SQLite 状态机和租约。[Temporal Activity Definition](https://github.com/temporalio/documentation/blob/main/docs/encyclopedia/activities/activity-definition.mdx)

## 用户重试

安全系统接管沿原 Run、新 attempt 执行。用户通过原聊天入口重试或重新生成时创建新业务回复及新 Run，以 `retryOfRunId` 指向终态原 Run。服务端确认同一授权会话、scope、触发消息和当前操作权限。公开房主代重试记录实际操作者，并可引用原发起人的公开 Run。私人原 Run 仅允许所有者重试。`parentRunId` 继续承载原 Run 派生关系，重试链接不改变它的角色。

R1-02/07 可用同一 Run 恢复，或辨认用户重试产生的新 Run。R2-08 的 Room 快照和游标仍由业务层后续实现。R2-10/12 的成员和固定作品基线继续由 Room 授权服务校验。R3 现场使用自己的授权投影，不能把内部租约、尝试和工具回执直接映射进房间。
