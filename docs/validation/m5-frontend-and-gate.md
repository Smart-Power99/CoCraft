# M5 前端与 MVP 验收

2026-12-08，在指定 `worktrees/cocraft-m0`、`feat/m5-web-doc-creation` 继续。修改前核对 `git status --short`、`git worktree list`，只读 `git fetch origin --prune` 后 `HEAD=origin/main=85b525d`，差异 0/0。保留 M5.4/M5.5/M5.5.1 已知未提交改动，没有 pull、reset、提交、推送、合并或部署；未修改其他副本。

**技术项可在本机验收；M5-43、G5-7 仍待真实非技术成员参与，G5 总 Gate 尚未关闭。** 真实模型、实际费用和供应商异步协议也没有本阶段授权验证。本报告中的模型均为本机受控网关，文件与 HTTP/SSE、权限和状态流是真实实现。

## M5-39～44

| 编号 | 实际结果 |
| --- | --- |
| M5-39 | 复用已安装的 `@assistant-ui/react@0.15.32`、`HostedThreadProjection`、`ThreadPrimitive.Messages` 与现有消息转换。私人对话和工作区以服务端 message ID、正文和真实状态渲染，历史、分支、重试和停止仍由原业务接口管理。图片入口在模型未配置时隐藏，配置读取失败则显示错误及真实重读操作，未摆放假能力。 |
| M5-40 | 新增私人 `toolProgress`，只含调用 ID 和状态，来自持久 ToolCall 表及同一 Run 事件游标。前端折叠显示已完成数和真实状态，审批/补充信息继续在折叠区外，拒绝、失败、未知结果突出提示。挂起仍保留一个已授权 Run 订阅，避免审批前后丢进度。公开 Room 的工具事件继续为 cursor，不新增私人信息；参数、工具结果、凭据及原始推理不进入进度 UI。删除 Hosted 原始推理正文展示，状态仍可单独反馈。 |
| M5-41 | 修复启动网络故障被当成登录失效、房间列表失败被当成空列表、图片能力读取失败被隐藏。`RequestError` 统一错误/恢复入口，保留已加载数据。私人工作区的技能、技能包、外部工具连接、任务记忆及等待审批均明确读取状态和重试；设置读取失败时不允许基于未知列表保存。既有登录/邀请、模型、个人助手、房间 AI、任务、作品、候选、草稿和比较继续各自真实状态。离线后已采用文件保留，Room SSE 恢复后对账；无权限进入房间时提供返回列表。 |
| M5-42 | Chrome 1440px/320px 检查关键操作及错误、空列表、长标题、预览、动态工具状态；继承先前 390px、两倍文字和上传/分享覆盖。原生 dialog 支持 Enter 打开、Tab 不进入后台控件、Escape 关闭并恢复原触发器焦点；允许浏览器 chrome 的原生焦点边界，不增加手写 focus trap。检查名义纸面/文字对比度及 Chrome AX 名称；减少动效模式仍通过真实审批/拒绝/完成状态。未据此宣称全站 WCAG 认证或真机通过。 |
| M5-43 | **待真人试用。** 已准备[非技术成员试用流程与记录表](m5-user-trial.md)，没有代发邀请或把自动化账号当真人。当前工作区普通流程用「先私下试做」「与 AI 对话」「用 AI 回复」，不要求参与者理解 Agent 配置。需实际记录卡点、修正并由参与者复验。 |
| M5-44 | 已有 ExternalStoreRuntime 接入足够覆盖当前状态投影，本批核验并复用；保留内部 Run 和 Room SSE，不新增 AG-UI transport 或第二份消息事实源。没有新增依赖。 |

