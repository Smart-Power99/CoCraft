# M2 Checkpoint 与恢复分派

续批 M2-10～14 已接入[失约、中断与重试](run-interruption-and-retries.md)。下文保留 M2-07～09 交付时点。

对应 M2-07～09。Hosted 开关为 1 时，当前 CoCraft 单步循环将恢复位置写入原 `agent_checkpoints`。Checkpoint 追加现有 schema 的可选 `execution` 扩展，旧快照继续用于历史和部分输出展示。当前没有新表和 SQL 迁移，Harness 独立版本仍为 2，Hosted 仍为 10。

| 阶段 | 已提交事实 | 恢复动作 |
| --- | --- | --- |
| `before-model` | 已固定原消息、模型位置、上下文指纹和此前额度消耗，当前模型尚未进入网关调用 | 检查当前权限和上下文后，从这一步调用一次模型 |
| `after-model` | 首个模型的结果有内部引用，下一步所需的只读工具已通过参数验证并记录。完成的最终结果包含正文和已校验业务建议 | 分派未完成工具，或直接结算已完成结果 |
| `executing-tools` | 每项工具使用独立内部 ID，保存准备执行或已完成状态。每次只读调用前后都有提交点 | 跳过已完成项。上次开始但没有提交结果的 `load_skill` 是纯读取，可再次读取 |
| `after-tools` | 所有结果引用和下一模型位置已提交 | 检查已完成的结果引用，重组第二步输入 |
| `streaming` | 网关可能已调用，当前正文仅为已提交前缀 | 保留前缀，待 M2-11 判断未完成尝试，本阶段不自动重发 |

恢复接回相同 Run、业务回复和原 `message.started` 标识，不重建用户消息，不再预占共享次数。Checkpoint 保存每次供应商报告的用量和已预留 token，续步按原额度继续。上下文使用服务端 HMAC 绑定授权消息、文件引用、模型配置、现行连接和技能目录。重新组装不一致时返回 `resume_not_ready`，避免把旧上下文发往已经改动的连接。房间的组装水位仍使用独立的 `roomContextRevision`，不作权限版本、作品 head 或 Room SSE 游标。

`load_skill` 是本批唯一可恢复工具。持久状态只保存经过校验的技能标识及结果摘要。恢复时根据当前授权的同一目录和摘要重组已经提交的结果，不再调用完成的工具。公开 Run API 和 Room 广播保持白名单，内部工具计划、模型配置和检查点字段不进入公共投影。供应商私有续步签名在在线流程中保留于内存，Checkpoint 只保存 `requiresLiveProtocol` 标记。这类工具续步在重启后保持中断，除非模型的最终结果已经提交。原始推理、整个供应商响应、私人工具正文及网关密钥均不写入恢复数据。

## 原子提交与租约

`checkpoint.saved` 和同一次 Run 版本 CAS 绑定，保证运行水位与 Checkpoint 同时成功或回滚。模型输出先通过原增量事务提交，再提交安全的模型边界。最后一次模型处理完成时，最终状态、通过校验的建议、用量和完成位置与原 Step 的 `step.completed` 原子保存。随后若还需新增用量事件，带上同一恢复位置，最终 `message.completed + run.completed` 仍同事务落库。恢复时保持同一条聚合 Step 记录，单次模型和工具槽位由 Checkpoint 表达。

Hosted 启动在真实业务行中找到 `RUNNING` 且水位一致的安全 Checkpoint，重新检查账号、成员、原触发消息、模型和技能，随后进入现有 Worker。SQLite 领取时再次匹配该 Checkpoint 与 Run 水位，只有上一次过期租约才可以领取。新执行继续用原 fencing 校验。故障测试使用 `SIGKILL`，多数用例在进程退出后手动推进临时库里的租约到期时间。过期 Worker 迟到写入、并行争抢的完整故障矩阵归 M2-10 和 M2-14。

M1 旧未终态、尚未领取且被重启中断的队列项和模型生成中的旧尝试继续走现有故障清理边界。没有合格 Checkpoint 的已领取任务可能仍显示 RUNNING/CANCELLING，而业务消息显示中断。M2-10～14 还需关闭这段状态差异、外部副作用核验、自动重试/用户重试区分和故障矩阵。未给现有非只读工具增加恢复策略。

比较过 Temporal 的 Activity heartbeat 和恢复位置模型。本项目直接使用已有 SQLite 原子日志和 Worker 租约完成本地恢复，不增加工作流服务依赖。[Temporal Activity 超时与恢复](https://github.com/temporalio/documentation/blob/main/docs/develop/typescript/activities/timeouts.mdx)

R1-02/07 可以继续用同一 Run ID 与业务消息 ID 从已提交历史和 Run SSE 恢复。工作区 UI 跨设备及刷新仍待产品接入。R2-08 的 Room 快照、独立游标与双客户端验证维持原计划，R2-10/12 的业务版本基线和当前成员授权不由 Checkpoint 改写。R3 的授权现场仍应使用独立投影和游标。
