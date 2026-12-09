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

## Phase B · M5R-05～08

基线 `main / af9d04ca0b4734600c69e6df34b81c651c9c0bf2`，实施在 `feat/m5r-visual-foundation`。用户已确认开始 Phase B。本批保留现有页面路径和执行方式，先统一浏览器中可见的语义颜色、控件和主题。后续阶段处理 Agent 交互和共创路径。

| 编号 | 状态 | 交付与边界 |
| --- | --- | --- |
| M5R-05 | PASS | 两个入口复用 `web/shared/theme.css`、`theme.ts` 和原生 `ThemeSelect`。默认跟随系统，可固定浅色/深色，刷新保留，系统改变时正确跟随。使用系统中文字体与本机存储，支持已验证的 Safari 16.4 CSS 构建目标。 |
| M5R-06 | PASS | 共用按钮、字段、焦点与状态颜色，复用原生 dialog、收纳导航和头像。键盘、焦点返回及合成触控验证通过。保留角色、审批、错误和重试的现有命令。 |
| M5R-07 | PASS | Hosted 宿主移除 Looseleaf 章面、贴图、字体和生成链，标记仍表达确认与采用事实。Room Lab 使用现有独立入口并迁至主题令牌。用户网页仍在原隔离 iframe 中按作品自己的样式呈现。 |
| M5R-08 | PASS | 仅在两张已授权站内图片上提供 Bencho 叠图，默认并排，加载失败自动返回。随构建分发 MIT 许可，无新增依赖。Byunie 许可和源码待确认，其余候选延后。详见 [组件清单](component-inventory.md)。 |

### 验收结果

- `pnpm build`、`pnpm check:harness`、`node --test scripts/test-room-lab.mjs` 和外层 `make audit` 通过。服务端回归 **585/585**。两个 Web 构建及服务端包完成，保留既有大分包提示。
- Hosted 整合浏览器命令同 Phase A，**98 项 / 97 张截图**。关闭态 **14 项 / 14 张截图**，`node scripts/validate-m5-images-ui.mjs /tmp/cocraft-m5r-b-verified-images` **9 项 / 7 张截图**。叠图覆盖固定版本的授权读取、键盘、模拟触控和媒体缺失回退。
- 普通 Web 两个 Local 聊天开关通过浏览器冒烟，发送、流式回复、变更主题和刷新会话成功。测试使用本机模拟网关，在 1440px 与 390px 各有证据。
- 两种主题各检查 21 组设计令牌对比度。普通文本最低浅色 **4.99:1**、深色 **6.65:1**，输入边界最低浅色 **3.33:1**、深色 **4.05:1**。360/390/768/1024/1440px 检查深色房间页面无横向溢出。静态 Impeccable 检测收尾无警告。Chrome 输出包含窄屏、双倍文字、失败、审批和预览证据。
- Hosted 主 CSS 从 **467.23 kB** 减至 **138.49 kB**，gzip 从 **94.67 kB** 减至 **24.70 kB**。构建资产中无 Looseleaf 字体、SVG 或 PNG，包含 Bencho 的许可证。依赖清单、锁文件、服务端、API、持久数据和部署配置保持原样。

关键截图（本机 MOCK）：[Hosted 浅色设置 1440](screenshots/phase-b/hosted-light-settings-1440.png) · [Hosted 深色房间 1440](screenshots/phase-b/hosted-dark-room-1440.png) · [Hosted 深色房间 390](screenshots/phase-b/hosted-dark-room-390.png) · [图片叠图与触控 320](screenshots/phase-b/image-compare-320.png) · [普通 Web 浅色 1440](screenshots/phase-b/local-light-1440.png) · [普通 Web 深色 390](screenshots/phase-b/local-dark-390.png)。

本批回退只需回退 Web 样式、主题 UI 和叠图组件，站点数据、用户作品和运行接口无需迁移。若需要恢复默认主题，可在设置里选「跟随系统」。Safari、实体触屏、微信 WebView、真人试用、真实模型和生产发布仍按后续验收执行，当前 Gate B 使用隔离 Chrome 证据。进入 C 前按 [运行时决策](runtime-decision.md) 验证单条链路。

## Phase C · M5R-09～13

在本地分支 `feat/m5r-visual-foundation` 完成 Agent 前端适配与附件入口收拢。UI 变更沿用现有命令、数据表、模型网关和配置开关。

