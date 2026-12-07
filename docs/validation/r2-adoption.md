# R2-06 房间作品采用

截至 2026-12-07，Hosted 房间按默认审阅规则由房主采用作品、取消采用和撤回当前采用的 AI 总结。编辑仍可分享候选和确认聊天消息。房主打开作品版本即可采用。候选基于旧版时，版本详情提供「查看当前采用版本」和「替换为这个版本」，后者需要明确确认。

作品详情返回 `headId`。网页采用请求将它作为 `expectedHeadVersionId`，并为该决定生成 `clientId`。服务端在同一 SQLite 事务中核对当前采用版并写入采用记录和事件。另一会话抢先采用会使请求返回 409。用户可从候选详情打开最新采用版。相同请求可用原编号重试，即使共同版本已经再次更新，也只返回原操作成功。网页和 Agent 审批沿用现有房间版本写入逻辑。

采用复用现有消息表和版本记录。更新服务端时需同步更新前端或 API 调用方，采用作品请求现在必须携带预期版本和提交编号。回退旧版本服务端会恢复旧的采用权限与并发行为。

## 本地验收

- 在 `server/` 运行 `node --test --test-concurrency=3 test/*.test.mjs`。服务端回归覆盖双房主会话并发、过期快照、重试、权限和明确替换候选。用例位于 `server/test/hosted-m0-domain.test.mjs`。
- 在 `web/` 完成 TypeScript 检查和 Hosted 构建。从仓库根运行 `COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M4_UI=1 node scripts/validate-m1-chat-ui.mjs`。Chrome 通过真实 Hosted HTTP 验证并发采用时的 409、跳转当前采用版，以及 320px 视口中明确确认替换。

合入 M5 后复验，服务端 546 项，开启 M2–M5 与 M5 作品创建的 Chrome 集成检查 57 项。Hosted 构建、TypeScript、Harness 类型检查及 `make audit` 通过。
