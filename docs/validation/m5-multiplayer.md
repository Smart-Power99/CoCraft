# M5.5 多人共创

2026-12-08，继续在指定 `worktrees/cocraft-m0`、`feat/m5-web-doc-creation` 开发。M5.4 的已验收未提交改动完整保留。本轮只读执行 `git fetch origin --prune`，确认 `HEAD=origin/main=85b525d`、提交差异 0/0；没有对有改动的工作区执行 pull、reset 或覆盖。没有修改其他副本，没有提交、推送、合并或部署。

M5-32～38 复用既有 Room 成员、邀请、业务版本、候选、采用 CAS、Run 与持久 SSE。没有新增依赖或并行权限系统。范围为 Hosted 本机模拟验收；G5 和 Room R2/R3 发布 Gate 继续分别验收。

## 编号与实际交付

| 编号 | 实现与证据 |
| --- | --- |
| M5-32 | 复用并验收创建邀请、注册/加入、成员读写、降权、离开和撤权。房主独占作品采用；编辑可创作、分享候选、邀请；只读可查看公共作品与历史。离开后历史贡献保留，后续房间读取与文件下载拒绝。当前角色矩阵见下。 |
| M5-33 | 默认提及模式下，普通问题不调用模型；显式作品操作和 @CoCraft AI 沿既有 Runtime 执行。两项并行创作后等待超过自动问答调度窗口，模型调用仍只有两次，包含 @ 的 AI 输出没有自触发。管理员明确配置的问答自动模式仍有原来的问题筛选、最近消息和冷却限制；既有自动总结单独按 ADR-004 运行，本批未改其触发和采用规则。 |
| M5-34 | 公共输入不含成员的私人草稿或提示词，分享只提交确认的成稿。修复 Artifact 公共消息投影：历史事件可能引用私人 Run，不再向公共 SSE 返回该 `runId`；数据库内部审计关联保留。此规则同时覆盖实时推送、旧游标回放和关闭 Harness 后的回退读取。其他人的私人会话/Run 仍返回 404。 |
| M5-35 | 同一采用版上的两成员公开创作分别得到完整候选，旧版不改写、共同 head 不自动移动。候选由 Room 领域服务提交，只有房主可按 CAS 采用。创作者在模型生成期间被撤权后，迟到输出无法发布为 Artifact，其他成员仍可继续建设。 |
| M5-36 | 修复此前仅聊天 Run 进入 `activeRunViews` 的缺口：公开 operation/notes Run 现在进入房间快照和活动任务查询，提供真实状态、purpose、公开请求摘要，未完成文件正文不随活动摘要发出。持久 Room 事件在每批最后一个内容变更帧附带同一快照下的活动任务，重连不丢状态，也不对每条历史帧重复查询或复制整份列表。前端使用既有 `activeRuns` 状态，并去除与旧 pending 提示的重复显示；终态从所有会话同步移除。 |
| M5-37 | 实际 HTTP/SSE 与文件验证：成员讨论 → 指定原消息生成 HTML → 成员从固定版私人修改 → 明确分享候选 → 房主采用 → 新成员基于采用版继续，最后新 HTML 可下载。私人输入不进入公共续作请求，旧版完整可访问。 |
| M5-38 | 原消息引用使用 `sourceId`，成员建议仍是可追溯的原消息；房间讨论用 `quotedVersionId` 固定作品版本。反馈存于确切版本，采用指针改变后原反馈和聊天引用仍指向旧版，不移动到新采用版。复用现有消息与版本实体，没有增加重复的建议或评论系统。 |

## 当前角色矩阵

以下为本轮源码与真实 HTTP 校验的现行规则，不沿用 M0 历史报告中的旧权限结论。

| 操作 | 房主 | 编辑 | 只读 | 非成员/已离开 |
| --- | --- | --- | --- | --- |
| 公共历史、版本、文件下载、公共活动任务、订阅 | 允许 | 允许 | 允许 | 拒绝 |
| 公共发言、明确 AI 创作、候选发布、版本反馈 | 允许 | 允许 | 拒绝 | 拒绝 |
| 采用、替换采用、取消作品采用 | 允许，校验 head/CAS | 拒绝 | 拒绝 | 拒绝 |
| 创建编辑或只读邀请 | 允许 | 允许 | 拒绝 | 拒绝 |
| 撤销邀请 | 任意房间邀请 | 自己创建的邀请 | 拒绝 | 拒绝 |
| 改角色、移除其他成员、改共同目标或房间设置 | 允许 | 拒绝 | 拒绝 | 拒绝 |
| 主动离开 | 拒绝，沿用现有房主约束 | 允许 | 允许 | 不适用 |
| 别人的私人工作区、私人 Run、工具参数 | 拒绝，无房主特权 | 拒绝 | 拒绝 | 拒绝 |

