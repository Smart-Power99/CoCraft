# M3-04～13 工具执行、授权和审批挂起

2026-12-04，在 `worktrees/cocraft-m0` 的 `feat/m3-tools-and-policy` 从 M2 合并点 `2bd13af` 继续。使用隔离 SQLite 和本机模拟网关。[M3 首批](m3-tool-entry.md)

| 编号 | 验收 |
| --- | --- |
| M3-04/05 | `ToolResult` 分出模型内容、私有 Run 快照和内部审计。工具事件与调用记录、检查点同事务提交。实测参数无效、授权拒绝、取消、失约时结果未知和强杀恢复。公共 Room 事件保留既有白名单。 |
| M3-06/07 | 最多同时处理 4 项资源不同的幂等只读请求。相同资源、缺少独立资源键和写入按顺序执行。续步按模型原始调用顺序回填。工具有独立时限，明确可重试的只读失败按声明退避并重新鉴权，外部结果未知进入待核实状态。 |
| M3-08/09 | `load_skill`、`read_attachment`、`read_artifact` 都通过统一入口。真实 HTTP/SSE 测试校验附件图片字节、固定旧版、跨房间拒绝、撤权、重复供应商调用 ID 和强杀接续。已提交的作品读取从授权源重建模型内容，恢复时保留原 Run 和已提交工具事件。 |
| M3-10/11 | PolicyEngine 结合 Agent 工具授权、主体、资源范围、风险和预算，返回 `allow`、`deny`、`require-approval`。未知权限默认拒绝。作品和附件的业务读服务再次检查权限。 |
| M3-12/13 | `agent_approvals` 持久化审批绑定、截止时间和决定字段。模拟写入在真实 Runtime 和 SQLite 中停在执行前。审批请求、`SUSPENDED` 和 Checkpoint 同事务提交，重开连接可读，挂起后下一 Run 可以领取唯一并发槽。 |

## Room 接入

私人 Run 的附件读取仅对支持视觉的配置开放，范围为发起消息中已提交的图片，单图最多 2 MiB，每轮最多 4 次。图片字节只发给当前 Run 的模型，SQLite 保存引用与摘要。Hosted 1 复用既有上传接口的私人所有权校验。公开 `@CoCraft AI` 和私人工作区通过 Room 现有读服务加载指定作品版本。私人工作区访问父房间时检查发起者的现行权限，公开 Run 对其他房间的固定版本拒绝读取。R1-08/09 与 R2-10/12 可复用这些入口和测试。当前采用、候选收藏和版本对比沿用 Room 路径，写入及采用 CAS 由后续 M3-32～35 与 Room R2 继续对接。

## 复验、升级与回退

- `pnpm test` 500/500。`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 和外层 `make audit` 通过。构建保留既有分包体积提示，审计保留 4 项既有警告。
- `node --test server/test/harness-approval-store.test.mjs` 覆盖绑定校验、事务失败回滚、重开连接和暂停释放并发槽。
- `COCRAFT_TEST_M2_ROOM=1 COCRAFT_TEST_M2_UI=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-13-ui` 通过 27 项。`HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-13-legacy-ui` 通过 14 项。
- 从 `2bd13af` 归档到临时目录，以 M2 真实 Hosted 1 创建并完成一条 Run，调用原生备份后用 M3 打开同一数据库。实测 Harness v2→v3，宿主版本继续为 10，原 Run 和事件游标一致，外键检查通过。实测 M3 同库 `1 → 0 → 1`、M2 用 `0` 读取升级库的旧聊天历史，以及启用前备份在独立目录用 M2 开关 `1` 恢复。共仅调用模拟模型一次。

## 待验收

G3-1 已实测。M3-14 已实现审批决定与审计事件的原子落库。两个独立 SQLite 连接同时批准只提交一次，同一决定可重复提交。参数哈希或目标基线变化、主体不符、决定冲突会被拒绝。Hosted 决策 API、将批准或拒绝交给 Worker 后继续原 Run、过期或取消完整结算、通知和审批界面仍待 M3-14～17。审批写入当前用内部受控模拟工具验证。MCP、作品写入和采用、外部结果恢复及其余 G3 条目待实测。
