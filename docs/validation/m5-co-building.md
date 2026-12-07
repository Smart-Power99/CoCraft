# M5 建造任务、Markdown 共创与首页入口

2026-12-07 在 `worktrees/cocraft-m0` 的 `feat/m5-co-building` 验证。基线为 M4 合并点 `a86fc0a`。共同目标与采用 CAS 的前一批证据见 [M5-45/46/56](m5-goal-and-adoption.md)。

| 编号 | 实现与验证范围 |
| --- | --- |
| M5-47～49 | 公开 Room 的任务以独立业务对象存储。领取、交还、参与、反馈、完成与取消由房间成员命令推进，使用任务 revision 防止丢失并发更新。任务可关联多个公开 Run、已公开的人工版本和 AI 候选。已用真实 HTTP/SSE 验证权限、同号重试、多人领取及进程重启。 |
| M5-50～51 | 从采用版、候选或历史版本进入同一个共创表单，选择 AI 改版、手工贡献或带入私人工作区。手工贡献无需模型或创建私人会话。公开阶段默认显示当前采用版和候选，贡献后只产生候选，由授权成员显式采用。 |
| M5-52～53 | 「房间进展」展示目标、采用版、开放任务和最近贡献，可按原版本回看。版本反馈归属固定 ID，作品变更后仍留在原版本。贡献投影读取业务事件与版本记录，按基线计算内容新增和删除行数。已知的 AI 协助只显示来源类别，不公开私有会话、Run ID 或提示词。 |
| M5-54 | 已在隔离 Hosted 实例验证 Markdown 切片。甲建基线，甲发起 AI 改版，乙同时提交人工候选。乙反馈后甲采用 AI 候选，甲退出订阅，丙加入后基于采用版提交下一版。两个原候选和基线均可回看。 |
| M5-01～03 | Hosted 1 首页复用建房、邀请、最近房间和私人对话入口，并显示当前账号正在参与的任务。统一 Composer 支持带图片引用指定版本并发送明确的 Room AI 请求。共同目标示例预填开房表单，个人示例打开可编辑的对话草稿，用户发送后才调用模型。 |
| M5-05 | 单独的个人会话和 Room 工作区都复用 `rooms.private_chat=1`，工作区通过 `room_workbenches(room_id,user_id,chat_id)` 关联父房间。普通 Room 有成员、公共事件和版本关系。私人工作区持续校验当前父房间 ACL，公开作品仅通过领域服务提交。Local 延续独立入口和存储。 |

## 接口与升级

- Room 任务写入和公开任务事件在同一 SQLite 事务提交，随后发布。首页任务查询依当前成员角色和本人关联关系筛选。降为旁听仍可读公开作品，立即释放直接编辑租约并停止写入。
- 版本反馈通过授权作品详情读取。Room SSE 推送内容 revision 供客户端刷新。事件游标、内容 revision、任务 revision、Run seq 和 Room 上下文水位维持各自作用域。
- Hosted 1 在启动时创建三张独立的任务表。宿主 `user_version` 保持 10，Harness schema 保持 5。实测在含有任务、作品和反馈的同一 SQLite 库上执行 1→0→1。关闭态旧作品仍可读，重新开启后任务和反馈恢复展示。
- 手工贡献继续通过 Room 领域服务写入现有作品版本。保留旧作品比较、收藏和 CAS。房间的兼容 AI 作品操作与显式 @CoCraft AI Run 都固定授权基线。兼容作品操作进入统一 Runtime 仍是 M5-06 的工作。

## Gate 范围

- G5-4、G5-8 与 G5-9 已有 Markdown 切片的验收证据。候选并行、授权采用、采用 CAS、私有草稿隔离、进展、开放任务和人工/AI 贡献来源均有服务端回归。Room R2/R3 继续独立验收。
- 本批之后的 M5-04/06/07 见 [创作 Agent 与运行入口](m5-creation-runtime.md)。真实图片、网页、文档产物及其余 G5 仍待后续。非技术成员试用需要实际参与者。自动总结仍遵循 ADR-004 的现有采用规则。
- 全部模型验证使用本机模拟网关和临时 SQLite。实现复用项目现有 Composer、作品比较和领域服务。设计参考 [assistant-ui Composer](https://github.com/assistant-ui/skills/blob/main/assistant-ui/skills/primitives/references/composer.md) 和 [GitHub 版本审阅](https://docs.github.com/en/enterprise-cloud%40latest/pull-requests/how-tos/review-pull-requests/reviewing-proposed-changes-in-a-pull-request)。

## 验证命令

- `pnpm test` 通过 535/535。定向证据位于 [Markdown 共创与 Composer](../../server/test/hosted-m5-co-building.test.mjs)、[任务状态与权限](../../server/test/hosted-m5-tasks.test.mjs) 和 [采用 CAS](../../server/test/hosted-m5-adoption.test.mjs)。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 和外层 `make audit` 通过。构建有分包大小提示，外层审计报告 4 项既有警告。
- `COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-continue-browser` 通过 46 项，桌面及 320px 核对首页、任务、版本反馈、带图引用和房间进展。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-continue-legacy` 通过旧入口 14 项。
