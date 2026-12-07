# M5 创作 Agent 与运行入口

2026-12-07 在 `worktrees/cocraft-m0` 的 `feat/m5-co-building` 验证，使用隔离 SQLite、本机 HTTP/SSE 和模拟网关。前一批证据见 [建造任务与 Markdown 房间](m5-co-building.md)。

| 编号 | 实现与验证范围 |
| --- | --- |
| M5-04 | 个人问答、私人工作区与公开 @CoCraft AI 复用各自的 Agent 定义。成员显式发起作品、更新笔记或确认一项结构化建议时，经当前 Room 权限和模型能力校验后由创作 Agent 执行。直接发起的作品沿用发起人的已授权模型，公共建议确认沿用房间模型。遇到影响作品的缺失信息由聊天 Agent 追问。 |
| M5-06 | Hosted 新路径复用持久队列、租约、fencing、额度及 Run 事件。作品操作固定讨论来源和作品基线，经旧 Room 内容入口投影成候选；采用继续走业务服务和 CAS。Local 聊天复用 RunManager、RunExecution、ToolExecutor、SQLite 和原 UIMessage SSE，桌面认证、技能、图像端点和会话结构延续现有契约。 |
| M5-07 | 新公开 Run 用 `suggest_room_operation` 提交建议。工具只产生待确认记录。改版只能引用本轮授权的固定版本，工具提交的参数、私有历史和工具详情继续受权限保护。成员确认后才执行业务操作。新路径把模型正文中的旧 marker 当普通正文，已持久化的历史建议仍可确认。 |

## 开关与恢复

- Hosted 需同时设置 `HARNESS_ENABLED=1` 和 `COCRAFT_HARNESS_ROOM_OPERATIONS=1`。第二项默认 0，关闭后新作品和笔记请求走旧链路，历史候选和建议仍可读。Hosted 用户问答与工作区仍受原 `HARNESS_ENABLED` 控制。自动参与和自动总结保留既有机制。
- Local 在 `HARNESS_ENABLED=0` 下可设置 `COCRAFT_HARNESS_LOCAL_CHAT=1`。独立开关默认为 0，首次开启把 Harness 1～5 表创建到原 `workspace.sqlite`，不改变 `user_version`。切回 0 继续读取已投影的历史和图片。旧二进制无法识别新 Run 契约，运行数据随原库单独备份。
- Hosted 模拟强杀发生在作品模型 Step 已提交、业务候选投影尚未完成的窗口。过期租约交接后原 Run 完成，候选只写一次，模型未重发。切换开关前生成的旧 marker 建议在重启启用后可正常确认。
- Local 保留断开即停止的桌面聊天语义。已完成但尚未投影的回复可在启动时补齐。进程中断留下的活动 Run 不会在启动时重发模型。原持有者的租约过期后，显式重试才结算旧 Run 并关联新 Run。取消后的部分正文不写入个人历史。

## 验证命令

- `node --test server/test/hosted-m5-creation-runtime.test.mjs server/test/foundation.test.mjs` 覆盖模型能力与作用域、授权基线、幂等确认、候选不自动采用、历史建议、强杀恢复以及两种 Local 聊天模式。
- `pnpm test` 通过 538/538。Web 类型、Harness 类型、构建、`git diff --check` 与外层 `make audit` 通过。
- `COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-runtime-browser` 通过 47 项。Chrome 320px 和桌面验证结构化建议卡片、成员确认和候选展示。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-runtime-legacy` 通过旧 Hosted 入口 14 项。

复用现有 AI SDK 模型桥接与项目内工具执行器。M5.2 的 Artifact 文件、真实图片和网页创作及 G5 全门槛仍单独验收。Room R2/R3 不随本批完成。[AI SDK 工具调用](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)
