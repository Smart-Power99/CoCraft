# CoCraft M5R Phase A 审计

基线 `0d5cbfc636dbf520b135d010f809e63b51c9d489`（PR #12），审计分支 `docs/m5r-phase-a`。本批交付源码审计、实际运行基线和迁移顺序。现有 Harness 能支撑共同创造。枢纽问题在入口、作用域呈现和作品层级，优先收敛这些界面。

- [产品规范和全部参考图](CoCraft_Product_Refocus_M5R.md)
- [页面与控件逐文件矩阵](surfaces.md)
- [运行时与事件映射](runtime-decision.md)
- [外部组件许可与 Looseleaf 退出范围](component-inventory.md)
- [实际基线、截图和追踪](progress.md) · [验收矩阵](acceptance.md)

## 证据与现状

逐节核对本次产品规范、九张图、原 [README](../../README.md)、[开发清单](../../CoCraft_多人AI共创沙盒_开发清单_v2.md)、[Room 计划](../../CoCraft_Room_产品设计与开发计划.md)、[早期桌面](../VALIDATION.md)、[M5 自动化/G5](../validation/m5-frontend-and-gate.md) 与 [M5 多人权限](../validation/m5-multiplayer.md)。Room Lab、R1、R2-02～06 逐项证据与原 Room 发布清单交叉核对，检查 M2 恢复、M3 审批以及 M5 三类产物和版本协作的调用链。由工作树进一步核对父级 harness 的 AGENTS 和工作顺序，该 CoCraft 版本根和子目录没有已跟踪的 `AGENTS.md`，本批建立项目约束。早期文档中的旧开关、已合并前状态和示意 API 按记录时间理解，执行路径按此基线源码。

