# M1 与最新主干集成验证

2026-12-03，用户明确授权提交、推送、合并并拉取最新代码。

M1开发提交为 `032db31`（`feat: 完成 M1 统一聊天内核与双人共创验收`），93个文件。提交时另清理4个新文件的尾部空行，不改变运行行为。随后在功能分支显式合入 `origin/main=7548e1a`，包含 `4ad4c63` 作品版本对比/候选收藏及 `7548e1a` Room产品设计提案。自动合并无冲突，双方内容保留。没有覆盖其他代码副本、修改数据库或进入M2。

组合后的验证均通过：

- `pnpm test`：447/447，0失败、0跳过。
- `pnpm build`、`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`。
- 新Runtime Chrome16项、旧链路14项，共31张截图，无浏览器运行时异常；[机器记录](m1-integration-ui-browser.json)。双账号并发公共归因、第三账号拒绝、私人隔离、滚动/输入、长历史和窄屏聊天继续通过。实际核看320px公共聊天截图。
- `git diff --cached origin/main --check`：M1相对目标主干无空白错误。上游Room提案原有两行Markdown双空格换行保持原文，不借集成改写。
- 依赖锁文件未变化；没有追加真实模型费用或修改默认开关。既有>500kB构建提示仍在。

截图位于 `/private/tmp/cocraft-m1-merge-ui` 与 `/private/tmp/cocraft-m1-merge-ui-legacy`；临时服务、数据库和Chrome进程由脚本清理。M1原阶段验收见[最终G1报告](m1-final-gate.md)，其中“未提交/推送”“暂不合远端”是当时状态，本次新授权已允许主干集成及发布。实际合并SHA与PR状态以GitHub记录为准。

生产部署未包含在本次授权范围内；默认 `HARNESS_ENABLED=0`。真机/Safari/S3/生产规模及M2恢复机制等边界继续保留，不因代码合并而视为验证完成。
