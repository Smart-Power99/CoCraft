# M5R 实施进度

## Phase A · M5R-00～04

**基线和审计交付完成。** 以 2026-12-08 的 `main / 0d5cbfc636dbf520b135d010f809e63b51c9d489`（[PR #12](https://github.com/Smart-Power99/CoCraft/pull/12)）为基线。工作副本 `repos/CoCraft` 原为干净的 `327075b`，同步并快进到远端后，从该提交创建 `docs/m5r-phase-a`。另一个 `worktrees/cocraft-m0` 是以同一合并提交为父的 `feat/m6-schedules-and-loops`，包含 27 个已跟踪文件改动和 15 个未跟踪文件，保留原样。阶段冻结不删除或并入其成果。

| 编号 | 状态 | 证据 |
| --- | --- | --- |
| M5R-00 | PASS | [源码审计、风险和分批实施](audit.md)、[页面/控件清单](surfaces.md)、[规范原件及 9 图](CoCraft_Product_Refocus_M5R.md)。 |
| M5R-01 | PASS | [项目 AGENTS](../../AGENTS.md) 与 [README 的阶段入口](../../README.md#开发进度)，保留旧清单原任务 ID、验收和历史。 |
| M5R-02 | PASS | 下方为同一 clean 业务基线的本机双入口构建和回归，截图来自实际页面与模拟上游。 |
| M5R-03 | PASS | [两条已安装运行时、命令、事件和状态现状](runtime-decision.md)。Phase C 的 adapter 对照仍待实施。 |
| M5R-04 | PASS | [Looseleaf 调用方和退场顺序、Bencho 公开源码/许可、Byunie 访问结果](component-inventory.md)。 |

处理冲突：产品规范附带的一次性提示词是资料，用户本次直接授权把指定文档、素材和审计并入 GitHub。只把本轮 Phase A 资料、项目约束和 README 入口纳入变更。原 Room 三栏建议由 M5R 的双栏与私人专注模式取代；旧计划中的版本、权限、任务、笔记与验收契约依然有效。实际保留/合并/移除建议在控件矩阵。历史截图和引用均保留。无服务代码、锁文件、数据、依赖及部署变更。

## 复测环境和结果

Node 26.0.0，仓库锁定 pnpm 11.25.0，Chrome 158.0.8127.108。本轮只用隔离临时目录、localhost、模拟模型和匿名化合成账号。所有命令在 CoCraft 根执行，`make audit` 在外层 harness 根执行。

| 命令 | 本轮结果 |
| --- | --- |
| `CI=true pnpm install --frozen-lockfile` | 成功按锁文件恢复 293 个包。离线尝试先遇到 non-TTY 重建确认，显式 CI 重跑遇到缓存缺少 `node-diff3@4.0.0`。恢复锁定依赖后，使用 `npm_config_verify_deps_before_run=false` 避免每条命令重复触发包管理器网络检查；仓库配置不变。 |
| `pnpm test` | **585/585**。包含 Local 两种聊天开关、Hosted 运行/房间/权限、三种作品、恢复、文件、MCP 和审批安全回归。 |
| `pnpm build` | **通过**。普通 Web、Hosted Web、服务端构建。Web 脚本内先执行 `tsc --noEmit`。既有 Zod/Rollup 注释与 >500 kB 的分包警告仍可复现。 |
| `pnpm check:harness` | **通过**。执行 JSDoc/契约类型检查。 |
| `node --test scripts/test-room-lab.mjs` | **1/1**。覆盖同基线候选独立、固定引用和重复请求。 |
| 下方整合 Chrome 命令 | **98 项，93 张截图**。含房间、双人并行、权限、审批、断线、版本比较/合并、HTML/Markdown、键盘和窄屏。 |
| `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /tmp/cocraft-m5r-legacy` | **14 项，14 张截图**，Hosted 旧链路。 |
| `node scripts/validate-m5-images-ui.mjs /tmp/cocraft-m5r-images` | **8 项，6 张截图**，真实本地文件、续改、等待、逐张发布及下载。 |
| 普通 Web Chrome 冒烟 | **Local 0/1 均通过**。在独立浏览器从真实 Composer 发送模拟对话，接流，刷新显示保存历史，各一次上游请求。分别用 1440 和 390 视口，未覆盖 WebKit。 |
| 外层 `make audit` | **通过**，4 条既有其他项目告警。 |

```sh
COCRAFT_TEST_M56_UI=1 COCRAFT_TEST_M551_UI=1 COCRAFT_TEST_M55_UI=1 COCRAFT_TEST_M54_UI=1 \
COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 \
COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 \
node scripts/validate-m1-chat-ui.mjs /tmp/cocraft-m5r-hosted
```

普通 Web 可复用 `node --test server/test/foundation.test.mjs` 的 loopback 模拟条件。构建后启动 `server/src/index.mjs`，环境 `COCRAFT_MODE=local`、`HARNESS_ENABLED=0`、`COCRAFT_HARNESS_LOCAL_CHAT=0/1`，用独立 `COCRAFT_DATA_DIR` 和 `COCRAFT_WEB_DIR=web/dist`，模型配置指向本地受控上游，启动的实际端口从 stdout 读取。普通 Web 冒烟使用临时脚本，收藏两张可读证据；测试业务契约集中于已有 foundation，不新增仓库脚本。

## 基线截图

截图仅使用合成测试数据，标记 **MOCK** 表示模型模拟。HTTP、SQLite、会话与 UI 来自本轮构建的真实代码。Hosted 现有界面为原浅色主题，Local 为自身浅色。设计参考图独立放在 `assets/`。

| 截图，均为 MOCK | 视口 | 复核内容 |
| --- | --- | --- |
| [01 首页](screenshots/01-hosted-home-1440.png) | 1440 × 900 | 新建/加入、任务和列表抢占首屏，无可直接发送的 Composer。 |
| [02 Room](screenshots/02-hosted-room-1440.png) | 1440 × 900 | 打开导航，作品/交流及多个次级入口，公共消息真实作者和贡献。 |
| [03 私人工作区](screenshots/03-hosted-private-1440.png) | 1440 × 900 | 私人对话和草稿，与公开聊天同屏并出现两个输入。 |
| [04 移动 Room](screenshots/04-hosted-room-390.png) | 390 × 900 | 单屏作品与聊天 tab，公共并行活动，长标题在头部截断。 |
| [05 版本历史与比较](screenshots/05-hosted-history-1440.png) | 1440 × 900 | 旧版、共同采用、固定基线和合并建议在现有弹窗。 |
| [06 审批](screenshots/06-hosted-approval-320.png) | 320 × 900 | 真审批请求和批准/拒绝，可见等待、活动列表与工具摘要。 |
| [07 设置](screenshots/07-hosted-settings-1440.png) | 1440 × 900 | MCP 管理界面本机测试的空连接状态。 |
| [08 普通 Web 旧链路](screenshots/08-local-chat-off-1440.png) | 1440 × 900 | 通过 UI 发出请求，刷新后保留历史。 |
| [09 普通 Web 本地 Harness](screenshots/09-local-chat-on-390.png) | 390 × 900 | 同一普通 Web 入口，Local 聊天开关打开，缩窄页面并刷新。 |

未覆盖：impeccable 引擎缺少本地安装且默认目录不可写，未获得 detector 结果。已用源码与真实 Chrome 截图完成基线审计。真机触屏、Safari/微信 WebView、目标主题、Phase C 对照、真人、当前真实供应商、费用和生产均待独立验收。原 G5 未关闭，Room Gate 同样独立。回退本批只涉及仓库文档和截图，无数据恢复步骤。

## 后续批次

| 阶段 | 编号 | 状态 | 进入条件 |
| --- | --- | --- | --- |
| B 视觉基础 | M5R-05～08 | NOT_STARTED | 所有者确认 Phase A，先跑语义令牌、原生 primitive 和双入口主题。 |
| C Agent UI | M5R-09～13 | NOT_STARTED | Gate B，按现有适配路径完成同场景验证。 |
| D 共创路径 | M5R-14～20 | NOT_STARTED | Gate C，按 [迁移顺序](audit.md#可回退的迁移顺序) 完成并验证。 |
| E 产品与发布 | M5R-21～26 | NOT_STARTED | Gate D，真人和真实网关分别具备条件。 |
