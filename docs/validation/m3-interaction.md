# M3-14～19 审批、补充信息与 Skill 目录

2026-12-04 在 `worktrees/cocraft-m0` 的 `feat/m3-tools-and-policy` 继续开发。本批使用独立临时 SQLite、Hosted 真实 HTTP/SSE、模拟网关和受控读工具。[上一批验收](m3-read-tools-and-approval.md)

| 编号 | 实测结果 |
| --- | --- |
| M3-14 | 私人 Run 审批仅向发起者开放。批准和拒绝在同一 Run 回填模型，过期和取消结算工具及步骤。并发重复批准只执行一次。审批落库后、重新入队前强杀进程，重启扫描可接续。 |
| M3-15 | 审批绑定工具版本、参数哈希、资源、执行主体与期限。提交批准和实际执行前重查可用范围。恢复前改动目标版本、移除父 Room 成员权限或使预留预算失效，工具没有执行。 |
| M3-16 | 私人 `request_input` 用同一工具入口。文本、选项和布尔值严格校验，答案存入私有检查点。普通追问直接作为模型回答。重复同一答案按幂等处理，重启后可继续原 Run。 |
| M3-17 | 在原有聊天输入区上方展示审批和补充表单。默认折叠调用标识、资源类型和期限。审批卡解释读取用途和费用。Chrome 实测桌面及 320px、键盘焦点、刷新后批准和拒绝、补充表单提交及继续生成。 |
| M3-18 | Hosted 1 的技能内容作为模型资料传递，工具返回保留工具角色，附件按资料处理。实测 SKILL.md 声称已批准时仍挂起，公开 Room 不获发私人审批工具，作品返回的越权指令不能开启工具或访问另一房间。真实远程网页、MCP 返回和写入在 M3-30 实测。 |
| M3-19 | 复用 YAML frontmatter 解析与已有 `/api/skills`、账号技能偏好。Hosted 1 目录增加声明版本和当前账号启用状态，正文和服务器路径留在受控目录。目录名由原解析器校验。 |
| M3-20 进行中 | Hosted 私人 Run 自动选择首先收到摘要，短技能同样由 `load_skill` 加载，手选直接使用选定正文。当前两次模型调用依次用于选技能和最终回答。引用资源的独立读取需要额外的模型续步、预算与 Checkpoint 验收。公共 Room 的技能资料已移出系统提示，渐进加载待接入。 |

## Room 契约

私人工作区沿用当前私有 Run 和认证主体。读取父 Room 时会重查成员权限，附件与固定作品版本继续复用 R1-08/09 和 R2-10/12 的同一读入口。审批决定和表单提交使用各自的 Run 子资源。表单内容、工具参数和审批详细信息保留在私有范围，公开 Room 投影仍走既有白名单。后续发布、候选和采用由 M3-32～35 与 Room R2 联调，采用需重新校验固定候选、当前授权及 `expectedHead`。

## 复验、升级与回退

- `pnpm test` 通过 516/516。审批、表单、工具边界和旧恢复测试走本机模拟网关。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 和外层 `make audit` 通过。构建保留现有包体积告警，外层审计保留 4 项既有警告。
- `COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-interaction-chrome` 通过 32 项。 `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m3-legacy-chrome` 通过 14 项。
- `node --test /private/tmp/cocraft-m2-v3.nyINVr/verify.mjs` 从 `2bd13af` 的真实非空 M2 库复验 v2→v3、同库 Hosted `1 → 0 → 1`、旧入口读取和 M2 备份恢复。M3-14～19 复用已有迁移 v3，表单保存在现有 Checkpoint。
- G3-2 通过。剩余 G3 项继续等 Skill 引用、MCP 及 Room 协作工具的实测。

Skill 资料按摘要、正文、引用资源渐进披露，沿用现有解析器和 YAML 依赖。[Agent Skills 格式规范](https://github.com/agentskills/agentskills/blob/main/docs/specification.mdx)
