# M4 验收

2026-12-04 开始实施，2026-12-07 在 `worktrees/cocraft-m0` 复验。分支 `feat/m4-context-models-and-agents` 基于重新拉取的 `origin/main`（`aa6df44`）。服务端和浏览器场景使用隔离 SQLite、回环 HTTP/SSE、模拟模型和模拟工具。

| 批次 | 实现与证据 |
| --- | --- |
| M4-01～04 | 统一 ContextProvider、按来源分级、组装前和模型调用前复核权限。M4 Run 冻结任务和分支端点、Room 组装水位、采用及版本引用、Agent/Skill/模型配置。强杀后用同一 Run 恢复，改变 Room 采用版与追加讨论均不会改变原输入。[首批记录](m4-context-sources.md) |
| M4-05～08 | 模型窗口、输出、工具 schema、图片估算和续步协议合计预算。逐步保留输入构成、预警和来源引用。长历史压缩为带消息 ID 的原句摘录并保留原历史，优先提取约束、决定、待办与版本引用。长工具结果保留配对，以 ToolCall ID 引用。固定作品、技能和附件继续使用原授权读服务，需留存的大型连接工具结果与完成事件同事务加密保存。ContextSnapshot 记录历史 ID/seq、文件 ID、预算、摘要方法及来源，Run 定义记录模型与 Skill 版本。 |
| M4-09～10 | SQLite FTS5 trigram 索引按会话和作品授权查询，短词在同一授权范围内做字面检索。私人会话或工作区任务记忆显式填写、默认关闭，支持查看、关闭及清空。已固定的记忆被关闭或清空时，后续模型调用停止使用该输入。 |
| M4-11～17 | 区分 LiteLLM 对话、兼容对话和本地图片协议。已配置模型按会话、个人选择和能力校验，模型或 Agent 缺少能力则给出 422 解释。个人平台模型可通过 `COCRAFT_DEFAULT_ALTERNATE_MODELS` 声明同网关备选项，在发出模型请求前按能力选择。显式选择不兼容时会拒绝，收到 429 后保留分类并结束原 Run。沿用现有网关连接测试，使用供应商报告的 token 和显式 USD 费用。Embedding 延后。 |
| M4-18～22 | Chat、Room、Workspace、Image 定义和能力映射。受信启动代码可注册六种 Hook，模型预算只能降低，改写的工具参数重新经 schema 和授权校验。个人 Agent 高级设置及 Room AI 参数接入现有设置页面。复验证明更新 Agent/Skill 后原 Run 可以在同一授权连接上续步。 |
| M4-23～25 | Room 领域服务提供共享目标、采用版本、进行中的公开操作及待采用候选。私人工区接续时固定版本与授权事实引用，发生变化显示过期提示。发布关联 AI 草稿时复用已固定的基线，拒绝悄悄切换到新主线。进展由已确认事项、公开操作和作品状态生成，展示可回到原消息或版本。 |

## G4

| Gate | 结果 |
| --- | --- |
| G4-1 | 通过。170 条长历史后仍回填较早明确约束，保留当前目标、原始历史及工具调用和结果配对，模型成功交付。 |
| G4-2 | 待真实验收。模拟矩阵覆盖 OpenAI Chat、OpenAI-compatible、工具续步、视觉附件、取消、过滤、结束原因、供应商用量和 Local 生图。两类真实模型需要各自测试账号及调用授权，本次只使用模拟网关。 |
| G4-3 | 部分通过。个人、公开 Room、私人工区和作品读写隔离已实测。提交接口拒绝客户端伪造调度触发。真实 Scheduler 上下文没有可运行入口，待 M6 单独复验。 |
| G4-4 | 通过。在真实进程强杀和设置更新后接续原 Run，继续使用原 Agent 指令、输出上限和授权的 Skill 版本。配置、审计响应和运行事件未发现明文网关密钥。更换连接地址或凭据时保留原安全失败边界。 |
| G4-C1 | 通过。新成员从授权进展读取确认目标、采用版、待完成操作和候选。工作区固定原输入，目标及采用版变化后报告过期，发布仍带原基线。公开上下文模型请求中没有私人工作区内容。 |

## 命令、升级与回退

- `pnpm test` 通过 529/529。Web 类型、Harness 类型、构建、Git diff 检查及外层审计通过。构建有分包大小提示，外层审计报告 4 项既有警告。
- Chrome 开启态通过 38 项，覆盖桌面、320px、任务记忆长文本、设置和进展弹层。命令为 `COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m4-browser`。旧入口通过 14 项，命令为 `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m4-legacy-browser`。
- 静态验证命令为 `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 以及外层 `make audit`。
- `node --test scripts/validate-m4-upgrade.mjs` 用归档的 M3 合并点创建非空库，验证 Harness 4→5、原 v4 活动 Checkpoint 续跑、宿主版本 10、FTS 索引回填、M3 关闭态代码读取历史、重新开启和恢复 M3 独立备份。旧可执行文件的 Harness 1 要从升级前备份启动。

## 模拟模型兼容矩阵

| 入口 | 已覆盖能力 | 证据 |
| --- | --- | --- |
| Hosted 个人与工作区，OpenAI Chat | 文本流、按能力选择默认或备选模型、图片资料工具、授权工具续步、429、取消、结束原因、token 和费用 | [M4 回归](../../server/test/hosted-m4-context.test.mjs) · [模型单步验收](../../server/test/harness-model-adapter.test.mjs) |
| Hosted 公开 Room，OpenAI-compatible | 公开提问文本、附图、工具调用与结果配对、仅向同 Room 读取权限内资料、供应商签名在在线续步中保留 | [Hosted 入口验收](../../server/test/hosted-harness-entry.test.mjs) · [模型单步验收](../../server/test/harness-model-adapter.test.mjs) |
| Local，OpenAI Images | 生图与图片编辑协议及现有入口 | [桌面 HTTP 验收](../../server/test/foundation.test.mjs) |

Room ContextProvider 只通过领域读接口取资料。私人草稿、候选、公开版本和采用事务继续由 Room 业务服务维护。房间业务 rev、Room 事件 seq、单 Run seq 和现场投影序号保持各自作用域。Room R2/R3 保留独立验收。

[AI SDK ModelMessage](https://ai-sdk.dev/docs/reference/ai-sdk-core/model-message) · [SQLite FTS5](https://www.sqlite.org/fts5.html) · [LiteLLM Spend Tracking](https://docs.litellm.ai/docs/proxy/cost_tracking)
