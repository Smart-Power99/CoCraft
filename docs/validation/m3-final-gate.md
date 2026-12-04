# M3 最终验收

2026-12-04 在 `worktrees/cocraft-m0`、`feat/m3-tools-and-policy` 上验证。所有服务端和浏览器场景使用本机模拟模型网关、MCP 服务及临时 SQLite。[工具首批](m3-tool-entry.md) · [工具执行与审批挂起](m3-read-tools-and-approval.md) · [Hosted 审批和表单](m3-interaction.md)

| 编号 | 实现和证据 |
| --- | --- |
| M3-20/21 | Hosted 私人和公开 @AI 先获技能摘要，再读选定正文及授权引用。只有需要引用时才启用第三个模型续步，Checkpoint 记录两个工具批次。在第二批工具开始前强杀，原 Run 继续并保留第一批已提交结果。技能内容及声明引用的版本在 Agent 定义中由摘要固定，运行中更新后可以跨重启使用原版本。 |
| M3-22/23 | 管理接口复用认证和 Room ACL，支持个人私有、房主共享和管理员批准三种安装范围。卸载及停用让尚未执行的技能失去授权。安装接受有上限的 JSON 文本包，限定 SKILL.md 中声明的 `references/` 文本文件及其大小。实测拒绝 ZIP 和越界路径。 |
| M3-24/25 | 输入区支持自动选择和手选，内置网页设计、图像创意、文档撰写和内容改写。Chrome 实测在技能设置中安装测试文档、停用、启用和卸载。 |
| M3-26/27 | 使用 `@modelcontextprotocol/client@2.4.0`。本机协议服务验证协商、发现、调用、只读重连和写入断线。独立 STDIO 适配器使用本机模拟子进程验收，Local 应用继续使用既有入口。 |
| M3-28/29 | ToolRegistry 注册带连接和工具命名空间的快照。刷新通过配置 revision 及输入输出 schema 指纹防止旧调用切换目标。连接按认证用户及工作区隔离，凭据加密，入口及工具经部署级白名单授权。沿用既有公网地址、DNS 固定解析和拒绝重定向策略。 |
| M3-30/31 | HTTPS 策略在常规 Hosted 入口生效。HTTP 协议实测使用仅注入测试进程的回环传输。重复批准的写工具只执行一次，连接断开且效果未知时 Run 挂起。设置和 API 提供健康检查、启停、状态、工具列表及故障提示。 |
| M3-32/33 | 公开 @AI 可以读取当前 Room 的共享目标和授权作品。私人工作区通过既有 Room 服务发布候选和采用。批准发布要求编辑或房主权限，批准采用要求房主权限。公开 Run 保留只读能力。 |
| M3-34/35 | 审批绑定主体、期限、参数摘要、版本、基线和 revision，并在业务事务中重查 `expectedHead`。强杀后由旧入口改变采用指针，再重启原 Run，旧采用被拒。额度核对证实发起者各自出账，审批接续不会再收一次。 |

## G3

| 门槛 | 实测 |
| --- | --- |
| G3-1 | Hosted HTTP/SSE 上完成模型 → 工具 → 回填 → 最终回答，涵盖技能、附件、固定作品及 MCP。 |
| G3-2 | Chrome 刷新后批准或拒绝，同一个 Run 继续。批准提交后强杀可恢复，重复批准只执行一次。 |
| G3-3 | Skill 正文和引用按需加载。真实本机 MCP 只读、写入都经过 ToolExecutor。 |
| G3-4 | 跨房间访问、撤权、Skill 中伪造审批、工具返回中伪造授权均不能扩大权限。MCP 工具只按部署规则发现，远程返回保持工具角色并移除连接凭据。 |
| G3-5 | SQLite 审计保留审批决定、工具开始、结果未知和 Run 挂起。连接断开重启后保持待核实。Hosted 私人对话显示审批影响、权限错误或工具结果待核实信息。 |
| G3-C1 | 房间成员撤权、房主批准后更换主线均已实测。候选和采用使用不同工具、不同权限及现有 Room 版本服务。 |

## 升级、回退和命令

- `pnpm test` 通过 522/522。其中 `server/test/hosted-m3-mcp.test.mjs`、`server/test/hosted-m3-room-tools.test.mjs` 和 `server/test/hosted-recovery-m2.test.mjs` 覆盖后半段的新路径。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 和外层 `make audit` 通过。构建保留既有分包体积提示，外层审计保留 4 项既有警告。
- `COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-gate-chrome` 通过 34 项。旧入口用 `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-gate-legacy`，通过 14 项。真实 Chrome 在桌面及 320px 检查审批、技能设置和连接设置。
- `node --test /private/tmp/cocraft-m2-v3.nyINVr/verify-m3-v4.mjs` 用归档的 M2 合并点 `2bd13af` 创建非空数据库并备份，验证 Harness v2→v4、Hosted `1→0→1`、旧代码用关闭态读取历史及 M2 备份恢复。宿主版本仍是 10，原 Run 和事件序号保持一致，技能安装数据在重新开启后可见。

`COCRAFT_MCP_ALLOWLIST` 默认留空。启用的部署可用 JSON 数组标明精确 HTTPS 地址及获准工具，例如 `[{"endpoint":"https://mcp.example.com/mcp","tools":{"find":{"risk":"read","description":"查找资料"}}}]`。写入工具另需明确的 `effect`。用户凭据只通过自己的连接设置提交。Hosted 内置此阶段的 MCP 工具发现和执行，公开 Room 按现有域服务读取。

Room 产品 R2 与 R3 仍按各自 Gate 验收。M3 测试使用已存在的私人工作区、候选版本、采用指针和事件，不新增现场投影。外部副作用结果未知时停在原 Run，确认结果依赖外部服务的记录。若已批准工具结果无法从安全的现有来源重建，恢复会停止，避免为重建模型上下文再次执行该工具。

[Agent Skills 格式规范](https://github.com/agentskills/agentskills/blob/main/docs/specification.mdx) · [MCP TypeScript 客户端](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/packages/client/README.md)
