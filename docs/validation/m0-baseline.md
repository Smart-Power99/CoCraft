# M0-01～M0-07 审计与回归基线

本页保留初始批次的历史结果；M0最终状态及M0-07/26阶段范围纠正见[最终验收](m0-final-gate.md)。旧日志是临时文件，可能已被清理或后续运行覆盖；以测试源码、本页历史数值及最新报告为准。

2026-12-02，基线 `f3e8c63`，分支 `chore/m0-audit-baseline`。实施位置为独立 `worktrees/cocraft-m0`，原两个脏工作区未修改。只处理本批，没有推进 M0-08 或 M1，没有提交/推送。

## 交付与验收状态

| ID | 状态 | 证据 |
| --- | --- | --- |
| M0-01 | 完成 | [环境、锁文件和命令](../architecture/current-flow.md)；安装后的 package.json 版本与 lock importer 一致 |
| M0-02 | 完成 | [Hosted/Local/Room/Workspace/生图链路](../architecture/current-flow.md)，并补出独立自动总结路径 |
| M0-03 | 完成 | 同文模块职责表，指定八个路径全部存在；清单实际在根目录 |
| M0-04 | 完成 | [真实函数迁移表](../architecture/function-migration.md)，包括闭包函数、公开方法、调用方与旧协议策略；本轮未迁移函数 |
| M0-05 | 完成 | 消息树/作品树、v10 表结构、ACL、额度、附件、SSE 回放审计及缺口记录 |
| M0-06 | 完成 | 复用完整既有测试，新增双人 HTTP/SSE 垂直切片，全部使用临时库/本机模拟模型 |
| M0-07 | 部分完成，清单不勾选 | 独立分支、只读备份、恢复流程、开关禁用态及拒绝后恢复旧链路已验证；尚无 Harness，新旧链路完整切换未验收 |

入口：[现状调用链](../architecture/current-flow.md) · [函数迁移表](../architecture/function-migration.md) · [技术决策](../architecture/harness-adr.md) · [备份与回退](../runbooks/m0-backup-and-rollback.md)。

## 初始基线

环境：Node `v26.0.0`、pnpm `11.25.0`。`pnpm-lock.yaml` SHA-256：`b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73`。本轮未改锁文件、依赖或 UI。

| 命令 / 检查 | 真实结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 通过，286 packages，从本机 store 复用，无版本重算 |
| 首次 `pnpm test`（受限沙箱） | 退出 1，81 项中 16 通过/65 失败；本机 `listen EPERM`，不能视为产品回归结论 |
| 原始 `pnpm test`（允许本机监听） | 退出 0，81/81 通过，0 skipped/failed，约 14.15 秒 |
| 原始 `pnpm build` | 退出 0，server bundle、web typecheck、Local/Hosted Vite 构建通过；有 >500kB chunk 提示 |
| 安装版本核对 | 初次 `require('<package>/package.json')` 因 assistant-ui 不导出该路径失败；改为读取 node_modules 中实际 manifest 后全部核对通过 |

原始测试日志：本机 `/private/tmp/cocraft-m0-baseline-test-network.log`；受限沙箱失败日志 `/private/tmp/cocraft-m0-baseline-test.log`；原始构建日志 `/private/tmp/cocraft-m0-baseline-build.log`。这些是临时文件，长期证据以本记录和可重复命令为准。

## 场景与可重复命令

仓库根目录执行 `pnpm test`，无需真实模型、网关凭据或生产数据库。需要允许本机 HTTP 监听。需要单独复验时，在 `server/` 执行表中的命令；所有文件也包含在完整测试中。

| M0-06 场景 | 现有自动化证据 / 定向命令 |
| --- | --- |
| 普通流式聊天、分支与模型异常 | `node --test test/hosted-ai.test.mjs`；核对持久正文、当前分支上下文、重试和错误结算 |
| 群聊显式/主动触发、建议确认 | 同文件「AI 组装房间历史」「群聊助手可主动回复」；`hosted-room-agent.test.mjs` 校验管理员配置 |
| Skill 调用 | 同文件：手选、自动≤6000内联、>6000工具两步、disabled；Local 的 `foundation.test.mjs` 也断言 load_skill 和第二步正文 |
| 停止生成 | 同文件：原发起人/房主、并发逐回复停止、思考阶段停止、保留内容/次数；Local foundation 验证 HTTP 断开导致上游取消与不保存部分 assistant |
| 图片生成/编辑 | `node --test test/foundation.test.mjs`；真实调用本机模拟 `/images/generations`、`/images/edits`，核对 BLOB、引用与重启；Hosted 图片测试只覆盖上传/视觉输入 |
| 作品版本修改 | `hosted-ai.test.mjs` 的 operation、私下发布、直接编辑；`hosted-room-content.test.mjs` 的采用/撤回/分支详情；旧基线和新版本均保留 |
| 双人最小共创 | `node --test test/hosted-m0.test.mjs`：私人工作区404、私有标记不入公共上下文、两端公开回复归因、同基线两个在途候选、两端收到终态、授权采用、重启保留、贡献者离开后旧贡献仍可读 |
| 房间权限/重连 | `node --test test/hosted-rooms.test.mjs test/hosted-message.test.mjs test/hosted-events.test.mjs`：移除成员断流、viewer 禁写、60条并发消息、重放与 reset |
| 自动总结既有行为 | `node --test test/hosted-auto-summary.test.mjs test/auto-patch-editor.test.mjs`：独立调度/额度、补丁重应用、自动采用/撤回；保留现状，不当作未来人工采用契约通过 |
| 备份与恢复保护 | `node --test test/m0-safety.test.mjs test/hosted-admin.test.mjs`：WAL快照、版本/rowid、拒绝覆盖、旧库不迁移、Local/Hosted恢复、HARNESS_ENABLED 检查 |