| 发现 | 当前证据 | 对 M5R 的影响 |
| --- | --- | --- |
| **P0 首页缺少直接表达想法** | [App.tsx](../../web/hosted/src/App.tsx#L96) 在 managed 条件下显示独立 `RoomHome`，其余桌面/移动显示 rail 或 RoomList。[RoomHome](../../web/hosted/src/pages/RoomHome.tsx#L37) 的首屏是加入、创建、示例、任务和最近房间。新对话由 `RoomList` 另起线程。 | 保存已授权的建房、邀请和最近入口，使用一处个人 Composer。避免输入后创建空的重复线程，确保建线程和首发失败可恢复。平台默认模型存在才承诺可直接开始，未配置时给真实设置入口。 |
| **P0 Room 舞台和私人创作层级混在一起** | [RoomStudio](../../web/hosted/src/components/RoomStudio.tsx#L369) 有导航之外的舞台、聊天和底部工作区三块；工作区抽屉打开时会同屏。舞台首页还有候选、收藏、聊天笔记、操作记录、目标、任务、进展等多条操作。浏览器 [桌面 Room](screenshots/02-hosted-room-1440.png) 与 [390px Room](screenshots/04-hosted-room-390.png) 可见。 | 默认两主区。选中作品的唯一主操作「在此基础上创造」，有作品仍能从上下文开始空白创作。收藏、笔记、任务和操作记录保留在上下文入口，私下创作独立显示，移动端保持已有作品/聊天切换。 |
| **P0 公共触发默认值与产品原则冲突** | [room-agent.mjs](../../server/src/hosted/room-agent.mjs#L28) 无已保存配置时回退 `automatic`。[ai.mjs](../../server/src/hosted/ai.mjs#L474) 在可用且 automatic 时检查问题和冷却。M5 多人验收明确使用提及模式，不能据此认为初装默认不会触发。Auto Summary 另有 `auto-summary.mjs` 和房间级设置。 | 在 D15 将无已保存配置的默认明确切到提及，并测试冷启动普通消息、明确 @、显式历史管理员配置与自动总结分别只发生约定行为。已保存配置不批量迁移；将显式自动回复留在管理员配置并按真实状态提示。 |
| **P0 宿主 UI 的 Agent 交互只部分复用** | Hosted 只将文本消息桥接外部 store，`Composer` 和状态/动作是自建；Local 已完整用 assistant-ui Thread/Message/Composer 原语。图片工作区另有 `ImageCreation` 表单和结果，Room 的 `OperationForm` 另有文本生成入口。 | C09～13 先在个人/私聊打通一个真发送与挂起恢复，移植输入和显示能力。共享构件和事件投影，公共 Timeline 保留其独立排序和多成员语义。避免把 Local 的取消行为拿来定义 Hosted。 |
| **P0 活动任务主要绑在当期会话，离开后难找** | 当前 [Composer](../../web/hosted/src/components/Composer.tsx#L618) 内有待确认和活动 Run，舞台另有公开活动，`RoomHome` 的「我参与的任务」读取的是建造任务。运行列表端点以 `sessionId` 为作用域，现有 UI 无跨范围已授权持久活动入口。 | C11 统一状态呈现，D19 增加轻量入口，通过已授权会话和 Run 读取恢复源，限定查询范围和分页。先验证现有查询是否能找全目标，记录额外协议变更所需授权。保留审批的现有线程归属及清理逻辑。 |
| **P0 个人作品入口能力有差异** | `/chats/:id` 走私有聊天，现有可发布的网页/文档主要走 Room 操作或工作区草稿；`ImageCreation` 目前从 RoomWorkbench 调用。Room 已有授权的二进制/HTML/Markdown 真实产出；普通 Web 有独立本地图片接口。 | C12/D14 验证个人首创何时能显示真实结果、如何借用现有 Run 和 Renderer。当前没有证据证明个人线程支持完整 Room 文件/发布语义。先用已支持的对话与结果入口，未经验证的媒介选择和发布只在可用 scope 显示，不预建个人作品库/schema。 |
| **P0 历史和预览有不同事实层** | `RoomContent` 的一个作品 dialog 同时处理历史、比较、反馈、文件、公开链接、合并、采用与来源。`WorkPreview` 分流 HTML、媒体和 Markdown，不同调用方传的 MIME 信息不完整。工作区固定版本由已授权 API 读取。[Room 合并和版本回归](../validation/m5-version-workflow.md)已通过。 | 汇合到统一结果/预览组件，历史抽屉与选版入口共享查询。下载走授权接口。保持 HTML 现有过滤、`sandbox` 和 CSP，保留外链媒体点击后才加载、Markdown 清洗和未知类型受控下载。 |
| **P1 选作品与广播语义** | `RoomStudio.tsx:128,176–214` 的 `selectedRootId` 是本地视图状态，点击不会写 Room；部分自动总结终态会在各浏览器触发选中目标。 | 保留本地选中，D15 核对刷新、主动切换、采用更新和自动总结场景，用户查看旧版时保持选择，采用版本变化单独提示。 |
| **P1 主题和布局超过换色范围** | Hosted 有 11 份全局样式，`tokens.css` 锁单一浅色，`common.css`/`paper.css` 多处 SVG border-image 和 mask；图片预览 CSS/空态/章面独立覆盖。普通 Web 有独立 CSS。桌面分界为 1024px，已有 visualViewport 同步。 | B 先建立双入口主题原语，发布路径逐批迁移，最后清生成资源。D20 按内容测试断点，保留移动焦点、安全区和滚动策略。新视觉与用户作品 iframe 各自独立。 |
| **P1 成员、同步和未读必须按真实来源区分** | 成员 API 有角色和列表。Room 顶部的「实时同步」对应连接，不表示任何成员在线；`RoomList` 有真实未读。R3 在线 TTL/Livestream 项仍未勾选。 | 顶部可采用现有头像/成员信息，在线效果等真实数据。保持合作进度和连接状态可读，保留角色、移除、邀请撤销。 |

## 参考图的落点

| 参考图 | 观察和实施含义 |
| --- | --- |
| `00-bencho-user-reference.png` | 留白、局部交互与克制的圆角可借鉴。该页的搜索、加入、分类和假定的实时状态属于第三方示例，不进入 CoCraft 主流程。 |
| `01-home-dark.png` | 黑灰层级，Composer 是交互中心。创建/加入次级，侧栏是可折叠的近期导航。 |
| `02-home-light.png` | 浅色应保持相同信息层级和控件位置，普通链接的蓝色需独立核对对比度。真实最近作品不足时使用空状态。 |
| `03-room.png` | 共同作品在左、公共交流在右。顶部简述目标、成员和邀请，舞台优先继续创造，历史后置。图里的人名、时间、在线或进度以真实业务投影替代。 |
| `04-creation.png` | 私有标识、固定 base、对话/预览比例和明确分享。无产物时用单列，公共聊天按需召回。 |
| `05-agent-states.png` | 四种画面是一套消息组件的状态。审批、拒绝、停止和重试各自绑定真实命令；工具详情折叠。 |
| `06-history.png` | 选中版本和共同采用标签分别展示；抽屉中可查看或从旧版继续，不改旧记录。 |
| `07-settings.png` | 账户/外观与高级配置分开，沿用现有角色权限和深链接。无自动路由或供应商管理入口时不显示图中的对应命令。 |
| `08-mobile.png` | 单屏专注作品、交流、创作或预览。优先确保审批、发送、分享、退出可单手操作，软键盘、长标题与 200% 文本另验。 |

## 保留的事实和边界

- `server/src/index.mjs` 按 Hosted/Local 入口分发。普通 Vite 产物 `web/dist` 同时由 Local HTTP 服务和 macOS Swift/WebKit 打包使用，Hosted 用 `web/dist-hosted`。`web/hosted/room-lab/index.html` 是独立原型，`vite.hosted.config.ts` 的生产构建入口为 Hosted 主页面。保留普通/Hosted 配置、网关、`desktop/main.swift`、技能、脚本和既有部署方式。
- Hosted `server/src/hosted/{main,ai,harness-runtime,run-worker,run-routes,room-journal}.mjs` 与 `server/src/harness/` 保留现有实现。Run 队列、租约、fencing、事件/Checkpoint、额度、幂等、受控重试、MCP/Skill 许可、旧路径开关沿用。保持 Hosted `user_version=10` 与 Harness schema 5 的已验收边界。阶段设计无需新 schema。
- `server/src/hosted/{rooms,room-routes,room-content,room-artifacts,version-merge}.mjs` 拥有成员、固定基线、共享和版本事实。采用使用 `messageId`、`expectedHeadVersionId`、`clientId`、`replaceStale`。房主才可采用；房主和编辑可分享候选及反馈；只读访问已授权成果。权限由服务端验证，旧版和冲突候选保留。
- `server/src/hosted/{image-creation,text-artifact,file-routes,storage}.mjs` 已支持经过权限检查的真实图片、HTML 和 Markdown 字节。保留外部链接撤销、存量下载、对象授权、文件大小/MIME 边界、客户端沙箱与防注入策略。图片并排比较与文本人工审阅合并的语义各自保留。
- 旧 R2 有单项尚未勾选，即使 M2/M5 已提供局部证据，也保留 Room 独立验收。R3 直播、公开社区、商城、实时共同代码编辑、M6 调度和子代理扩展都不进入本轮。旧的工作区「直接编辑」及自动总结保留按需入口与历史输出。

## 可回退的迁移顺序

| 批次 | 改动文件与最小验收 | 风险及回退 |
| --- | --- | --- |
| **B1 · 05–06** | 从两套 `main.tsx`/CSS 和现有 `RoomDialog`、Avatar、按钮/输入、RequestError 建立语义令牌与主题切换，检测焦点、对比度和设置保存。第一版使用现有 CSS 与系统字体。 | 旧 CSS 部分颜色写在 SVG 中，先用语义接入并保留旧引用。独立回退主题接入和单个 primitive。 |
| **B2 · 07–08** | 按组件迁移 `styles/`，以源码/构建及截图确认可移除的 Looseleaf 资源。Bencho 只在合法和实际收益成立时试用 Image compare，Byunie 先保留现有 primitive。 | 去除章面前保存含义与可访问名称。与行为分 PR，遗留资产成组回退，授权作品和历史文件不迁移。 |
| **C1 · 09–10** | `HostedThreadProjection`、`Timeline`、`Composer`、`Conversation`、`chat-projection` 先完成一条已有 Hosted 私人对话。从真实输入、流式输出、附件/IME、停止和刷新开始，再接 workbench。 | Scope、draft、附件上传取消和 pending ID 容易串用，命令仍走 `useRoom`。同线程新组件切换后即可删除被替换的通用 DOM，旧调用方全部复验。 |
| **C2 · 11–13** | `RunWaitCard`、`RunToolProgress`、`PersonalRunStatus`、`WorkPreview`、`ImageCreation`、版本预览。状态/操作和 Renderer 只消费真实契约。确认断线、两个会话、并行、权限、取消与失败。 | 同一目标的停止只发一个命令，逐 Run 操作保留。单独回退 UI 投影时持久事实可继续读取，暂不改变后端协议。 |
| **D1 · 14–16** | `App`、`lib/router`、`RoomHome`、`RoomList`、`DesktopRail`、`RoomPage`、`RoomStudio`、`RoomWorkbench`。先贯通个人首发，再变更房间布局、触发默认值与私人会话。 | 路由兼容优先，保留邀请、作品引用、任务和设置直达。默认值变更只接未配置实例的明确定义。若入口回退则仍可从旧导航查找既有会话。 |
| **D2 · 17–20** | 迁移 `RoomContent`、CandidateList、历史、设置、活动入口和窄屏。以双账号实际生成、分享、采用、从旧版继续验收；再验证各视口、焦点、错误和撤权。 | 只有一处管理采用和版本查询。公共、私有、对外三种分享和权限不得混用。回退 UI 布局可独立执行，持久层不回滚。 |
| **E · 21–26** | 跑 [验收矩阵](acceptance.md) 与原 G5/Room 相关套件；两位真人无指导试用。另行授权真实网关。 | 没有真实证据的 Gate 保持待验，按已验收的 PR 粒度回退，保持新旧开关与已保存作品。 |

Phase A 通过表示能展开按批次重构。进入 Phase B 仍按规范由所有者确认。
