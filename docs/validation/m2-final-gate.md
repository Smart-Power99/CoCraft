# M2-23～26 与 G2 验收

2026-12-03，在本地工作树 `worktrees/cocraft-m0` 的 `feat/m2-durable-runs` 执行。底座为 M1 合并点 `8b3c52a`。使用临时 SQLite、本机模拟网关、真实 Hosted HTTP/SSE、独立 Chrome 登录环境和真实进程强杀。本批未使用生产数据库和收费网关。[公共房间契约](../architecture/shared-room-recovery.md)

## M2-23～26

| 项目 | 证据 |
| --- | --- |
| M2-23 | 同一 SQLite 写事务提交公共变更和 Room 流水。事务回滚后行和水位均恢复；真实 Hosted 强杀重启后连续回放。活动 Run 正文推进独立 Room 序号，和业务 rev、单 Run seq 各自有序。v10 旧库首开和 1→0→1 反复开关已演练。 |
| M2-24 | 授权快照返回公共消息、活动 Run 及采用版本 ID。两次采用都投影到同一根的当前版本。缺失尾帧、超前游标、超过 512 条保留窗口均要求全量同步；Chrome 注入重复和跳号帧后重新读快照，重新投影当前舞台。 |
| M2-25 | 普通编辑只能取消本人任务，旁听不能取消，房主可管理公共 Run。被移除的用户失去 Room 和 Run 流及后续读取/提交，迟到正文未写入。降级旁听保留读取权，旧路径的在途作品生成和已共享的直接编辑均结束写入许可。其他成员的 Run 正常完成。 |
| M2-26 | 两个独立 Chrome 登录环境发起并行 Run。乙断开已有 Room SSE，接续请求暂缓时甲贡献一条消息并采用作品。乙接续后双方看到同一采用版、贡献和两条 Run，消息只出现一次。测试的私人工作区标记、原始推理及内部字段没有进入公共视图。第三账号被拒绝。 |

## G2

| 门槛 | 结果 |
| --- | --- |
| G2-1 | 关闭发起者整个隔离 Chrome 登录环境后，模拟模型继续提交。重新打开独立环境看到完整已提交回复，网关仍只收到一次请求。 |
| G2-2 | HTTP 在快照之后、首次开流之前提交正文，历史与实时帧无缝衔接。Chrome 私人 Run 断流后发送正确的 `Last-Event-ID`。私人 Run 和公共 Room 的跳号重同步均通过。 |
| G2-3 | 真正强杀覆盖模型前、模型返回后、第一项工具执行前、多个工具部分完成、工具全部完成，以及 Step 已完成但 Run 终态未提交。安全点继续原 Run，中断和未知外部结果有明确终态或挂起，未重复调用已执行的模型或工具。 |
| G2-4 | Chrome 编辑旧问题后可切回原问题和续聊，HTTP 验证分页和旧 head 校验；私有编辑入口无法改写公开消息。 |
| G2-5 | 两个真实进程竞争同一 SQLite 任务只获得一个租约。失约 Worker 的同版本写入和迟到正文均拒绝；队列取消的 attempt 为 0，用户重试新建 Run 并保留原链接，安全系统续步保留原 Run。 |
| G2-6 | 两个不同账号在同一真实房间并行工作。一方 SSE 断开期间另一方的公开贡献和采用可接续，双方最终看到相同公共消息、Run 终态与舞台版本。 |

[G2 恢复故障矩阵](m2-checkpoint-recovery.md) · [中断与重试边界](m2-interruption-retries.md) · [私人恢复与历史](m2-stream-history.md)

## 复验命令和边界

- `pnpm test` 484/484，通过，无失败或跳过。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build` 和 `git diff --check` 通过。构建保留已有分包大小提示。
- `COCRAFT_TEST_M2_ROOM=1 COCRAFT_TEST_M2_UI=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m2-2326-ui` 通过 27 项，21 张截图。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m2-2326-legacy-ui` 通过 14 项，14 张截图。
- 外层 `make audit` 通过，保留 4 条与本批无关的既有警告。

首次 Hosted 1 安装公开 Room 的两张索引表与相关触发器。宿主版本 10 和 Harness 版本 2 保持不变。回退开关后的旧入口与再次开启后的补读均已验证。没有提交、推送或部署。

R2-08 已具备技术闭环。R2-10 核对私人/公共 scope 与固定源版本读取，R2-12 核对成员实时撤权。Room 产品的采用 CAS、候选分享流程、贡献账本及 R2 整体发布门槛待其独立实施。G2 覆盖本机受支持的执行链和模拟工具，生产负载、跨主机运行、真实付费模型与真机不在本轮验收范围。
