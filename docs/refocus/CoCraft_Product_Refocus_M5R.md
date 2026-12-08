# CoCraft 产品方向校准与重构实施规范

**M5R · Product Refocus / Agent-native Multiplayer Creation**  
版本：1.0 | 2026-12-08 | 面向 Codex / 项目开发者 | 状态：待实施

> 像玩《我的世界》一样，用对话一起建造。  
> Multiplayer creation, driven by chat and versioned like Git.

本文是一份可执行的产品与工程规范，不是新的功能愿望清单。阅读完整文档及 `assets/` 中的参考图后再开始工作。此次目标是纠正产品方向、收敛界面、复用成熟组件、统一 Agent 体验，并且在现有技术基础上验证真正的多人共创价值。

## 0. 给 Codex 的执行指令（先读）

1. 阅读本文件、参考图、仓库根目录 `README.md`、现有 `AGENTS.md`（包括子目录的指令文件，如存在）、`CoCraft_多人AI共创沙盒_开发清单_v2.md`、`CoCraft_Room_产品设计与开发计划.md`、相关验收记录和实际代码。以本地工作树、实际接口、测试和锁文件确认事实，不把本文建议目录误当成现状。
2. 立即暂停 M6/M7 的功能扩展。新增独立的 M5R 重构工作流；原清单已经使用 M5.5 作为章节编号，因此不要覆盖或重新编号原任务。M5R 不绕过 G5，也不替代 Room 独立 Gate。
3. 第一次工作只完成 §12 的 Phase A（M5R-00～04）审计和实施计划，不执行全量 UI 重写；给出实际路径、证据、依赖和风险。其后按批次实施，每批都要有最小可验证变更、截图和回归结果。无需为普通实现细节反复请求确认；重大协议、权限、数据迁移、费用或生产变更必须获得明确授权。
4. 尊重现有工作树：不得擅自丢弃已有修改、清除数据库、强制重置、删除历史记录、提交推送或部署。开发默认使用本地隔离环境与模拟数据；真实模型调用必须有授权及预算，不能把模拟结果冒充真实模型结果。
5. 本文涉及的 UI 是目标参考，不是要求逐像素克隆第三方产品。示意中的姓名、时间、作品、状态都是样例，不得作为业务硬编码或伪造在线状态。任何未实现操作不得显示成可用按钮。
6. 每完成一批，在进度文档记录：任务编号、实际变更文件、复用/删除/保留项、测试命令与结果、未覆盖项、截图、风险与回退方法。只标记真正完成且通过验收的任务。

### 0.1 规则优先级

安全、隐私、权限、数据完整性、既有接口契约和明确授权始终是硬约束；本文修订原计划中与默认 UI、产品导航、展示方式冲突的建议。原计划中已经完成或尚待验证的 Harness、领域能力、测试、Gate、兼容性仍然有效。若本文件与当前真实实现冲突，先记录差异并采用最小兼容策略；不得通过删除能力、弱化安全、伪造状态来实现视觉简化。

### 0.2 已核对的公开仓库基线

公开 `main` 在 2026-12-08 的 README 记录：M5 技术项与本机自动化验收已完成，M5-43/G5-7 仍需实际非技术成员参与，G5 总 Gate 未关闭；模型测试使用本机模拟网关。M5-39 已要求复用 assistant-ui，M5-44 已将更换外部 Runtime 设为条件项。M6 依赖 G5。`web/package.json` 已包含 `@assistant-ui/react` 0.15.32、`@assistant-ui/ai-sdk` 0.0.16、`@ai-sdk/react` 4.0.167、`ai` 7.0.163、React 19.3.0、Vite 7.3.6、TypeScript 5.9.3。版本是阅读时的仓库快照，不是安装目标；以本地锁文件为准。

来源见 §16。本文未完成逐文件源码审计，不声明某个具体组件重复或某个运行机制一定存在于当前本地分支；M5R-00 必须补齐证据。

---

## 1. Product North Star：产品究竟是什么

CoCraft 是以 Codex-like Agent Harness 为统一执行核心的多人 AI 共创沙盒。人们围绕一个共同目标，通过对话表达创意，借助 AI 产生真实作品，在朋友的作品基础上继续建造，并保留每一次贡献和版本演进。

它不是 ChatGPT 加群聊，不是项目管理后台，不是面向工程师的 Git 控制台，不是多个独立 AI 工具的集合，也不是必须理解 Agent、模型、MCP、Skill 才能使用的开发平台。

**产品优先级：共同创造 > 作品价值 > 自然交互 > 执行透明度 > 高级配置。**

### 1.1 三层能力

| 层次 | 借鉴对象 | CoCraft 的职责 |
|---|---|---|
| 体验 | Minecraft 创造模式、X 的社交信息组织 | 无门槛表达、参与、分享、接续创意 |
| 驱动 | Codex-like Harness | 目标理解、上下文、模型与工具、迭代验证、持久执行 |
| 世界 | Git 的版本理念 | 作品、不可变版本、来源、贡献、并行候选、采用与恢复 |

底层复杂性不等于产品复杂性。保留 Git 的能力，不复制 Git 的操作门槛；保留 Codex 的执行能力，不把工程调试面板当成默认体验。

### 1.2 五个核心产品概念

| 概念 | 用户理解 | 领域映射（复用现有命名） |
|---|---|---|
| 造物间 / Room | 一起创造的共同世界 | Room、Membership、Goal |
| 对话 / Conversation | 和朋友、AI 交流 | Thread、Message、RoomTimeline |
| 创造伙伴 / Agent | 帮我把想法做出来 | Agent、Run、Tool、Harness |
| 造物 / Artifact | 可以查看、使用、接着改的成果 | Artifact、Version、Asset |
| 贡献 / Contribution | 我给共同作品带来了什么 | Draft、Candidate、Contribution、Adoption |

上述是产品语言，并非要求更改数据库命名。Schedule、Run、Branch、Checkpoint、Skill、MCP 等是底层或高级概念，不应默认成为一级页面。

### 1.3 唯一核心飞轮

```mermaid
flowchart LR
 A[表达想法] --> B[Agent 建造]
 B --> C[可使用的作品]
 C --> D[分享给房间]
 D --> E[其他成员交流与反馈]
 E --> F[从选定版本继续创造]
 F --> B
```

每次改动先问：是否使飞轮更顺畅？是否让一个不会编程的人更容易参与？是否需要增加常驻按钮？若无法说明价值，则延后。

### 1.4 首版应覆盖的完整故事

A 创建“未来城市计划”房间，邀请 B。A 发一条公共想法，B 补充素材；A 从共同讨论开始创作网页，B 生成城市概念图。两人各自有私有草稿，不泄露私人对话。A 分享网页，B 分享图片；其他成员可查看并反馈。A 在选定图片版本基础上继续改，授权成员采用新方案。B 退出房间后，A 仍能创作；B 回来看到一致的共同成果、贡献和历史。无需先创建任务、配置模型或操作分支。

---

## 2. 产品设计硬约束与功能收敛

### 2.1 必须遵守的交互原则