## 本轮变更与验证

1. M0-01～05 新增三份 architecture 文档。先核对源码和初始 81 项基线，不修改业务行为。
2. M0-06 新增 `server/test/hosted-m0.test.mjs`。单独执行 1/1 通过；未引入测试库或假接口。
3. M0-07 抽取 `server/src/shared/sqlite-backup.mjs`，Hosted CLI 保留原参数并绕过迁移；增加通用 `scripts/backup-database.mjs` 和 `m0-safety.test.mjs`。在 `shared/env.mjs`、Hosted/Local 启动及开发脚本加入开关保护，`.env.example` 写明默认0。测试 helper 显式用0，避免开发环境开关污染旧链路测试。第一轮定向 `m0-safety + hosted-admin + hosted-m0` 6/6 通过。

最终验证（在增加开关拒绝后恢复0、损坏源库失败清理用例之后）：

| 检查 | 真实结果 |
| --- | --- |
| `pnpm test`（允许本机监听） | 退出0，**86/86通过**，0 failed/cancelled/skipped，约14.58秒；相较初始81项新增5项顶层测试 |
| `pnpm build` | 退出0，类型检查和服务端、Local/Hosted构建通过；沿用原先 >500kB chunk 提示 |
| `git diff --check` | 退出0 |
| 本批 CoCraft 文档本地链接检查 | 8个文件、21个本地链接，全部存在 |
| harness `make audit` | 退出0，PASSED；检查33个Git仓库、572个本地Markdown链接；保留4条范围外警告（animal-island-ui核验日期、PixelFluxUsbGrant三处生成目录） |

最终原始日志位于本机 `/private/tmp/cocraft-m0-final-test.log`、`/private/tmp/cocraft-m0-final-build.log`。

实际变更文件归组：

| 范围 | 文件 |
| --- | --- |
| 任务与文档 | 根v2清单、`README.md`、`docs/DEPLOY.md`、`docs/architecture/current-flow.md`、`function-migration.md`、`harness-adr.md`、本报告、`docs/runbooks/m0-backup-and-rollback.md` |
| 备份 | `server/src/shared/sqlite-backup.mjs`（从CLI抽取职责）、`server/src/hosted/cli.mjs`、`scripts/backup-database.mjs` |
| 开关 | `server/src/shared/env.mjs`、`server/src/hosted/main.mjs`、`server/src/local/main.mjs`、`server/scripts/dev-hosted.mjs`、`.env.example` |
| 测试 | 新增 `server/test/hosted-m0.test.mjs`、`m0-safety.test.mjs`，调整 `hosted-helpers.mjs`、`foundation.test.mjs` 的测试环境开关 |
| harness知识记录 | `docs/projects/we-family.md`、`docs/inbox/2026-12-02-cocraft-m0-baseline.md`（位于harness，不在CoCraft仓库） |

## Gate、风险与下一批

本批没有标记任何 G0 Gate 完成：G0-1/2 缺 Run 状态机与≥20组不可变事件回放；G0-3 的本机旧功能回归有证据，但只覆盖当前模拟环境；G0-4 的审计文档已交付，不代表整个 Gate 或 M0 完成；G0-5 的 Run 多人契约尚未实现。

已证实的主要风险：采用无 CAS；自动总结会自动改采用版；已启动任务缺少撤权后写入重检；硬崩溃丢失未持久化输出；贡献只粗分 manual/auto；SSE 当前行回放不等于事件日志。详见现状与 ADR。本轮保留行为，不扩大到无关修复。

未验证：真实模型、真实 S3 备份、线上数据库/数据量、微信/Safari/手机、桌面包、真实双人非技术用户测试；Node 24 最低版本未执行。这些不由本机模拟测试替代。没有 UI 修改，未启动视觉改版流程。

下一批范围仅 **M0-08～M0-14**：

- 在实际 `server/src/harness/` 建立被测试使用的 schemas/core/models/events/persistence 边界；不预建大量空壳。
- 按已核验的 v10 字段和三图分离规则定义配置、Run/Step/ToolCall/MessagePart/Event/Checkpoint/Usage、runtime/repository/executor 接口及安全错误。
- 身份取自认证、Room/个人可见性、业务基线引用、旧 text 协议在契约中明确；密钥不进入快照。
- 不改 UI、不升级 SDK、不迁移普通聊天、不新增生产表或启用 Harness；相关代码迁移仍等待完整 G0。

后续仍在 M0 内依序执行15～19状态机、20～26持久化/备份升级验收、27～31共创事实源与双人契约；本轮不实施。实际新链路及 M0-07剩余切换验证放在具备实现后执行，不能用空开关勾选。
