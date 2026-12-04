# M3-01～03 工具定义、注册与执行入口

后续工具执行、授权策略与审批挂起见 [M3-04～13 验收](m3-read-tools-and-approval.md)。

2026-12-03 在 `worktrees/cocraft-m0` 从 M2 合并点 `2bd13af` 验证。现有单步模型循环保留调用权，模型适配器只暴露从 ToolRegistry 筛出的名称、描述和输入 schema。继续使用 AI SDK 的描述与执行分离机制。[AI SDK Tool Calling](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)

| 编号 | 验收 |
| --- | --- |
| M3-01 | 定义保存稳定 ID、版本、模型名称、Zod 输入和输出、来源、风险、权限、超时、重试、幂等与并行元数据。并行标记限幂等只读，重试和超时调度由 M3-06/07 接入。 |
| M3-02 | 注册按 ID 和版本拒绝重复，规范化模型名并拒绝跨 ID 冲突。发现按 Agent 能力和当前用户权限取交集，支持固定版本，既有发现快照不受后续注册影响。Hosted 模拟网关实测缺任一授权便看不到能力。 |
| M3-03 | `load_skill` 经 ToolExecutor 验证参数、重查授权、判断审批、提交执行意图、读取、检查输出、提交结果摘要后回填模型。测试覆盖无效参数、撤权、需审批时停止、持久化失败不调用以及无效输出不提交。真实 SQLite 验证逐项状态和摘要在后续模型调用前已提交。 |

## Room 接入

R1 私人 Run 可复用同一工具入口与 Checkpoint。个人 Agent v2 在技术配置中显式声明 `cocraft.load_skill`，M2 的个人 v1 检查点根据原授权继续读取技能。公开 Room Agent 继续使用现有鉴权和 `@CoCraft AI` Run 路径。R1-08/09 的附件和作品读取待 M3-08 接入授权领域服务；发布、采用及审批绑定待 M3-32～35。Room 产品继续使用现有作品版本对比、候选收藏及独立房间游标。

## 复验、升级与回退

- `pnpm test` 487/487，通过。包含 Hosted 真实 HTTP 模拟网关、M2 四个强杀恢复点、M2 个人 v1 运行快照夹具、SQLite 意图/结果提交、公开投影和撤权。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build` 与 `git diff --check` 通过。构建保留依赖注释和分包体积提示。
- 首批沿用原持久记录格式，宿主 SQLite 仍为 10，Harness 仍为 2。全量回归包含旧库启用、Hosted `1 → 0 → 1`、旧入口和 Local 明确拒绝 `1`。M2 的 v1 Agent 快照配合同格式检查点可由 M3 重启续步。

已实测 `load_skill` 的模型→工具→模型路径。M3-04/05 的结构化投影和规范化 ToolCall 审计仍待验收。M3-12～17 的审批记录、跨进程接续、拒绝回填和界面，以及 MCP、Room 写入和 G3 整体仍待后续批次。