- Conversation First：自然语言是首选入口，显式按钮负责选择范围、确认高风险动作、分享、采用等不可混淆的命令。
- Multiplayer First：房间是主场景；多人协作不是个人聊天附加的分享按钮。
- Artifact First：展示真实可预览成果，而不是主要展示运行日志。
- Progressive Disclosure：常驻内容只有当前任务相关区域，工具、版本、上下文、配置按需出现。
- Reuse First：有成熟组件就先评估复用；业务差异应通过 Adapter/Renderer 实现，不复制整套框架。
- Safety by Design：默认私有、明确分享、明确范围、服务端授权；不能以减少按钮为由隐式改变权限。
- Real State Only：所有在线、运行、审批、预算、成功状态来自可验证的真实状态。禁止定时动画伪造成功。
- Web First：优先桌面浏览器与移动 Web；不以桌面 App、IDE、游戏编辑器为主要产品形态。

### 2.2 功能处理矩阵

| 能力 | 默认产品处理 | 工程处理 | 优先级 |
|---|---|---|---|
| 首页 / 个人创作 | 统一入口 | 保留已有链路 | P0 |
| 房间 | 共同舞台 + 公共交流 | 保留 Room 领域服务 | P0 |
| 私人工作区 | 专注模式，按需打开 | 保留 Workspace 与私有 Run | P0 |
| 图片、网页、报告 | 同一创作入口，按结果选择 Renderer | 复用 Tool/Artifact 契约 | P0 |
| 版本与候选 | 历史抽屉、候选卡片 | 不改变不可变版本和 CAS | P0 |
| 公共聊天、反馈、分享、采用 | 房间内完成 | 明确权限、幂等和固定引用 | P0 |
| 运行状态、审批、停止 | 对话内渐进披露；全局活动入口可恢复 | 保留 Run 事实与安全检查 | P0 |
| 模型、供应商、Skill、MCP | 设置中的高级能力 | 复用已有安全配置 | P1 |
| 图片专属参数 | 附件/参数菜单，仅相关时出现 | 不复制 Harness | P1 |
| 复杂运行日志、技术 Trace | 高级活动详情 | 保留授权可见日志 | P1 |
| Schedule / Subagent / Task Loop | 不新增显眼入口 | 冻结扩展，保留现有代码 | P2 / G5 后 |
| 直播观看模式、多视角常驻 | 延后，可选体验 | 不破坏已有必要能力 | P2 |
| 多人实时代码编辑、商城、排行榜 | 不纳入 M5R | 不预建空页面和无调用抽象 | P3 |

### 2.3 新增 UI 的准入标准

每新增一个常驻控件，必须记录：解决的用户目标、现有入口为何不能解决、显示条件、权限、移动端行为、异常状态、是否可复用组件、验收证据。每个区域只允许一个最明显的主要操作；停止、审批、安全确认可按状态必要显示。页面内已有同义按钮应合并，不能只隐藏重复实现但保留并行状态逻辑。隐藏高级入口不能使用户无法找到活动任务、待审批或恢复方式。

---

## 3. 视觉方向与外部组件来源

### 3.1 原始参考与设计意图

![用户提供的 Bencho Interactive UI Blocks 参考截图](assets/00-bencho-user-reference.png)

用户明确要求停止沿用 Looseleaf 的手绘、纸张式风格，改为现代、克制、黑白灰主导、有精致微交互的科技产品。参考 X 的信息密度和色调；借鉴 Bencho / Byunie 的组件设计与交互；Agent 界面以 assistant-ui 为基础。不是复制任何产品的 Logo、品牌或整站。