个人工作区按登录账号独占，房间入口和分享重新验证父房间权限。只读成员可以保存自己独占的草稿，这不授予公开创作、分享或采用权限。离开不会删除历史贡献或私人数据；已知私人会话的独占访问与父房间读写是不同边界，引用原房间版本和分享仍须当前授权。

## 两处修复

`room-view.mjs` 原先从所有消息的 `data` 中白名单提取 `runId`。Artifact 来源可能是私人工作区或经私人审批的工具，因此公开事件暴露了一个内部标识，虽然其他成员读取该 Run 本来就被拒绝。现在 Artifact 事件始终保留版本与公开来源消息引用，私人 Run 关联仅留内部审计。`events.mjs` 在关闭 Harness 的回放/实时路径中也对这一类事件应用同一投影，不重写历史数据库。

`run-views.mjs` 原先排除了所有带 `purpose` 的 Run；这使网页、文档创作在刷新后只剩笼统 pending 文案。现在用已有 `Run` 与业务消息校验主体、会话和触发关系，在既有快照及持久 Room 流中返回真实状态。公共创作仅传公开请求摘要与运行元数据；私人 scope 不会因引用父 Room 而进入公共列表。没有引入新游标、轮询循环或任务事实源。

沿用项目已有服务级鉴权与事务模式，并核对 [OWASP 权限检查指引](https://github.com/OWASP/CheatSheetSeries/blob/master/cheatsheets/Authorization_Cheat_Sheet.md)及 [SQLite 隔离说明](https://www.sqlite.org/isolation.html)。两处缺口均先由临时库/实际 HTTP 测试复现，再修正共享投影。

## 验证记录

- `node --test server/test/hosted-m5-multiplayer.test.mjs`：5 项新增用例通过，覆盖权限矩阵、同基线并行、私人隔离、旧 SSE 回放、关闭态回退、活动状态重连、固定版本完整文件链路和迟到撤权。
- `node --test server/test/hosted-m5-multiplayer.test.mjs server/test/hosted-room-journal.test.mjs`：最终定向 10/10 通过。
- `pnpm test`：最终 **577/577** 通过，日志 `/private/tmp/cocraft-m55-tests-final.log`。包含 M5.4 的文件、质量、安全与下载回归。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`node --test scripts/test-room-lab.mjs` 和 `git diff --check`：通过。构建仍有既有分包大小和上游 Zod 注释提示。
- `COCRAFT_TEST_M55_ONLY=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m55-targeted-ui-final`：三账号隔离 Chrome **5 项、5 张截图通过**。1440px、390px 和 320px 核对任务不重复、刷新恢复、新成员读取、完成收敛、编辑无采用入口、房主采用与只读客户端同步。截图已检查，继续沿用现有布局和组件。
- `COCRAFT_TEST_M55_UI=1 COCRAFT_TEST_M54_UI=1 COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m55-integrated-ui-complete`：**72 项、69 张截图通过**，包含 M5.4 的真实文件下载与安全预览，以及本批三账号多人流程。
- `node scripts/validate-m5-images-ui.mjs /private/tmp/cocraft-m55-images-ui-final`：**8 项、6 张截图通过**。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m55-legacy-ui-final`：**14 项、14 张截图通过**。
- 外层 `make audit`：通过，4 条既有警告。

初次权限用例误把 SSE 初始化的 `auto` 帧当作撤权帧，浏览器用例也曾把编辑者自己的私稿 DOM 当成公共舞台；已分别改为等待实际 revoked 事件、检查公共舞台与另一账号。没有据此改动产品权限，也没有把失败运行记为通过。完整浏览器模块复用同一模拟网关，最后的调用计数已按本模块开始时的水位校验增量，避免把其他已完成批次的请求算作额外触发。

## 升级、回退与未验证边界

本批没有新增表、列或迁移，Hosted `user_version=10`、Harness schema=5。状态从原数据库派生；Room 事件只新增可忽略的公开 `activeRuns` 字段。保留默认关闭的 `HARNESS_ENABLED` 和 `COCRAFT_HARNESS_ROOM_OPERATIONS`，Local 继续原有边界。升级前仍应一起备份 SQLite 与对象文件。关闭后旧入口、作品与授权下载保留，历史 Artifact 回放不再暴露私人 Run 标识。旧前端忽略新活动状态字段，继续根据 contentRev 刷新内容；未承诺任意旧服务端二进制兼容。

所有模型请求来自本机模拟网关，没有本阶段真实模型或费用授权。真人协作观察、真实供应商行为、S3、真机/Safari/微信浏览器及生产负载未验证。M5-55/57～61、M5.6、G5 和 Room R2/R3 各自继续推进，不随这批本机验收关闭。