核对项目内既有能力后，参考 [assistant-ui 官方 ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store)、[架构说明](https://www.assistant-ui.com/docs/architecture)及 [GitHub 官方运行时说明](https://github.com/assistant-ui/skills/blob/main/assistant-ui/skills/runtime/SKILL.md)。使用已有运行时读外部状态的模式，不套用新 SDK 传输或客户端工具执行。Web API 按 Modern Web Guidance 的 accessibility 指引处理原生 dialog、可访问名称和状态反馈。

## G5 逐项证据

下表「本机通过」指受控模型返回下的业务闭环，不能外推为真人体验、真实供应商质量/计费或生产发布通过。

| Gate | 结果与证据 |
| --- | --- |
| G5-1 | 本机通过。从普通首页示例开始，创建目标房间、发起 HTML、真实预览、保存、Chrome 下载并显式采用；用户路径没有配置 Agent、Skill 或 MCP。默认模型由测试环境维护者提供。 |
| G5-2 | 本机通过。图片二进制、HTML、Markdown 都有实际持久文件、MIME/扩展名、校验和、预览与下载。[图片](m5-image-creation.md)、[网页/文档](m5-web-doc-creation.md)及最终浏览器回归。 |
| G5-3 | 本机通过。固定版本自然语言修改产生新版本，旧文件和正文仍可读；私人和公开续作不漂移。[M5.4](m5-web-doc-creation.md)、[版本协作](m5-version-workflow.md)及既有图片续改测试。 |
| G5-4 | 本机通过。两个独立账号在同一基线并行创建候选，只有房主可按 CAS 采用，原候选保留。[多人共创](m5-multiplayer.md)、`hosted-m5-adoption.test.mjs`。 |
| G5-5 | 本机通过。新用例实际经历 HTML 中途失败→没有伪造 Artifact→新 Run 重试→固定基线成稿→实际文件下载；另一路生成停止后不发布作品，旧文件与额度可读。真实工具审批/拒绝/刷新、持久 Run 断线/重启恢复、图片等待/取消和额度继续由 M2/M3/M5 全量测试覆盖。费用未核实即标未知，不等同真实计费验证。 |
| G5-6 | 本机通过。私人→明确分享到 Room→创建/撤销公开链接，成员移除后拒绝读取；HTML 沙箱/CSP、Markdown 不可信链接和未完成流预览通过。[M5.4](m5-web-doc-creation.md)、[多人权限](m5-multiplayer.md)、图片 ACL 回归。下载文件保留用户确认的原文，不承诺脱离应用沙箱后执行任意 HTML 仍安全。 |
| G5-7 | **未完成，保留 Gate。** 两名非技术成员实际参与、真实贡献、离线接续及其卡点反馈不能由模拟账号代替，使用[试用表](m5-user-trial.md)。 |
| G5-8 | 本机通过。新账号能从目标、采用作品及开放任务接续；人工贡献、AI 协助及固定版本来源可回看。[共同建设](m5-co-building.md)、[多人共创](m5-multiplayer.md)及最终三账号浏览器流程。 |
| G5-9 | 本机通过。并发 CAS 仅一方成功，失败方候选可读；草稿不自动共享，私人 Run/工具信息不进入公共事件。`hosted-m5-adoption.test.mjs`、`hosted-m5-multiplayer.test.mjs` 与本轮公共工具白名单用例。 |

M5-01～38、45～61 沿各批报告；M5-60 为已交付的探索，复制功能未开放。技术开发与本机自动化验收结束后，清单仍保留 M5-43 和 G5-7。

## 本轮修正与边界

启动失败不再落入无会话分支；列表失败不再伪装空房间。图片配置失败在尚无可用配置时也可见。共享错误组件用于多处实际调用，没有新建全局状态框架。设置/工作区读取失败不再靠关闭页面才能恢复，正文输入和缓存成果保留。

工具进度沿已有 Run seq，重复/旧帧不重复添加工具，刷新从 SQLite 恢复，同一调用只更新其状态。既有公共投影不变，新增字段限私人当前账号。停止与权限校验继续走领域服务，客户端进度没有执行或审批授权能力。

视觉收尾按 Impeccable 的 Operate 检查方法处理，保留 Looseleaf 的纸面、调色板、按钮和布局。启动错误最初横排，且红色文字直接落在桌垫上；截图检查后改为既有入口纸面。工具错误提示补上共享内边界。没有改材质色值或新增动画。Impeccable launcher 因缓存目录不可写未运行，没有 detector 结果；采用源码、真实截图、Chrome AX 和键盘检查，不伪称完整自动审计。

名义纸面上 ink、muted、pencil、error 四组文字对比度 ≥4.5:1。界面明确为浅色；保留原 forced-colors/reduced-motion 处理，反馈不依赖动画。原包分包大小提示仍在；未验证屏幕阅读器读音、Safari/微信、实体触屏/键盘、真人操作和生产性能。

## 实际验证命令

- `node --test server/test/hosted-m5-final.test.mjs`：新增 2/2 通过，`/private/tmp/cocraft-m56-targeted-3.log`。覆盖私人工具快照、实时/回放、资料隔离、公共白名单，以及 HTML 失败/重试/停止、固定基线、文件和额度。
- `pnpm test`：**585/585**，`/private/tmp/cocraft-m56-tests.log`。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`node --test scripts/test-room-lab.mjs` 和 `git diff --check`：通过；最终构建日志 `/private/tmp/cocraft-m5-build-final.log`。构建仍有既有 Zod 注释与分包大小提示。
- `COCRAFT_TEST_M56_ONLY=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m56-targeted-ui-9`：首轮完整定向 **14 项/13 张截图通过**，包含真实下载、网络故障注入、键盘焦点、权限、审批/拒绝及设置重试；截图已检查，之后集中修正启动纸面和错误提示边界。
- `node scripts/validate-m5-images-ui.mjs /private/tmp/cocraft-m5-final-images`：**8 项/6 张截图通过**。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-final-legacy`：**14 项/14 张截图通过**。

最终整合 **98 项/93 张截图通过**，含本轮新增窄屏启动纸面、Chrome AX 名称和减少动效模式下的真实工具状态检查。截图已检查，启动错误和工具提示边界复验通过。输出 `/private/tmp/cocraft-m5-final-integrated-complete`，日志 `/private/tmp/cocraft-m5-final-integrated-complete.log`，实际命令：

```sh
COCRAFT_TEST_M56_UI=1 COCRAFT_TEST_M551_UI=1 COCRAFT_TEST_M55_UI=1 COCRAFT_TEST_M54_UI=1 \
COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 \
COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 \
node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-final-integrated-complete
```

外层 `make audit` PASSED，4 条既有其他项目警告，日志 `/private/tmp/cocraft-m5-final-audit.log`。所有用例使用临时 SQLite、本机 HTTP/SSE、隔离 Chrome 和模拟网关，最终自动清理服务/浏览器，不读取生产数据。

脚本早期误用新空房间的候选入口、未创建私人工作区、异步审批/重试的返回码，以及 CDP 键盘元数据，均按实际源码/浏览器行为修正；没有为让测试通过改动业务契约。原生 Chrome 把浏览器焦点边界报告为 BODY，测试验证后台控件不能获焦，未添加多余手写 focus trap。失败运行不计入通过结果。

## 升级与回退

无新表、列或迁移，Hosted `user_version=10`、Harness schema=5。新增私人快照 `toolProgress` 和同游标的受控状态事件，旧客户端可忽略；公开工具流保留原 cursor。新客户端遇到旧快照没有进度时只显示已有真实 Run 状态，不补假步骤。启用与回退仍按既有两个默认关闭开关，Local 不变。升级前一起备份 SQLite 与对象文件；关闭态已通过旧入口回归，既有文件、版本及授权下载继续有效。

G5、Room R2 和 R3 发布门槛分别保留。真人试用、真实供应商/费用、S3 和生产负载未验证，没有本阶段提交或发布授权。
