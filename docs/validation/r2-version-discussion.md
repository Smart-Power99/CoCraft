# R2-04 从房间聊天讨论固定版本

2026-12-07，Hosted 房间的候选卡片提供「查看此版」和「讨论此版」。讨论沿用房间输入框，成员可以先写正文，再选择或取消引用。已发送消息显示可打开的版本标题。只读成员可以预览候选和阅读讨论。

`ai.mjs` 在接收 `quotedVersionId` 时，用当前房间、成员和作品版本查询服务端标题，再将 ID 和标题写入原有消息 `data`。`room-view.mjs` 将这两个字段提供给实时流与历史读取。`room-content.mjs` 将候选标题写入新的分享通知。已有通知沿用原文和已有版本 ID。无需数据库迁移。

`Timeline` 展示卡片，`RoomPage`、`Composer`、`useRoom` 与客户端 API 类型传递版本引用。`MessageBubble` 从已保存的消息打开固定版本。点击「讨论此版」后输入框获得焦点，发送失败重试沿用原请求的版本 ID。

## 本地验收

- `scripts/validate-m1-chat-ui.mjs` 使用两个登录账号、真实 Hosted 服务、临时 SQLite 和测试模型网关。成员讨论 v1，房主采用 v2，再刷新页面。1440px 桌面和 320px 手机均从消息引用打开 v1 正文。Chrome 回归共 18 项通过。
- 从 `server/` 运行 `node --test --test-concurrency=3 test/*.test.mjs`，532 项通过。新增用例在 `test/hosted-private-draft.test.mjs` 中，覆盖跨房间引用被拒、只读账号权限、相同请求重试、同一编号更改引用或正文被拒，以及刷新后的历史读取。
- 从 `web/` 完成 TypeScript 检查与 Hosted 生产构建。候选状态和撤回入口由 R2-05 跟踪。
