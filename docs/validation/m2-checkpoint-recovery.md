# M2-07～09 验收

2026-12-03，在 `worktrees/cocraft-m0` 的本地 `feat/m2-durable-runs` 实施。使用独立临时 SQLite 和本机模拟网关。[阶段契约](../architecture/run-checkpoint-recovery.md)

| 任务 | 验收证据 |
| --- | --- |
| M2-07 | `before-model`、`after-model`、`executing-tools`、`after-tools` 均在 Hosted 原入口实际落库。记录模型结果引用、通过校验的工具槽位、结果引用、用量、上下文 HMAC 和位置。旧 M0/M1 快照和输出历史读回归通过。 |
| M2-08 | SQLite 触发器拒绝模型结果 Checkpoint 时，关联事件和恢复状态都没有提交，网关没有收到下一步。最终结果与 `step.completed` 同事务，终态消息/Run 原子回归通过。 |
| M2-09 | 真实 Hosted 子进程在 `before-model`、`after-model`、首个工具完成、`after-tools` 和 Step 完成处强杀后重启。未过期租约不被抢占。有效恢复沿用同一 Run/消息 ID 和连续 seq，已完成工具跳过，不重发已提交模型，报告的用量合计及原共享次数保留。公共 @AI 终态和建议能从 Step 完成点补投影。技能目录变动阻断恢复。 |

新增 7 项真实 Hosted 用例和 1 项真实 SDK 私有签名用例。测试模拟过期租约时只改临时库的 `lease_until`，额外验证了租约有效时没有恢复请求和 attempt 增长。技能调用测试验证两个工具可部分完成，重启后已经完成的工具 ID 和结果引用保持不变。

恢复兼容回归发现，部分供应商的工具请求包含私有签名。在线后续请求保留原有签名，持久快照只记录不可恢复标记。模型正在生成时只保留提交前缀，签名依赖与未终态 Run 的收敛仍有明确限制。M2-10～14 尚未完成，G2 未勾选。未执行真实收费模型、生产库迁移、生产发布或 Room 改版。

本批没有新数据库迁移。显式 Hosted 1 才写新版 Checkpoint 扩展，完整回归覆盖当前源码开关切回 0。已有的 v2 未发布源码可能拒绝解析新 phase 或字段。若回到那个源码版本，应使用升级前备份，避免以删字段方式破坏恢复历史。部署版本回退继续按既有备份流程。

本批范围涉及 R1-02/07 的运行恢复 API。没有进行工作区刷新 UI 或 Stage 验收。Run 的序号仍与 R2-08 的 Room 游标、R3 现场游标独立，R2-10/12 的作品版本和撤权归属保持业务层。

最终 `pnpm test` 470/470 通过，无失败、跳过。`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 通过，构建保留已有 >500 kB 提示。外层 `make audit` 通过，仍有其他项目的 4 条既有警告。