| 任务 | 状态 | 验收 |
| --- | --- | --- |
| M5R-09 | PASS | 以相同的 Hosted Chrome fixture 对照 Phase B 与 Phase C，保留 ExternalStoreRuntime，扩展到 Composer 草稿。普通 Web 保留 AI SDK adapter。适配路径、数据流与回退见 [决议](runtime-decision.md#phase-c-决议)。 |
| M5R-10 | PASS | Hosted 两个私人入口共享同一 Thread 与 Composer，普通 Web 移除独立图片页签。创作、普通图片上传与参考图上传使用附件入口，沿用确认成功、重试和权限语义。普通 Web 的图片用作生图参考。 |
| M5R-11 | PASS | 现有 Run 状态支持审批、补充信息、取消和重试。直接生图状态回到原回复，文字工具的审批继续走现有卡片。同一审批离开对话后返回可继续，其他线程看不到它。 |
| M5R-12 | PASS | Hosted 对话通过同一成果渲染契约展示真实持久化的图片、网页和 Markdown。浏览器检查 HTML 沙箱与 CSP、Markdown 表格和未知代码安全回退、图片加载错误及重载。房间分享显式产生候选。 |
| M5R-13 | PASS | 保留 Room 和 Run 的独立事件序列。浏览器与服务端共同覆盖重连、页面重载、原线程恢复、并发、取消、过期审批、授权撤销与隔离。 |

### 验收结果

- `pnpm test` 服务端 **585/585**，`pnpm build`、`pnpm check:harness`、Room Lab、`git diff --check` 与外层 `make audit` 通过。
- Hosted Chrome 主链路 **99** 项，旧链路 **14** 项，图片专项 **11** 项。桌面与 390px、320px 实测，图片专项包含 320px 双倍字号。普通 Web 两个 Local 聊天开关在 Chrome 实测发送、流式文字、上传作参考、编辑图片和刷新恢复。
- 样例截图均使用隔离本机模拟服务。[桌面共用输入与生图](screenshots/phase-c/workbench-image-composer-1440.png) · [390px 个人 Agent 图片回复](screenshots/phase-c/personal-image-reply-390.png) · [320px 房间工作区图片回复](screenshots/phase-c/workbench-image-reply-320.png)
- Gate C 通过本机技术验收。真实网关、实体移动设备、真人试用和发布按后续阶段验收。Phase B 和 C 当前保留在本地工作区，GitHub 已合并到 Phase A。

## Phase D 核心产品路径（M5R-14～20）

| 编号 | 状态 | 说明 |
| --- | --- | --- |
| M5R-14 | DONE | 新首页：一个输入框开始创造，创建/加入改为弹窗，继续最近房间；首发消息读取不删除、发送后清除，失败时放回输入框。 |
| M5R-15 | DONE | Room 默认双栏（作品 + 房间聊天），无常驻第三栏；成员/邀请在顶栏。 |
| M5R-16 | DONE | 私人创作改为作品区头部入口，进入后铺满页面，返回不取消任务，公共交流按需召回。「更多」菜单项打开弹窗后焦点回到「更多」按钮。 |
| M5R-17/18/19 | 沿用既有实现，已回归 | 分享为候选、固定版本引用、创造历史、候选对比、采用与 CAS/冲突提示、任务/目标/审批入口均在原有代码上，由完整浏览器链路覆盖；本轮只调整入口位置（收进「更多」），未重写业务。 |
| M5R-20 | DONE（本机） | 360/390/768/1024/1440px 的首页、房间、私人创作无横向溢出且可退出；320px、离线、权限拒绝（viewer）沿用既有检查。 |

验证：完整 Hosted 链路（见上文命令）**100 项 / 113 张截图**通过；`HARNESS_ENABLED=0` 旧链路 14 项通过；图片流程 11 项通过。验证脚本已按新界面更新（首页弹窗、「更多」菜单、私人创作入口）。截图：[首页 1440](screenshots/phase-d/home-1440.png) · [首页 360](screenshots/phase-d/home-360.png) · [房间 768](screenshots/phase-d/room-768.png) · [私人创作 1440](screenshots/phase-d/private-1440.png) · [私人创作 360](screenshots/phase-d/private-360.png)。

Gate D 本机技术验收通过。**剩余**：真实网关、实体设备软键盘、真人试用、生产发布留在 Phase E；M5R-17～19 没有新增业务能力，两个独立成员的互相接续由既有 multiplayer/version 检查覆盖，未新写首页起点的专门双会话脚本。

## 后续批次

| 阶段 | 编号 | 状态 | 进入条件 |
| --- | --- | --- | --- |
| E 产品与发布 | M5R-21～26 | NOT_STARTED | Gate D，真人和真实网关分别具备条件。 |