| 来源 | 用途 | 不应承担的职责 |
|---|---|---|
| [Bencho Blocks](https://bencho.dev/blocks) | 高质量交互小组件、成员展示、图片对比、过程摘要 | 全站架构、领域状态 |
| [Byunie UI](https://ui.byunie.com/components) | 视觉参考及可合法复用的基础组件 | 未审查即复制、不明授权依赖 |
| [assistant-ui](https://www.assistant-ui.com) | Thread、Composer、Message、Tool UI、交互原语及 Runtime | 服务端 Harness、房间权限、版本管理 |
| [shadcn/ui](https://ui.shadcn.com)（候选） | 通用控件与可访问性基础，可选择性引入 | 强制全量安装或不必要的 Tailwind 迁移 |
| [Looseleaf](https://kevintngo.github.io/looseleaf/#/foundations/color) | 原风格，仅用于识别需替换项 | 新视觉基准 |

Bencho 页面已核对有 Huddle、Context meter、Image compare、Emoji reactions、Step player、Todo tower、Asset swap 等组件；可访问源码、商业授权、依赖和版本须逐项审查。Byunie 页面此次无法直接读取，Codex 应在实际可访问环境验证，无法验证则不引入，不编造其组件目录。参考图是设计示意，不是已安装的组件截图。

### 3.2 Design Tokens（目标值，优先集中映射现有 CSS）

| Token | Light | Dark |
|---|---|---|
| `--background` | #FFFFFF | #0A0A0A |
| `--surface` | #F7F7F7 | #151515 |
| `--surface-raised` | #F0F0F0 | #1C1C1C |
| `--border` | #E5E5E5 | #292929 |
| `--foreground` | #171717 | #F4F4F5 |
| `--muted-foreground` | #66666E | #A1A1AA |
| `--accent` | #1D9BF0 | #1D9BF0 |
| `--primary` | #171717 | #F4F4F5 |
| `--primary-foreground` | #FFFFFF | #171717 |

Accent 仅用于选中、链接和少量信息强调，不作为大面积背景。危险、成功、告警独立语义 Token，不能只靠颜色传达；所有交互状态保证对比度（普通文本至少 4.5:1，必要的非文本控件 3:1）。品牌蓝在白底上的小字必须使用经过对比度验证的深色变体。

字体：Geist 或 Inter（确认可用/许可，否则系统 sans-serif），中文使用系统中文字体；正文 14–16px，辅助 12–13px，页面标题 24–40px。基础间距 4/8px；常规圆角 8–12px、Composer 16–20px；1px 低对比边框；不使用多层卡片、重阴影、霓虹渐变。动效 150–250ms，尊重 reduced motion。移动端主要触控区建议至少 44×44px；键盘焦点清晰；弹窗焦点管理。

主题默认跟随系统，可手动切换并持久化。不能每个页面自行选择色板。先建立 Token 兼容层，迁移所有宿主 UI；用户生成的网页/图片自身样式不受宿主 Token 强制修改。除确认可移除的旧依赖外，不要误删通用样式或用户作品。

### 3.3 组件引入清单

| 组件 | 用途 | 显示策略 / 实现边界 |
|---|---|---|
| Huddle | 房间成员在场状态 | 头部紧凑头像；实际在线数据不可用时显示成员列表，不冒充在线 |
| Context meter | 上下文占用 | Composer 高级菜单；数值来自真实统计 |
| Image compare | 两版图片比较 | 作品详情/版本比较；需键盘和触摸替代操作 |
| Emoji reactions | 轻量反馈 | 已有反馈接口可支持时才引入；不新增社交体系 |
| Step player / Todo tower | 运行摘要 | 默认折叠；assistant-ui 已有等价能力则优先用它 |
| Asset swap | 作品候选切换 | 仅在已有候选选择语义适配时使用 |
| Search / Create menu | 搜索或创建入口 | 有真实业务功能才展示 |

每个第三方组件登记到 `docs/refocus/component-inventory.md`：来源 URL、版本/提交、许可证、源码获取方式、依赖、引入文件、修改范围、维护者、是否支持 SSR/当前构建环境、主题/可访问性、替代方案、实际验证结果。不能把付费、受限或未授权组件默认视为开源，也不得通过绕过登录获取代码。优先复用现有 primitive，必要时安装少量依赖，禁止无理由整套迁移构建工具。

---

## 4. 信息架构与页面布局

### 4.1 导航模型

默认顶级导航仅保留首页、造物间、我的创作；设置放在用户菜单或侧栏底部。近期房间直接可进入。活动任务入口可通过全局轻量图标/菜单或状态摘要进入，待确认事件不能丢失。探索/公开社区不作为 M5R 必须实现的入口。

路由以当前项目现状为准。下表是逻辑页面而非指定新 URL；不得为了符合示意图创建重复路由、破坏深链接或引入另一套路由框架。

| 逻辑页面 | 主操作 | 默认内容 | 按需内容 |
|---|---|---|---|
| 首页 | 发送想法 | 输入、创建/加入房间、最近 | 历史搜索、模板（已有才显示） |
| Room | 在此基础上创造 | 共同成果与公共交流 | 候选、历史、成员、权限 |
| 私人/个人创作 | 发送或继续创作 | assistant-ui 对话 | 作品预览、高级工具、房间抽屉 |
| 作品详情 | 继续创造 | 预览、当前版本 | 对比、下载、来源、历史 |
| 活动任务 | 处理当前任务 | 进行中、待确认、结果 | Trace、预算详情 |
| 设置 | 保存配置 | 账户、外观、默认配置 | Models/Skills/MCP/Agent |

### 4.2 首页：创造的起点

![首页深色参考](assets/01-home-dark.png)

![首页浅色参考](assets/02-home-light.png)

桌面参考 1440px：侧栏约 248px，可折叠；主内容居中，Composer 宽度约 680–760px；不以大卡片列表填满首屏。输入提示“描述你的想象…”，模型默认自动（必须实际支持自动/默认配置；没有自动路由时准确显示默认模型）。创建房间/加入房间是次级入口，首次创作可直接进入个人上下文，用户随后选择创建房间或显式分享。最近房间只展示可访问项；无历史时提供一个轻量空态，不伪造项目。

首页不是 Agent 配置表。不要展示多个图片、代码、文档、定时任务的巨大功能入口；支持文件附加和参数只在已有能力或上下文需要时出现。

### 4.3 Room：共同世界（最优先的业务页面）

![Room 默认双栏](assets/03-room.png)

- 顶部约 64–72px：房间名称、共同目标简述、成员头像、邀请以及溢出菜单；移动端收纳目标与成员详情。
- 默认只有两个主区域：左侧共同舞台约 65–70%，右侧公共交流约 30–35%（桌面建议宽 340–460px，按实际内容调整）。不常驻第三栏私人工作区、任务列表、调试面板。
- 舞台包含当前作品选择器、预览、当前采用版本/候选状态及主要按钮“在此基础上创造”。版本历史、候选列表、下载、来源、对比等放入上下文菜单或抽屉。
- 公共交流按真实房间顺序展示人类消息、明确的公开 Agent 回复、经授权公开的 Run 摘要、贡献卡片与反馈。普通聊天不默认调用 AI；仅通过现有明确的 @CoCraft AI / 创造意图入口触发房间 AI。发送范围清晰可见，不能因一句话就公开私人草稿。
- 成员的私人运行最多显示符合当前隐私策略的轻量在场提示；不把私有目标、输入、工具参数、路径、日志或正文广播至房间。
- Room 无作品时，舞台使用引导语“从一个想法开始”，保留目标与公共交流，主要操作为开始创造。不伪造预览。多个作品使用选择器或按需作品列表，不强制展示所有 Artifact。
- 舞台选择是查看者本地 UI 状态；除非明确执行已授权的共享采用/展示命令，不应随某成员选择作品自动改变所有成员视图。
- 右侧交流可临时折叠；有新贡献或待处理事项应有真实、克制的未读提示。房间切换不终止服务端 Run。

### 4.4 Creation Mode：私人 Agent 专注创作

![Agent 专注创作模式](assets/04-creation.png)

从首页开始个人创作，或点击房间作品的“在此基础上创造”。后者固定引用目标作品与 baseVersionId，进入与房间关联的私人工作区。不要默认跟随共同 head 的变化。若共同版本已变化，明确提示并允许基于原版继续。

左侧 assistant-ui Thread/Composer（约 35–42%），右侧 Artifact Preview（约 58–65%）。未生成作品时使用单列居中对话；预览出现时按需展开，不预留大块空白。顶部包含返回、房间上下文、私有状态以及必要时“分享给大家”。公共交流以抽屉/入口打开，不能变成永久第三栏。

私人对话与房间公共消息是不同作用域。分享只发布明确选择的 Artifact 版本和用户可预览的贡献摘要，不自动共享历史、附件、原始 prompt、工具参数或私人聊天。用户可以继续创作、切换预览、停止 Run、退出页面再恢复；离开页面与取消是不同动作。

Composer 只保留文本、附件（有能力时）、必要的默认模型/自动配置、发送或运行中停止。高级参数按需折叠。按 Enter / Shift+Enter 的具体行为遵守现有规范；中文输入法 composition 期间不得误发送。草稿及附件按 thread 和权限隔离，不串房间。

### 4.5 运行过程：结果优先，步骤可展开

![Agent 四种运行状态参考](assets/05-agent-states.png)

图为同一组件的四种状态，不是四个独立页面。详见 §7。正常执行时只显示一行用户可理解的动作和停止入口；工具详情在展开后展示允许公开的摘要。审批要在对应对话中显眼显示，并从活动入口可找回；完成即展示真实产物；失败保留已有草稿，提供能力支持的重试或继续修改。禁止输出模型隐藏推理、凭据、私有 Trace 和无授权上下文。不能用“取消审批”直接伪造 Run 失败；必须调用真实拒绝/取消命令并等待结果。

### 4.6 作品详情、创造历史、候选版本

![共同作品与创造历史抽屉](assets/06-history.png)

历史默认为抽屉或独立详情，不在 Room 常驻完整版本树。展示版本标识、贡献者、时间、公开摘要、预览缩略图与当前共同版本标记。选中旧版可查看、比较或从此版继续；恢复旧版以新采用/变更记录体现，不篡改旧记录。候选独立保留，未采用不等于失败。

| 工程术语 | 用户文案 |
|---|---|
| Fork / Branch | 试一个新方案 / 从此版继续 |
| Commit / Version | 保存作品 / 版本 |
| Publish candidate | 分享我的方案 |
| Adopt / Merge（不同语义） | 使用这个版本 / 审阅合并建议 |
| History / Revert | 创造历史 / 恢复这版 |
| Conflict | 共同版本已更新，你的方案已保留 |

图片与二进制产物默认并排比较或重新生成，不承诺自动合并；文本合并建议仅在现有能力支持时人工审阅。所有反馈固定指向版本，采用操作授权并发控制详见 §9。

### 4.7 设置：把高级能力放在该出现的位置

![设置参考](assets/07-settings.png)

设置内可分为账户、外观、默认创作配置、模型与供应商、Skills、MCP、Agent 高级配置、隐私与权限。只有当前已实现并真实可用的项才启用；不存在的能力不做假页面。普通用户无需进入设置即可开始创作。供应商密钥不得以明文返回客户端、写日志或进入作品；高级工具权限及预算必须服务端校验。不要因设计改版新增没有后端的配置中心。

### 4.8 移动 Web

![移动端 Room 与 Creation 参考](assets/08-mobile.png)

建议断点：≥1200px 双栏；768–1199px 按内容折叠侧栏，交流可抽屉；<768px 单屏单焦点（作品/交流或对话/预览切换）。实际阈值以真实内容溢出测试确定。不得把桌面三栏缩成极窄列。保证 360px、390px、768px、1024px、1440px 下主要操作可达；Composer 在软键盘打开时可用，支持安全区、滚动与返回；共享、审批、停止与退出在移动端也能操作。

---

## 5. 总体技术架构：一个 Harness，多种创造体验

```mermaid
flowchart TD
 UI[CoCraft Web: Home / Room / Creation] --> AUI[assistant-ui AI Thread / Composer / Tool UI]
 UI --> RT[Room Timeline / Artifact Renderer]
 AUI <--> AD[CoCraft runtime adapter]
 RT <--> CS[Existing domain client state]
 AD <--> CS
 CS <--> TR[Existing HTTP / SSE / snapshot]
 TR <--> DS[Room / Artifact / Contribution / Run domain services]
 DS <--> H[Unified Agent Harness]
 H --> P[Model router / providers]
 H --> T[Tool / MCP / Skill / sandbox]
 H --> V[Bounded loop / checkpoint / permissions / budget]
 H --> DS
 DS <--> DB[(Existing persistence)]
```

不新增服务端事实源；不为网页、图片、报告、私人工作区、Room 分别维护不同 Agent Loop。已有旧/新 Harness 开关、Hosted/Local 差异应按原契约保留，先审计真实调用路径，不能未经验证强制切换。桌面代码不作为本轮重构主战场，但必须避免破坏共享包与构建。

### 5.1 Agent 作用域（语义映射，不新增无必要字段）

| Scope | 可见上下文 | 默认产出位置 |
|---|---|---|
| Personal | 当前个人线程和已授权资料 | 个人作品 |
| Room | 房间公共讨论、授权成果、明确公开目标 | 公共回复/候选（按现有权限） |
| Workspace | 私人线程、固定基线、授权 Room 上下文 | 私人草稿 |
| Scheduled（后续） | 明确授权的任务范围 | 指定交付位置 |
| Subagent（后续） | 父任务委派的有限上下文 | 父任务结果 |

Scope 在服务端确定和验证，不能依赖 UI 标签或前端传来的 ownerId。公共对话与个人会话不共享可写 store；授权上下文需要按访问范围和固定引用解析。普通用户不需要选择这些技术名词。

### 5.2 Harness 能力清单（保留现有实现）

目标/Context 构建 → 模型决策 → 工具执行 → 观察和验证 → 有界迭代 → 真实 Artifact / Answer。保留原队列、租约、持久取消、Checkpoint、重试、恢复、预算、未知外部结果处理、幂等、工具权限、模型路由。禁止为了动画或进度条引入另一套模拟执行器。M6 才处理新增定时调度和 Subagent；当前可复用但不扩展。

---

## 6. assistant-ui 统一方案（重点工程约束）

### 6.1 职责分界

| 能力 | assistant-ui | CoCraft |
|---|---|---|
| Thread / Message / Composer | 复用官方 primitive/组件 | 主题、业务上下文、命令回调 |
| Markdown、流式显示、附件 | 复用兼容组件 | 安全策略、实际文件授权 |
| Tool UI / Data UI | 组件注册与展示 | 工具执行、参数校验、结果权限 |
| Approval | 交互展示（基于真实支持 API） | 服务端审批、幂等、恢复 |
| Runtime | 映射外部状态、驱动 UI | 服务端 Run 是事实源 |
| Room 公共聊天 | 可复用渲染原语 | 发送者、房间排序、并发 Run、可见性 |
| Artifact / Version | 可内嵌 Renderer | 领域事实、预览隔离、发布和采用 |

禁止复制已有 Thread、Composer、Message、Markdown、Tool UI 等通用能力再维护一套不同状态机。必要业务定制应在官方 primitive 上组合；若现有包 API 无对应能力，记录原因、最小扩展及测试。不能为了追求“使用 assistant-ui”把多人公共 Timeline 强行塞进单个 AI Thread。

### 6.2 Runtime 选型决策（必须先做验证）

当前仓库已有 AI SDK 相关适配。默认保留它，除非证明现有适配不能满足事件恢复/状态一致性且迁移收益明确。候选 ExternalStoreRuntime 适合自定义消息源和外部持久状态；依据当前锁定版本的官方文档、类型定义及实际行为进行比较，不直接复制最新版示例。AG-UI 仅在确有协议互操作需求且不增加事实源时评估，不同时引入多个适配框架。

| 验证项 | 现有 adapter | ExternalStoreRuntime | 判定要求 |
|---|---|---|---|
| 流式文字、工具 part | 实测 | 实测 | 内容与顺序一致 |
| 中断、取消、重试 | 实测 | 实测 | 命令与服务端状态一致 |
| 刷新恢复、快照/增量 | 实测 | 实测 | 不重复、不丢失 |
| 私人工作区/多线程隔离 | 实测 | 实测 | 不串线程、不泄露 |
| 审批、附件、分支 | 实测 | 实测 | 现有能力不退化 |
| 维护成本与重复状态 | 记录 | 记录 | 更少重复、可维护 |

只选一个主适配路径；可在隔离测试中进行 A/B，不把试验代码和两套长期可写 store 发布给用户。迁移若不能证明收益，保留现有适配并改善组件层。

### 6.3 推荐事件投影模式

以下为概念伪代码，不是当前包的 API，也不规定数据库字段或新协议。M5R-00 应映射真实事件和接口，优先复用现有 projector/store。

```ts
// conceptual only: use existing domain event schema and APIs
onSnapshot(scope, snapshot) => replaceAuthorizedProjection(scope, snapshot)
onEvent(scope, event) => {
  if (!belongsToAuthorizedScope(scope, event)) return
  if (alreadyApplied(event)) return
  if (sequenceGap(event)) return recoverFromAuthorizedSnapshot(scope)
  applyDomainEvent(scope, event)
}
selectThread(threadId) => projectAssistantMessages(threadId)
selectRun(runId) => projectRunStatus(runId)
selectRoom(roomId) => projectPublicTimeline(roomId)
```

关键不变量：服务端事实唯一；客户端按现有 scope/cursor/事件标识归并、去重、排序和恢复；不同流不能共用错误游标；流片段不应变成重复消息；乐观发送应使用可关联的客户端命令标识并在失败时回滚/重试，不能重复创建 Run。断开 SSE 不等于取消。终态不得被迟到事件覆盖。多成员、多 Run 不使用全局 `isRunning` 表示所有活动；Thread 自身与 Room 汇总分别投影。退出、登出、切换成员权限时清理不再授权的数据与订阅。

### 6.4 自定义业务 Renderer（允许范围）

| Renderer 逻辑名 | 业务内容 |
|---|---|
| ArtifactUI | 已持久化成果、查看、继续创作 |
| ImageUI | 图片结果、必要参数及对比入口 |
| FileUI | 文件结果、受控下载 |
| RunSummaryUI | 允许公开的执行摘要 |
| ApprovalUI | 对真实审批请求的确认/拒绝 |
| VersionUI | 版本固定引用、比较、采用 |
| ContributionUI | 房间内的共享贡献 |

名字是建议，先复用现有组件。未知工具用 assistant-ui 兼容通用降级 UI，过滤敏感参数；不要每个 MCP Tool 新建独立面板。结构化工具结果使用经过 schema 验证的组件白名单；模型返回的任意 HTML 不可直接注入宿主 DOM。

---

## 7. Agent 状态、审批、错误和恢复的 UI 契约

以下是用户文案映射，底层状态名以仓库为准，不能据此重写状态机。

| 语义状态 | UI 文案 | 操作 | 约束 |
|---|---|---|---|
| Queued | 等待开始 | 取消（若支持） | 不显示已经执行 |
| Running | 正在创造 / 正在验证… | 停止、展开详情 | 步骤取真实事件摘要 |
| Awaiting approval | 需要你的确认 | 确认、拒绝 | 明确操作对象、范围、风险；后端校验 |
| Reconnecting | 正在重新连接 | 重连/查看缓存 | 不把网络断开当 Run 失败 |
| Completed | 创作已完成 | 查看结果、继续创造 | 持久结果可访问后才显示 |
| Failed | 创作暂未完成 | 重试/继续（可用时） | 保留草稿、错误可读且脱敏 |
| Cancel pending | 正在停止 | 查看状态 | 后端确认前不显示已停止 |
| Cancelled | 已停止 | 从保留成果继续 | 不冒充成功或失败 |
| Unknown external outcome | 结果暂未确认 | 查看说明 / 受控恢复 | 不自动重复有副作用的工具 |
| Permission denied / budget | 无权限 / 达到限制 | 返回、授权入口（已有时） | 不泄露他人资源存在或敏感信息 |

摘要仅显示工具执行描述、实际可公开状态、可验证进度；没有总步骤数量时不要显示虚构百分比。不要暴露隐藏推理或原始 chain-of-thought。审批是独立业务行为，不使用 UI 本地状态直接标记批准。重复提交必须有服务端幂等保护，过期/已处理请求展示真实结果；切换房间、刷新后仍能通过授权活动入口找到待处理事项。

通用 Loading/Empty/Error/Offline/403 UI 使用统一 primitive；无结果时给合理下一步，不展示不可用功能。重试规则复用现有 Run 契约，不把所有失败自动重放。停止当前 Run 与退出页面严格分离。

---

## 8. Artifact 统一展示与安全

Artifact 不是聊天中一段 Markdown，而是可被引用、预览、保存、分享、再次创作的真实成果。继续使用已有 Artifact/Version 模型，统一展示层而不是新造存储。逻辑接口只要求：真实 artifact/version 标识、类型、授权访问、固定引用、渲染能力、下载（支持时）、来源信息和错误态。

| 类型 | 默认 Renderer | 安全 / 交互 |
|---|---|---|
| Image | 自适应图片、查看、对比 | 授权资源 URL、占位和失败态 |
| Web / HTML | 隔离预览 | 现有 sandbox/CSP/独立 origin 策略，不注入宿主 |
| Document / Markdown | 安全文档渲染 | 消毒、禁止不可信 HTML 与危险链接 |
| Code | 只读代码查看 | 不默认在宿主执行 |
| Unknown | 文件信息、下载（授权时） | 不任意解释或执行 MIME |

预览 iframe 权限最小化，不轻易同时开放脚本与同源访问；网络、导航、postMessage、跨窗口、下载和资源 URL 按现有安全契约校验。绝不把模型工具输出或作品 HTML 当作系统指令执行。文件上传与下载复用服务端 MIME、大小、访问权与路径校验。生成网页实际可用性通过现有验证手段判断；不能以成功 toast 替代验证。

---

## 9. 多人共创、版本和权限不变量

```mermaid
sequenceDiagram
 participant A as 成员 A
 participant B as 成员 B
 participant S as CoCraft Server
 participant H as Harness
 A->>S: 从共同版本 V4 开始私人创作
 B->>S: 从 V4 开始另一私人创作
 S->>H: 两个独立授权 Run
 H-->>S: 产生各自私有候选
 A->>S: 显式分享 A 方案
 S-->>B: 房间公开贡献（不含私聊）
 B->>S: 显式分享 B 方案
 A->>S: 采用 A 方案 + expectedHeadRevision
 B->>S: 并发采用 B 方案 + 同一 revision
 S-->>A: 成功（示例）
 S-->>B: 冲突，候选保留，可重新比较
```

核心规则：

1. 版本不可变；生成时固定 baseVersionId 与归属；共享 head 独立于用户查看版本。采用必须校验 candidateVersionId、expectedHeadRevision 或等价现有 CAS 契约。并发同 revision 只有一方成功；失败方候选完整保留。
2. 个人草稿默认私有；不能因为同房间、在线状态、公共 SSE 或前端合并 store 被隐式共享。显式分享要展示共享范围，服务端核验归属、房间角色和资源访问权。发布候选不等于自动采用。
3. 公共 Timeline 仅包含有权公开的消息与摘要，保留 actorId/author/时间/顺序/可见性，具体字段以现有 schema 为准。多人公共消息不能降级为同一个匿名 user role。
4. 反馈关联具体版本；成员离开、刷新、权限撤销、共享链接撤销后仍执行授权检查。候选被拒绝或冲突仍能由有权者查看，不强行覆盖。
5. 现有 Room 目标、开放任务、笔记、操作记录等已完成能力应保留可发现入口（如作品菜单或房间详情），而非为了简化直接删除持久数据或业务功能。
6. 对外分享与房间内分享区分；撤销公开链接不能绕过现有策略。公共成员不能获取他人私人 Run、附件或工具结果。

---

## 10. 目录与组件边界（逻辑目标，不强制搬迁）

当前公开仓库存在 `web/`、`server/`、`gateway/`、`desktop/`、`docs/`、`skills/`、`scripts/` 和 pnpm workspace。尤其 `web/package.json` 同时含普通与 hosted Vite 构建；审计时必须覆盖两个实际入口，不只改一个演示页面。

```text
web/                              # 保留真实入口、构建配置及路由
  [existing app entry and hosted entry]
  [shared UI layer]
    ui/                           # 复用基础 primitive
    assistant-ui/                 # AI 交互组件/组合
    blocks/                       # 已审查的外部组件
  [feature layer]
    home/ room/ creation/ artifact/ contribution/ settings/
  [runtime layer]
    assistant-adapter/ event-projection/ transport/
  [renderers]
    image/ web/ document/ code/
  [styles]
    tokens.css / globals.css
server/                           # 保留现有 domain、Harness、API、persistence
  [existing harness / tools / providers / domain services]
docs/refocus/
  audit.md
  component-inventory.md
  runtime-decision.md
  progress.md
  acceptance.md
  screenshots/
```

上述方括号表示职责边界而非真实路径。先寻找可复用文件与调用方，再小步调整；不因目录名称不一致重写项目。业务服务不应依赖外部 UI 组件；UI primitive 不直接调用数据库或自行维护授权。新增依赖必须记录必要性；使用现有 lockfile 和包管理器。若引入 Tailwind/shadcn 需要大迁移，优先保留现有 CSS 体系，选择可兼容的 primitive 或少量移植。

---

## 11. 禁止事项（产品与工程）

- 禁止把 M5R 当作加功能机会，或建立全新的独立前端/后端应用替代现有项目。
- 禁止把所有能力集中到同一三栏/多栏工作台，常驻巨大 Agent 日志或任务面板。
- 禁止为生图、文档、网页等重复实现消息输入、Agent Loop、Run 管理与持久化。
- 禁止将演示图中未实现的内容变成假按钮、固定样例数据或虚构在线人数。
- 禁止直接复制未经许可的第三方源码、未经兼容性验证的依赖；禁止为匹配示意而进行无关框架迁移。
- 禁止将 CSS Token 简化演变为重写用户 Artifact 内容；禁止改变已有安全隔离、额度、权限、审批和持久化契约。
- 禁止将原 G5 勾选、模拟网关通过、视觉快照通过视为真人试用/真实模型/生产通过。
- 禁止在未经授权情况下使用真实密钥、真实供应商费用、生产部署、对外公开数据。

## 12. 分阶段实施清单（Codex 按顺序执行）

编号使用 `M5R-00` 至 `M5R-26`，避免与原清单冲突。P0 是阻塞项，P1 可在核心链路完成后根据收益落实，P2 不在本阶段开发。每批次先确认前置项，通过最小范围测试后再进入后续批次。任何阶段不得凭文档勾选自称完成。

### Phase A — 审计与基线（M5R-00～04）

| ID | 优先 | 任务 | 交付 / 验收 |
|---|---|---|---|
| M5R-00 | P0 | 阅读实际仓库、原计划、验收契约、参考图；审计所有页面、路由、组件、按钮、数据流、依赖 | `audit.md` 含实际路径、调用方、证据、保留/合并/删除/隐藏/替换、风险；首批不改业务 |
| M5R-01 | P0 | 建立产品约束与任务追踪；合并到现有 AGENTS.md（如无则新增，保留原工程规则） | `progress.md`、产品约束、冲突处理记录；原任务 ID 与 Gate 不改 |
| M5R-02 | P0 | 记录当前工作树、构建入口、测试命令、主要页面状态和核心流程 | 基线 commit/branch、非敏感截图、测试结果；已有失败单独记录，不伪造绿色 |
| M5R-03 | P0 | 审计现有 assistant-ui、AI SDK adapter、消息与工具 UI、两种 Web 入口及运行状态 | 实际组件/事件/Store 对照；识别重复实现与迁移风险 |
| M5R-04 | P0 | 审计 Looseleaf 样式与所有第三方候选组件 | `component-inventory.md`；标明许可、兼容性与必要性；列出可安全替换文件 |

**Gate A：** 审计覆盖实际代码而非假想目录；建立可复现基线与小批次方案。第一轮 Codex 任务在此处先交付报告，待项目所有者确认再实施。

审计表必须包含以下列（每个真实页面/组件一行）：

```text
实际路径 | 路由/调用方 | 当前职责 | 可见控件 | 状态来源 | 是否重复 | 处理策略 |
目标位置/组件 | 保留契约 | 风险与回退 | 测试证据
```

对每个按钮分别标注：Primary / Secondary / Contextual / Advanced / Remove；对 Remove 说明是否存在替代入口和调用方，确认不丢业务能力。删除死代码前查找静态与动态引用、测试、样式、可访问名称和深链接。

### Phase B — 视觉基础（M5R-05～08）

| ID | 优先 | 任务 | 交付 / 验收 |
|---|---|---|---|
| M5R-05 | P0 | 统一黑白灰主题 Token、字号、间距、边框和状态语义 | 主题变量、Light/Dark/System 切换、对比度检查 |
| M5R-06 | P0 | 迁移通用按钮、菜单、弹窗、抽屉、头像、输入框和反馈 primitive | 不重复定义样式；键盘、焦点、触控验证 |
| M5R-07 | P0 | 替换 Looseleaf 的宿主视觉，清理经验证无用的样式/依赖 | 核对旧主题残留；不改变用户作品内容 |
| M5R-08 | P1 | 选择性复用 Bencho / Byunie 组件；统一主题与降级行为 | 每个引入项有授权和兼容记录；无实际需求不安装 |

**Gate B：** 所有已改宿主页面颜色、文字、间距一致；暗/亮主题真实切换；无新增视觉框架冲突；两种 Web 构建入口可运行。

### Phase C — Agent UI 与运行适配（M5R-09～13）

| ID | 优先 | 任务 | 交付 / 验收 |
|---|---|---|---|
| M5R-09 | P0 | 用一条真实链路对比现有 adapter 与 ExternalStoreRuntime | `runtime-decision.md`：选择理由、数据流、实际测试结果、回退；无收益不迁移 |
| M5R-10 | P0 | 统一私人/个人 Agent Thread、Message、Composer、附件、流式渲染 | 复用 assistant-ui；旧重复实现有调用方迁移证据 |
| M5R-11 | P0 | 统一运行摘要、工具卡、审批、停止、失败恢复 | 真实 Run 映射；无虚构步骤；状态完整、权限正确 |
| M5R-12 | P0 | 统一 Artifact Renderer 与结果卡，注册最少业务 Tool/Data UI | 图片/网页/文档使用统一契约；隔离预览、未知工具降级 |
| M5R-13 | P0 | 验证刷新、断线、快照/增量、并发、取消、过期审批 | 独立线程和游标；无重复 Run、消息、私有数据串流 |

**Gate C：** 选定主适配路径并证明可恢复、可取消、可授权；旧能力不退化；至少三类真实支持产物能在相同对话结构中展示。若现有路径存在阻塞，先修复并记录原因，不用第二套长期运行状态掩盖问题。

### Phase D — 核心产品路径重构（M5R-14～20）

| ID | 优先 | 任务 | 交付 / 验收 |
|---|---|---|---|
| M5R-14 | P0 | 简化首页与导航，统一开始创造入口 | 无需配置工具；创建/加入/继续最近房间可达；旧深链接可用 |
| M5R-15 | P0 | Room 默认双栏，舞台、公共 Timeline、成员/邀请 | 当前共同作品突出；实际成员消息可辨识；无常驻第三栏 |
| M5R-16 | P0 | 个人/私人 Creation Mode，固定引用与按需预览 | 无作品时单列，有作品时双栏；退出不取消；公共交流可召回 |
| M5R-17 | P0 | 打通分享、公共贡献、反馈与继续创造 | 不共享私人历史；版本固定；两个独立成员可互相接续 |
| M5R-18 | P0 | 简化创造历史、候选、比较与采用 | CAS/权限/冲突提示；历史可恢复；不同候选完整保留 |
| M5R-19 | P0 | 收纳配置与活动任务，保留所有必要入口 | 不丢待审批、任务恢复、额度和权限功能；无伪造设置页 |
| M5R-20 | P0 | 适配移动 Web、空态、加载、错误、离线和权限拒绝 | 360/390/768/1024/1440px 实测；软键盘、焦点、切换状态正常 |

**Gate D：** 从首页到共同成果的完整路径可以真实运行。Room、Creation、History、Settings 等布局符合参考的层级与收敛原则，而不是逐像素复制。所有重要能力在默认界面或可发现的上下文入口存在；没有隐藏后无法操作的安全功能。

### Phase E — 产品验收与发布边界（M5R-21～26）

| ID | 优先 | 任务 | 交付 / 验收 |
|---|---|---|---|
| M5R-21 | P0 | 两个独立浏览器会话的共创端到端测试 | 图片、网页、文档；分享、采用、旧版、刷新、离线和独立恢复 |
| M5R-22 | P0 | 权限、预览安全、并发、Run 生命周期全回归 | 既有 M0–M5 和 Room 相关测试；§13 安全用例通过 |
| M5R-23 | P0 | 界面快照与可访问性检查 | 主题和视口截图；键盘流程；实际按钮/面板差异统计 |
| M5R-24 | P0 | 至少两名非技术成员完成真人无指导试用 | 匿名化试用记录、卡点、修正结果；完成 M5-43/G5-7 实际证据 |
| M5R-25 | P0（授权依赖） | 真实授权模型网关验证，检查三类作品及实际运行行为 | 使用明确预算与非生产数据；无授权则标记 BLOCKED，不伪造通过 |
| M5R-26 | P0 | 汇总 M5R、原 G5 与 Room Gate 验收 | `acceptance.md`，明确通过/失败/待外部条件；只有必要 Gate 关闭后再恢复 M6 |

**Gate E：** M5R 的产品、技术、安全验收分别有证据；原 G5 按原条款判定，不因 M5R 自行改写。真实网关与生产发布属于独立边界，未授权不得执行，也不得因为模拟测试通过而声称生产可用。真人测试无法由 Codex 自行冒充，应提供测试脚本并等待真实记录。

---

## 13. 测试矩阵与验收脚本

优先复用当前 pnpm workspace、测试框架及 `scripts/` 中的实际命令。已核对 `web/package.json` 提供 `typecheck`、`build`、`dev:hosted`、`dev:mock`；从仓库根目录可按实际配置检查 `pnpm --filter @cocraft/web typecheck` 和 `pnpm --filter @cocraft/web build`，其余脚本先读真实 package.json，不杜撰测试命令。保留所有基线测试；必要时扩展相同测试框架，不为视觉改版新增重型测试体系。

| Case | 操作 | 必须结果 |
|---|---|---|
| T01 首次个人创作 | 新用户打开首页并发送自然语言 | 不需配置模型/MCP；进入真实线程、可看结果 |
| T02 创建与加入 | A 开房，B 通过邀请进入 | 共同目标、身份和授权一致；无权限不可进入 |
| T03 公共与私有 | A 普通公共聊天，再进入私人工作区 | 普通聊天不误触发 AI；B 不见私人内容 |
| T04 三类成果 | 分别创造图片、网页、文档 | 真实持久化、正确预览与授权下载 |
| T05 版本引用 | 从 V4 创作，期间他人采用 V5 | A 的基线仍固定 V4，提示共同版本更新 |
| T06 双人候选 | A/B 从同一基线并行创作并分享 | 两个候选独立保存，贡献归属准确 |
| T07 并发采用 | A/B 对同一 expected revision 发送采用 | 仅一方成功，另一方有冲突提示且候选保留 |
| T08 历史恢复 | 查看旧版，再恢复或从旧版继续 | 旧记录不可变，新采用/版本有记录 |
| T09 离线与恢复 | A 断开、B 继续、A 重新加入 | 公共快照与独立游标恢复一致，无重复事件 |
| T10 多 Run | A 开两独立线程，B 也创建 Run | 状态独立；切换不串内容，不误停其他 Run |
| T11 停止 | 运行时按停止，再重复点击/刷新 | 真实取消请求，终态正确，无迟到覆盖 |
| T12 审批 | 待审批、刷新、过期、拒绝、重复确认 | 真实服务端授权与幂等；过期不可执行 |
| T13 失败与未知 | 模型错误、工具未知结果、重试 | 保留草稿，脱敏提示，不盲目重复副作用 |
| T14 私有权限 | B 请求 A 私有 run/asset/attachment/stream | 服务端拒绝，不经公共事件泄露 |
| T15 公开链接 | 分享到房间、公开链接、撤销后访问 | 权限及缓存行为符合原契约 |
| T16 预览安全 | 恶意 HTML、危险链接、跨窗访问、脚本 | 不接触宿主凭据或 DOM，不执行未授权行为 |
| T17 生命周期 | 运行中切换页面/房间/主题、再返回 | 服务端继续，UI 恢复原线程；退出不是停止 |
| T18 移动与无障碍 | 小屏、软键盘、Tab、Escape、中文输入 | 主要功能可达；焦点/键盘/IME 正常 |
| T19 状态投影 | 重复、乱序、迟到事件与序列缺口 | 去重、正确恢复，终态不回退 |
| T20 真实服务 | 授权后测试真实模型及工具 | 真正产生三类成果；记录预算、失败和供应商限制 |
| T21 现有兼容 | 普通/Hosted Web、既有深链接与 Harness 开关 | 原有已支持链路及构建不退化 |
| T22 视觉回归 | 截图比较、主题切换、不同作品类型 | 没有卡片堆叠、重复输入框、假状态、溢出 |

### 13.1 非技术用户试用（不可用自动化代替）

选 2 名及以上不熟悉 Agent/Git 的实际成员，提供一个目标而不是操作教程：“请你们一起做一个周末旅行网站，加入各自喜欢的景点图片和说明，选定你们都喜欢的一版。”观察完成情况；不给出按钮位置，除非已阻塞并记录。另安排图片或文档修改任务。记录实际时间、错误操作、用户表述、是否需要指导；只记录必要信息并匿名化。

| 建议体验目标（不是现有成绩） | 测量方法 |
|---|---|
| 创建/加入房间约 30 秒以内（登录后） | 从首页开始计时，排除网络/身份验证异常并单列 |
| 首次发起创作 ≤3 次主要交互（不计文字输入、模型等待） | 记录实际点击/导航步骤 |
| 无需理解 Agent、MCP、Skill、Git | 不指导完成第一件作品；访谈 |
| 从他人作品开始创作 | 直接选作品并对话，无需手工创建分支 |
| 分享成果 | 一个主要操作，必要时确认范围 |
| 默认桌面房间 ≤2 个主内容面板 | 截图审计；抽屉不是常驻第三栏 |
| 多人并行贡献不中断 | 两人独立创作并反馈，离线后另一人继续 |
| 能理解 Agent 运行状态 | 观察用户能否说出在做什么、如何停止/恢复 |

目标值可依据试用调整，但不能通过修改统计口径掩盖问题。失败项应有整改和复测记录。若需要大量教学才能完成，优先修改 UI 和流程，而不是继续写教程或堆功能。

---

## 14. 每批次 Codex 交付模板

```md
# Batch M5R-XX ~ YY
- 状态：NOT_STARTED / IN_PROGRESS / PASS / FAIL / BLOCKED
- 基线：branch / commit / worktree（敏感信息不记录）
- 本批用户价值：
- 实际变更路径：
- 复用的组件及来源：
- 删除/合并/隐藏的重复项：
- 保留的 API / 权限 / 版本 / 运行契约：
- 截图：相对路径、视口、主题、状态；不含私人数据
- 测试：完整命令、实际结果、失败与未执行项
- 数据或安全风险：
- 回退方式：
- 未解决事项与阻塞：
- 下一批任务及前置依赖：
```

阶段完成必须附证据。组件复用只在确实使用且验证后计入；如果代码仍然维护两套相同 UI/状态，应说明兼容窗口和清理条件。验收图使用真实本地页面截图，并标注 MOCK / REAL；不要拿本规范中的设计图作为完成证据。

---

## 15. 可直接合并进 AGENTS.md 的长期约束

将下面内容合并进现有项目指令，保留原有构建、测试、业务和安全要求，不盲目覆盖文件。

> CoCraft is an agent-native multiplayer creation space. Users imagine, discuss, create, share, and remix together. The product is not an admin dashboard or an AI toolkit. Keep the default experience minimal and non-technical.
>
> - Conversation first; Artifact first; Multiplayer first; Progressive disclosure; Reuse first.
> - Preserve one unified server-side Agent Harness and authoritative domain state. Do not duplicate agent loops, message persistence, or run state per media type.
> - Use assistant-ui as the primary AI conversation UI. Compose its supported primitives and adapters instead of recreating Thread, Message, Composer, streaming and Tool UI. Public room timelines keep real multiplayer identity and permissions.
> - Use centralized modern monochrome design tokens; prefer verified, licensed external components. No Looseleaf styling as new visual baseline. Do not add unnecessary panels, permanent buttons, badges, gradients, or nested cards.
> - Room defaults to shared artifacts + public conversation. Private creation is on demand. Never expose private drafts or raw tool traces. Sharing, adopting and risky operations require explicit scope and server authorization.
> - Keep immutable versions, fixed base references, CAS adoption, durable runs, recovery, cancellation, approvals, sandbox, and existing permissions. No fake states or unsupported actions.
> - Audit and reuse before adding code. Avoid unapproved rewrites, migrations, deployments, real paid calls and dependency churn. Do not discard local changes.
> - A task is done only when actual implementation, relevant tests, user experience, and remaining blockers are reported. Do not claim human testing or production verification without evidence.

### 15.1 一次性启动提示词

把本文件与 `assets/` 一起放到 `docs/refocus/`，然后对 Codex 发送：

```text
请完整阅读 docs/refocus/CoCraft_Product_Refocus_M5R.md 以及 assets 中全部界面参考图，
再阅读仓库现有开发清单、Room 计划、README、AGENTS.md、验收记录与真实代码。

从现在开始，暂停 M6/M7 的新增功能，执行独立的 M5R Product Refocus 阶段。
核心目标是让 CoCraft 真正成为以 Codex-like Agent Harness 为执行核心、
像 Minecraft 一样可以多人自由创造的 Web 产品。不是 AI 工具箱或项目管理后台。

遵守本文产品约束、组件复用、数据安全、运行时与版本契约，不推翻已有 Harness。
使用 assistant-ui 作为 Agent 交互基础；评估并复用 Bencho / Byunie 中合法兼容的组件，
以参考图为设计意图，收敛默认界面。不得添加假按钮、伪造状态或额外业务模块。

本轮只做 Phase A（审计与基线），不修改业务实现，不提交推送、不部署、不调用真实付费模型。
请输出真实源码路径、现有问题证据、页面和控件的处理矩阵、assistant-ui 适配现状、
Looseleaf 清理范围、第三方组件许可与兼容性、分批迁移顺序、验收测试及风险回退。
将审计结果写入 docs/refocus/audit.md 等本文规定的追踪文档；如有路径冲突先说明。
不要把建议目录当成真实目录。完成 Phase A 后汇报并停止，等待我确认再进入 Phase B。
```

后续每次让 Codex 执行一个阶段或更小批次，例如“按照 M5R 规范，执行 M5R-05～07，保留所有原契约；完成后提交实际测试结果和双主题截图”。不使用“帮我全量优化 UI”这样的无限范围指令。

---

## 16. 来源与参考图说明

公开资料核对日期：2026-12-08。

- [CoCraft 仓库 / README](https://github.com/Smart-Power99/CoCraft) — 当前里程碑与验收状态。
- [原多人 AI 共创沙盒开发清单 v2](https://github.com/Smart-Power99/CoCraft/blob/main/CoCraft_%E5%A4%9A%E4%BA%BAAI%E5%85%B1%E5%88%9B%E6%B2%99%E7%9B%92_%E5%BC%80%E5%8F%91%E6%B8%85%E5%8D%95_v2.md) — M5-39～44、G5、M6 依赖及现有业务契约。
- [原 Room 产品设计与开发计划](https://github.com/Smart-Power99/CoCraft/blob/main/CoCraft_Room_%E4%BA%A7%E5%93%81%E8%AE%BE%E8%AE%A1%E4%B8%8E%E5%BC%80%E5%8F%91%E8%AE%A1%E5%88%92.md) — 原房间产品方案与独立验收，Codex 应以本地完整版本核对。
- [web/package.json](https://github.com/Smart-Power99/CoCraft/blob/main/web/package.json) — 已安装依赖和普通/Hosted 构建脚本。
- [assistant-ui 官方](https://www.assistant-ui.com/)；[ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store)；[文档索引](https://www.assistant-ui.com/llms.txt) — 按当前安装版本查阅相关 Runtime/Tool UI 文档。
- [Bencho Blocks](https://bencho.dev/blocks) — 参考组件名称；授权与源码可用性须按组件审计。
- [Byunie UI](https://ui.byunie.com/components) — 用户指定参考，此次目录无法读取，不宣称已经核验具体组件。
- [Looseleaf](https://kevintngo.github.io/looseleaf/#/foundations/color) — 旧视觉参考，不再作为新设计依据。

`assets/00-bencho-user-reference.png` 为用户提供的原始截图；其余 8 张 PNG 是根据本次产品讨论重新绘制的 CoCraft 界面设计参考，包含示意性城市作品、头像、文字和运行状态。它们不是第三方网站实时截图、不是当前仓库截图、不是已实现 UI，也不是要求使用其中示意素材作为实际作品。参考的重点是布局、信息密度、视觉层级和交互关系；组件细节以合法复用和真实行为为准。所有图片通过相对路径嵌入本文，务必保留目录结构。

---

**最终判定：** 如果两个普通用户能自然地从共同想法出发，通过 Agent 创造真实作品，互相分享与接续，过程中不需要学习技术术语，CoCraft 就正在走向正确方向。否则，停止增加功能，继续改善核心创作飞轮。
