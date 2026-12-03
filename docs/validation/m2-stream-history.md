# M2-15～22 验收

2026-12-03，本地工作树 `worktrees/cocraft-m0` 的 `feat/m2-durable-runs`。使用临时 SQLite、真实 Hosted HTTP/SSE、本机模拟网关和独立 Chrome 浏览器会话。[接口与保留契约](../architecture/run-stream-and-history.md)

| 任务 | 实测证据 |
| --- | --- |
| M2-15 | 真实 HTTP 回放的 ID 与 Run 序号逐项相等，跨重连连续。Chrome 收到一个真实已提交帧后断流，自动重连携带该帧的 `Last-Event-ID`。 |
| M2-16 | 模型输出在快照之后、首次订阅之前提交，游标仍完整返回中间和实时帧。浏览器注入跳号后重新请求已授权快照，错误正文未渲染。服务端检测到存储缺口或超前游标后发送 `resync-required`。 |
| M2-17 | 个人对话和私人工作区在进行中刷新，恢复已提交正文并继续显示新内容。另一个独立登录会话恢复同一 Run 和队列。每条消息只显示一次，刷新不增加网关调用。 |
| M2-18 | 编辑私人纯文本问题后建立新回复分支，旧问题、回复和后续对话仍可还原。重生成继续走已验证的回复分支。旧 head 被拒，重复提交只返回已建 Run。 |
| M2-19 | 公共消息不能通过私人分支接口改写。两个独立房间成员可发起并看到各自的公共 Run 及来源，无权账号不能读 HTTP/SSE，私人工作区内容和原始推理未出现在公共投影。 |
| M2-20 | 生成期间可以排队，FIFO 接续已提交的上下文。另一个已授权会话取消队列项后，两个窗口都显示停止，队列 attempt 保持 0，模型请求未收到该排队问题。 |
| M2-21 | Chrome 切换个人问题历史，真实 HTTP 分页沿所选分支并返回其修订号。在 1440、390、320 CSS 像素检查激活队列与问题分支。已有 AG-UI 扩展项保持待定。 |
| M2-22 | 管理命令先写可读取的 SQLite 备份，目标已存在时拒绝且源库不删事件。压缩保留终态锚点、完整 Checkpoint 和业务正文，活动 Run 继续。过期游标只收到重同步信号，终态水位的订阅不重放。 |

## 验证命令

- `pnpm test`、`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check`。
- `COCRAFT_TEST_M2_UI=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m2-1522-ui`。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m2-1522-legacy-ui`。
- 在外层工作区执行 `make audit`。

全量服务器测试 479/479，通过，无失败或跳过。Web 类型、Harness 契约类型、构建和 diff 检查通过。真实 Chrome 验收开启态 23 项、旧入口 14 项，共 35 张截图，包含 1440、390、320 像素视口。外层 audit 通过，保留其他项目已有的 4 条警告。构建保留已有的 500 kB 分包提示。

## 兼容与后续

本批没有新依赖或数据库迁移。Hosted 默认/0 使用旧提交路径，本版仍可读取已有问题分支。Local 开关 1 仍拒绝。压缩只由显式命令触发，实际阈值为 30 天且每次最多 100 个 Run。需要找回已删除事件时，先在独立目录验证压缩前备份。没有使用生产库、真实收费网关或真机。

R1-02 / R1-07 已有可复用的私人工具链，草稿修订与完整 product gate 属于 Room 路线。R2-08 / 10 / 12 继续等待 M2-23～26 的公共 Room 快照、独立游标和双客户端断线对账。R3 后续可读授权的持久事件。G2 保持待验收。
