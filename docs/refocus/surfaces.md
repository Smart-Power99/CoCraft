# 页面与控件处置矩阵

基线 `0d5cbfc`。路径简称 `H` 为 `web/hosted/src`，`L` 为 `web/src`。列内同义控件的桌面/移动副本、同一按钮的忙碌/确认后标签及重复列表项共用一项分类。输入、选择器、分页和可执行附件操作与其控制的命令同类。按控件归类：

- **P** Primary · 当前界面主要操作。
- **S** Secondary · 辅助导航和等价安全退路。
- **C** Contextual · 有作品、消息、任务、错误或权限时显示。
- **A** Advanced · 归入设置或按需展开。
- **R** Remove · 删除重复入口或纯演示控件，表内列出对应替代。

证据缩写 **INT** 为本批 Hosted 整合 Chrome，**OLD** 为 Hosted 关闭态 Chrome，**IMG** 为图片 Chrome，**LOC** 为普通 Web Chrome 和服务端 foundation，**LAB** 为 Room Lab 测试。具体命令与范围见 [基线](progress.md)。标「源码」的条件分支没有独立浏览器结果，后批依 [验收矩阵](acceptance.md) 补测。

## 路由、身份和导航

| 实际路径 | 路由/调用方 | 当前职责 | 可见控件 | 状态来源 | 是否重复 | 处理策略 | 目标位置/组件 | 保留契约 | 风险与回退 | 测试证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `H/main.tsx` | `web/hosted/index.html` | 加载 App 和 11 份 CSS | 无 | Vite、浏览器 viewport | 与 Local 有独立主题 | 保留入口，修改主题导入 | 共用主题原语 | Hosted 静态包 | 逐块回退样式 | build |
| `H/App.tsx` | `/`、所有 Hosted 路由 | 启动、登录守卫、主壳、桌面/移动分流 | S 个人头像/设置；C 启动重试；R 重复壳内设置入口 | AppContext、route、媒体查询 | 首页分 managed/legacy，设置跨壳重复 | 合并导航呈现 | Home、侧栏、移动抽屉、账户入口 | 登录 next、邀请、设置与任务深链接 | 保留原路径兼容，切回旧壳 | INT/OLD |
| `H/pages/RoomHome.tsx` | App `/` managed | 首页聚合任务与房间 | S 加入/打开邀请；C 任务链接、读取重试 | `/api/me/tasks`、同源邀请 | 建房和新私聊由 RoomList 同时用于 rail | 修改首页优先级 | 主要 Composer；任务移活动/房间详情 | 只读会话、同源邀请、任务链接 | 输入失效可从旧列表回退 | INT 01 |
| `H/components/RoomList.tsx` | 首页、桌面 rail、移动抽屉 | 最近房间和个人对话，创建表单 | P 创建确认；S 新建房间、最近房间/私聊、取消；C 读取房间/私聊重试；A 示例展开和选例；R 首页重复新对话按钮，替代为开始创造 | AppContext、`/api/me/chats`、房间创建接口 | 双显示有价值，重复新建调同命令 | 复用创建/选择，去重重复 CTA | 造物间、我的创作、最近导航 | 未读、角色、目标/长度、空状态和 starter 有实际入口 | 首发保持幂等，复用当前调用 | INT/OLD |
| `H/components/DesktopRail.tsx` | 桌面壳 | 侧栏折叠、RoomList、设置 | S 首页、展开/收起、设置；R 折叠态第二个设置（头像和齿轮等价），保留头像账户菜单 | railState、AppContext | 折叠态头像与齿轮均去 `/settings` | 合并入口 | Home 导航和账户菜单；Room 按需召回 | 导航状态、键盘快捷键和焦点 | 保留键盘可达路径后移除副本 | INT/OLD |
| `H/components/MobileRoomDrawer.tsx` | 移动 Room/私聊 | 侧拉房间导航 | S 首页/设置/关闭，内层 RoomList 本表同类 | App、dialog、AppContext | 与桌面不同呈现 | 保留能力，合并导航结构 | 移动账户/房间抽屉 | Esc、触发点焦点恢复 | 切屏焦点、关闭不能停止 Run | INT/OLD |
| `H/components/BrandMark.tsx` | 首页、侧栏、登录 | 字标和铅笔图案 | 无，外层链接由调用方负责 | props | 无 | 替换宿主视觉 | 简洁现有品牌标识 | 可读品牌和导航名称 | 禁止误删外层可访问名 | build、截图 01 |
| `H/components/RailTooltip.tsx` | DesktopRail、RoomList | 折叠导航提示 | 无独立按钮 | 聚焦、hover、anchor | 两处复用同 hook | 保留或复用基础提示 | 同一 tooltip primitive | 键盘焦点、关闭 | 复测 hover 与 focus 后替换 | 源码、INT 导航 |
| `H/pages/SetupPage.tsx` | `/setup` | 初始化站点 | P 创建并进入、初始化表单 | 启动状态、setup API | 无 | 保留，改状态样式 | 受保护启动界面 | 初始化口令、密码规则和失败 | 首次/已初始化重定向 | INT setup、源码 |
| `H/pages/LoginPage.tsx` | `/login?next=` | 登录后返回目标 | P 登录、昵称密码 | 登录 API、白名单 next | 与邀请内登录表单相似而命令不同 | 合并表单 primitive | 登录 | 安全的 next、提交序列 | 保留登录命令，下线重复样式 | INT/OLD |
| `H/pages/InvitePage.tsx` | `/invite/:token` | 邀请注册、登录加入与已加入分流 | P 进入/加入/登录并加入；S 返回/去登录、新成员/已有账号、退出换号；C 错误重试、当前表单 | 邀请和身份 API | 登录字段重复，加入契约独立 | 保留邀请交互，统一布局与字段 | 加入房间 | 过期/撤销、角色、成员管理 | 保留 token 路由和错误 | INT/OLD、hosted-rooms |
| `H/components/Avatar.tsx` | 房间、消息、账户 | 身份头像 | 无独立控件 | 服务端 ID/名称、颜色映射 | 可替代 Huddle 演示状态 | 保留并重新组合 | 房间头成员列表 | 不把头像颜色当在线 | 检查溢出和可访问名称 | INT 截图 |

## Room、作品和私人创作

| 实际路径 | 路由/调用方 | 当前职责 | 可见控件 | 状态来源 | 是否重复 | 处理策略 | 目标位置/组件 | 保留契约 | 风险与回退 | 测试证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `H/pages/RoomPage.tsx` | `/rooms/:id?task=`、`/chats/:id?starter=` | 连接会话、外层头部、Timeline/Composer、RoomStudio | S 返回、打开列表、邀请、成员；C 关闭各类额度/错误/确认提示、重试、回列表；A 设置；R 桌面房间头「设置」与 rail 同命令时合并至账户，房间本地设置另保留 | useRoom、AppContext、角色、route | 私聊和 Room 多态共享，部分设置重复 | 保留容器与连接，减少呈现分支 | Room 头、个人 Creation 头 | 403/撤权、task、starter、发送/Room scope | 某标签移动后深链仍直达 | INT/OLD |
| `H/components/RoomStudio.tsx` | RoomPage 公共房间 | 舞台、选作品、公共聊天、定位私人/直接编辑 | P 空态发起/在当前版私下创造；S 作品/聊天、切作品、聊天显示/收起；C 查看版本/候选、收藏、编辑目标/目标记录、任务、进展、笔记、操作记录/返回、重试、工作区；A 直接编辑；R 常驻工作区及全屏/还原抽屉模式钮，替代为独立私人入口和返回 | stage 摘要、room revision、activeRuns、本地 root 和 workspace、自动总结 | 发起与私下继续有多个入口；同一作品层有多组常驻操作 | 修改布局，折叠多余入口 | 双栏 Room + Creation Mode + 作品/房间菜单 | 当前采用、历史固定、公开进展、自动总结与直接编辑能力 | 收起面板不取消 Run；旧工作区可恢复 | INT 02–04 |
| `H/components/RoomPanel.tsx` | RoomPage 成员/邀请 | 改名、成员权限、邀请、Room 自动设置 | P 保存改名、生成邀请；S 成员/邀请 tab、关闭、取消；C 复制、设置角色、移除/离开及确认、撤销、邀请角色/期限；A 房间自动总结及并发 | useRoom、members、invites、me.role | 与外层角色/邀请有入口，无业务重复 | 合并为房间详情/邀请 | 成员列表、权限和邀请面板 | owner/editor/viewer、撤权和复制回退 | 403 仍收敛，保留焦点 | INT、hosted-rooms |
| `H/components/RoomContent.tsx` | RoomStudio 的 view | 操作、候选、目标、笔记、进展、版本、分享和采用 | P 确认发起/贡献/改版、发送反馈、保存名称、确认采用/替换；S 取消/返回预览、查看版本/原消息/基线/当前版、打开公开链接；C 读取重试、发起操作、导出、候选/任务/目标/原话链接、取消确认、更新笔记、重命名、收藏、固定引用、历史/对比、撤回、下载/复制、从此版私下继续/试新方案/私下试做、讨论；A 文件检查、格式/操作范围/引用及公开链接创建/生成/撤销、取消采用 | room revision、getWork、expectedHeadVersionId、固定版本反馈、笔记/操作 API | 公开发起和私人续作与舞台重复入口，Room 版本和工作区对照渲染部分重复 | 保留命令，拆分按需呈现，合并同命令 CTA | 历史抽屉、预览上下文、分享/采用确认、Room 详情 | 版本不可变、CAS、公开链接、下载授权、反馈范围、任务/笔记历史 | 只迁移触发位置；改版、替换、撤回和取消采用分开 | INT、M5 version/adoption |
| `H/components/CandidateList.tsx` | RoomContent 候选 dialog | 候选状态、列表、翻页 | C 查看、重试、上/下一页、标为未采用、撤回候选 | listCandidates/updateCandidate、role | 舞台 pending 和候选入口呈现重复 | 保留查询、合并列表入口 | 历史抽屉候选区 | 待采用/采用/标记/撤回，候选可读 | 失去权限后恢复与空态 | INT、R2-05 |
| `H/components/RoomGoalEditor.tsx` | RoomContent goal | 目标更新及历史 | P 保存目标；C 读失败重试、冲突后保留修改、目标记录、更早记录 | 目标 revision/CAS | 无 | 保留并迁房间头详情 | 目标抽屉 | owner、冲突保留草稿 | 不覆盖其他人更新 | INT |
| `H/components/RoomTasks.tsx` | Home、RoomStudio、RoomContent | 协作任务列表、详情、关联 | P 创建、认领/完成；S 查看全部、详情；C 选基线、公开选项、看源、关联成果/Run；A 其他任务状态变更、取消 | 共享任务 API、revision、actor、Run | 首页、舞台、详情多处可发现入口 | 收纳，保留独立协作任务语义 | 房间详情、我的参与 | 原状态、权限、任务链接 | 与 Agent 活动上下文可区分 | INT、hosted-m5-tasks |
| `H/components/RoomWorkbench.tsx` | RoomStudio 抽屉/全屏 | 私聊、固定 base、手稿保存/分享确认 | P 开始创作、分享为候选/确认；S 与 AI 对话、我的草稿、返回编辑；C 重试、从空白开始、用 AI 回复、编辑/预览、对照、保存草稿、载入副本、选择分享配图 | 私有 chat、草稿 revision、base、附件、现有 Timeline/Composer | 与 RoomStudio 启动入口、RoomContent 版本预览部分重复 | 改为按需 Creation，图片/比较复用 | 对话/真实 Preview、分享 | 草稿锁、固定引用、私人消息、明确公开正文/图片 | 不能自动采用，退出后可恢复原草稿 | INT、R1/R2-02/03 |
| `H/components/LiveWorkEditor.tsx` | RoomStudio 直接编辑 | 单编辑者现场、预览、发布 | P 更新版本；S 退出；C 预览切换、重连、直接编辑字段 | live edit session、Room SSE | 与私下创作界面相似但可见性不同 | 保留，隐藏到授权菜单 | 高级直接编辑 | 编辑锁/租约、公开可见和版本生成 | 保留角色、退出释放锁 | INT、hosted-room-content |
| `H/components/ImageCreation.tsx` | RoomWorkbench | 私人图片运行和逐张发布 | P 生成/修改；C 移除参考、取消运行、重试/读状态、保存、逐图继续/分享、重载图片；A 尺寸、张数与参考设置；R 迁移后独立「创作图片」输入块，替代统一 Composer 的媒介配置和真命令 | image config、Run snapshot、私有 image asset、room | 有专属 prompt、状态和结果，Local 图片不同 API | 合并可共享展示和输入，保留真实图像命令 | Composer 附件/参数菜单、Image Renderer | 重试、供应商等待、每图 ACL 和分享粒度 | 逐媒体迁移，可退回原 ImageCreation | IMG/INT、hosted-m5-images |
| `H/components/WorkPreview.tsx` | 舞台、详情、工作区、对比、实时编辑 | Markdown、安全 HTML、图片/视频 | C 加载外链媒体、打开原链接 | text/MIME、已授权资源 | Renderer 已共享，部分调用方类型不同 | 保留安全逻辑，规范入参 | 统一 Artifact Renderer | 过滤、sandbox、CSP、外链 opt-in | 用户 HTML 不进宿主，下载保持授权 | INT、hosted-m5-web-doc |
| `H/components/WorkVersionComparison.tsx` | RoomContent | 选择双版本、对比媒体和文本 | C 基准/目标选择、重试 | 版本 API、不可变 ID | 工作区也有自定义 compare | 复用查询/预览和固定 ID | 历史/私人预览比较 | 并排二进制、文本差异和访问权 | Image compare 失败回退当前并排 | INT 05 |
| `H/components/WorkMergeReview.tsx` | RoomContent 比较 | 文本三方合并人工确认 | A 整理建议、编辑冲突、勾选、保存合并候选、放弃 | merge proposal、expectedHeadVersionId | 无 | 保留高级 | 历史/比较的显式菜单 | 人为确认、head CAS、候选单独采用 | 媒体不能进文本合并 | INT M551 |
| `H/components/WorkFavorites.tsx` | RoomStudio/RoomContent | 本人收藏与分页 | C 打开/取消收藏、重新读取、上/下一页 | room+member 的本地存储，API 重新授权 | 收藏状态在两个视图共用 | 保留，入口收纳 | 我的创作或作品菜单 | 本地收藏与版本授权分开 | 登出/撤权不回显缓存作品 | INT、源码 |
| `H/components/RoomDialog.tsx` | 作品、分享、权限相关弹层 | 原生 dialog/focus 管理 | S 关闭 | dialog 与调用方状态 | 各功能已复用 | 保留 primitive | 弹窗/抽屉共用行为 | Esc、焦点归还、后台不可操作 | 复测嵌套来源和打开时机 | INT M56 |
| `H/components/PanelResizeHandle.tsx` | App/RoomStudio rail、聊天、工作区 | 拖拽与键盘布局 | A 动态调整布局；R 工作区高度分隔器随旧常驻抽屉退出，替代 Creation 布局 | CSS 变量、本机 pointer | 多处复用同 primitive | 保留仍需要的行为 | 仅在保留的可调面板 | separator 键盘和触控基本约定 | 固定双栏时减少额外可聚焦元素 | 源码、INT 布局 |

## 对话、运行状态和消息零件

| 实际路径 | 路由/调用方 | 当前职责 | 可见控件 | 状态来源 | 是否重复 | 处理策略 | 目标位置/组件 | 保留契约 | 风险与回退 | 测试证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `H/components/Timeline.tsx` | RoomPage、RoomWorkbench | 时间线、消息树和共享贡献 | S 加载更早/回最新、空态邀请；C 查看/讨论固定版、引用、编辑问题、保存并重新生成、取消、分页、等待反馈 | useRoom 的 message ID/时间/分支 | 私聊有外部 Thread，公共直接渲染 | 私人替换普通渲染，公共独立 | 私人 Thread + Room Timeline | 作者、真实顺序、老消息分页、分支 | 防止重复渲染和 scroll 抖动 | INT/OLD |
| `H/components/HostedThreadProjection.tsx` | Timeline 私有分支 | ExternalStoreRuntime 渲染 text | 无直接工具控件 | 传入外部消息，与 server ID 对照 | 手写组件复用了 Thread 外围 | 扩大 Provider 用途，复用 parts | 唯一 Hosted 私有 adapter | HTTP/SSE 和本地 pending 所属 | 无额外可写 store | INT/OLD |
| `H/components/Composer.tsx` | RoomPage、RoomWorkbench | 文本、附件、@AI、等待、停止 | P 发送/停止当前；C 选择图片、移除/重传图片、移除引用、明确 @、运行中任务展开和逐项停止/取消、错误去设置；A 技能、思考强度；R 只有一个 Run 时重复停止，保留主停止 | useRoom、可授权配置、上传票据、Run/审批 | 手写输入与 Local assistant-ui 已有原语重叠，同 Run 停止分布在消息/输入/列表 | 迁移私人通用原语，公共命令外壳保留 | Thread Composer、Room 输入、授权活动入口 | IME、附件、作用域、待确认、真实终态、逐 Run 取消 | 改用 assistant-ui 需实测乐观发送及撤权；保留后退入口 | INT/OLD |
| `H/components/AiMessageBlock.tsx` | Timeline | AI 内容/公开操作建议/重试/复制 | C 停止、确认执行、重试、去设置、复制、已验证正文链接；R 与同一私有 Run 的 Composer 重复停止时合并 | 模型消息状态、权限、work 建议 | Markdown 和 Run 反馈与其他渲染重复 | 共用 parts、正文及状态 | Agent 消息或公共 AI 消息 | 旧建议确认、错误脱敏与权限 | 复制代码不可混入私有 Trace | INT/OLD |
| `H/components/MessageBubble.tsx` | Timeline | 用户/待发消息和引用 | C 打开固定版、发送失败重试 | 已授权消息和 Pending | 公私复用，呈现可收敛 | 保留公共作者，私人使用 primitive | Room 消息、私人 UserMessage | 引用固定、发送幂等 | 恢复时不重复 append | INT/OLD |
| `H/components/MessageActionBubble.tsx` | MessageBubble | 消息长按/键盘上下文 | C 确认结论、详情、取消确认、发起操作 | 权限、原消息、确认归因 | 与 RoomContent 的操作入口可共享 | 用单一上下文菜单呈现 | Room 消息菜单 | 来源 ID、作者、作用域 | 长按与键盘均可用 | INT、源码 |
| `H/components/MessageAttachments.tsx` | 消息/图片 | 附件网格、大图入口 | C 查看单张/第 N 张 | 授权 URL、尺寸、可加载状态 | 公私共用 | 保留、去胶带装饰 | Attachment Renderer | ACL、预览有限、降级 | 不扩展媒体类型许可 | INT/IMG |
| `H/components/ImageLightbox.tsx` | MessageAttachments | 大图切换与下载 | S 关闭、上一张/下一张；C 下载图片 | 当前附件集、授权 URL、键盘/触控 | 与制品图片预览部分重复 | 保留并共用启动点 | 图片 Renderer 的按需弹层 | 原下载地址、所有权、不可信媒体安全边界 | 点击/手势/焦点复验 | INT/IMG |
| `H/components/ModelReplyControls.tsx` | Timeline/AiMessageBlock | 问答分支、再生成、回应评价 | C 上/下分支、重新生成、评价 | conversation head、版本、feedback | assistant-ui 通用动作可复用呈现 | 迁 primitive，保留命令 | 消息动作区 | 固定分支/历史及评价持久 | SDK 默认编辑不能覆盖持久分支 | INT M2 |
| `H/components/RunWaitCard.tsx` | Composer 私人 | 真实审批/输入 | P 批准或提交并继续；S 拒绝；A 技术详情；C 重试和实际表单字段 | suspension、审批/输入 API、权限、版本 | UI 与旧操作确认分属不同命令 | 保留领域卡，挪入线程/活动 | Approval UI | 授权、过期、重复提交、真实恢复 | 页面关闭不能替代拒绝命令 | INT 06、M3 |
| `H/components/RunToolProgress.tsx` | Composer | 折叠私人工具摘要 | C 展开工具进度 | 已脱敏 Run toolProgress | 与状态和活动区同一 Run 多层展示 | 复用摘要，折叠详情 | Thread 消息运行区 | 公开流不带私人参数/结果 | 无真实工具状态时只显示权威状态 | INT M56 |
| `H/components/PersonalRunStatus.tsx` | AiMessageBlock | 运行与经过时间 | 无独立按钮 | replyState、createdAt 和本地计时 | 与公共及图片状态条重复文案机制 | 统一映射，移除笔/格动画 | 运行摘要 | 分开模型/工具/网络/审批，不伪造进度 | 状态不能被迟到事件覆盖 | INT/OLD |
| `H/components/TaskMemoryControl.tsx` | RoomPage/RoomWorkbench | 个人任务记忆 | A 展开、启用、文本、保存、清空、重新读 | 私有 context API、revision | 设置与工作区可共享 | 收纳 | 高级菜单 | 私有范围、revision、错误可恢复 | 权限变化清缓存 | INT M4 |
| `H/components/AutoChatWidgets.tsx` | Timeline/RoomStudio | 自动总结事件和确认点 | C 看改动/版本、撤回/确认、取消 | auto event、已授权版本 | 和历史/作品 dialog 共享命令 | 保留功能，接统一事件样式 | 公开贡献/房间详情 | 原自动采用/撤回规则 | 不能误改公开触发政策 | INT/OLD |
| `H/components/AutoStageFeedback.tsx` | RoomStudio | 按 auto 状态呈现草稿预览/差异 | 无独立按钮、保留必要状态文字 | 预览事件、真实已提交内容、计时 | 与新状态摘要有部分重叠 | 替换 ghost 纸面展示 | 真实预览/Run 摘要 | 未提交内容与已采用成果分开 | 未完成 UI 不假装已产物 | INT/OLD |
| `H/components/CopyFallback.tsx` | 复制邀请/作品等 | 剪贴板失败可手动复制 | C 选择文本/链接、收起 | clipboard 失败/回退状态 | 已复用 | 保留并主题化 | 通用反馈 | 手动复制可达 | 复测无安全剪贴板环境 | 源码、INT邀请 |
| `H/components/RequestError.tsx` | 启动、加载、运行与设置 | 真实请求错误和重试 | C 重试 | 调用方 error、retry | 局部错误/不同展示重复 | 扩大复用 | 共享状态 primitive | 保留可恢复数据和实际错误 | 不能把 403 当空态 | INT M56 |

## 设置、普通 Web 和原型

| 实际路径 | 路由/调用方 | 当前职责 | 可见控件 | 状态来源 | 是否重复 | 处理策略 | 目标位置/组件 | 保留契约 | 风险与回退 | 测试证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `H/pages/SettingsPage.tsx` | `/settings?section=account/models/agents/skills/mcp/room-agent`（择一） | 分组、已访卡、深链接和焦点 | S 全部设置/房间列表、设置分类；A 模型/个人助手/技能/MCP/管理员设置项 | route、me.isAdmin、managedTools | 入口重复，六类状态不同 | 保留 section，简化目录 | 账户菜单、设置区 | 原 link/角色与焦点 | 未授权 section 不展示 | INT/OLD |
| `H/pages/AccountSettings.tsx` | Settings account | 昵称、密码、登出 | P 保存昵称或修改密码；C 展开密码表单；S 退出登录 | me/account | 无 | 保留 | 账号 | 服务端校验与注销 | 退出清授权数据 | 源码、INT登录 |
| `H/pages/ModelSettings.tsx` | Settings models | 平台默认/个人网关 | P 保存网关并使用；A 平台/个人切换、网关字段/密钥显示或清空、读取/添加/移除/设默认、模型选择/思考强度 | me.model、服务端设置返回 | Local 也有网关设置但协议不同 | 放高级，复用表单 | 模型与供应商 | 不回传已保存密钥，无模型时显式状态 | 暂无证据支持统一自动路由，按真实配置显示 | INT/OLD、源码 |
| `H/pages/PersonalAgentSettings.tsx` | Settings agents | 个人/工作区助手配置 | P 保存；C 重试；A 助手范围、提示、模型、权限与输出限制 | agent settings、revision | 两 scope 一表 | 保留 | 高级创作配置 | scope 权限与限额 | 读失败不得覆盖已有配置 | INT M4 |
| `H/pages/RoomAgentSettings.tsx` | Settings room-agent | 管理员房间 AI | P 保存；C 重试；A 模型/网关、密钥、回复模式、冷却、指令、生成参数、技能开关 | 管理员 API | 与个人模型字段样式重复 | 保留权限，收纳 | 管理员高级设置 | 明确自动模式与默认配置 | 无保存配置默认值单独测试 | INT M4、hosted-room-agent |
| `H/components/RoomConcurrencySetting.tsx` | RoomPanel | 每房并行限额 | A 增加/减少 | 房间配置和角色 | 无 | 保留收纳 | 房间高级配置 | 房主限制和服务器上下限 | 滥用/并发条件实测 | 源码、INT |
| `H/pages/McpSettings.tsx` | Settings mcp | 个人/工作区连接和工具 | P 保存连接；A 作用域、连接选择、地址/凭据、清空、工具展开/检查、启停 | MCP policy、ACL、revision | 无 | 保留收纳，样式换 | 外部工具设置 | 密钥、作用域、真实检测 | 请求失败不得伪启用 | INT M3/M56 |
| `H/pages/SkillSettings.tsx` | Settings skills | 选择默认和启用内置技能 | A 默认及启用；C 重试 | preferences、技能查询 | Composer 有本轮选择，语义不同 | 保留 | Skills 设置 | 默认、本轮、停用规则独立 | 读失败不写默认值 | INT |
| `H/pages/SkillPackages.tsx` | Settings skills managed | 受控技能包版本 | P 安装/更新；A 范围、选择、文档/附件、启停、卸载/确认；S 取消 | 账号/房间授权、版本视图 | 与内置技能接口不同 | 保留 | Skills 高级 | 固定版本、授权及错误 | 限制文件和不能回显密钥 | INT M3/M56 |
| `L/main.tsx` | 普通 Web `/`，macOS WebView | Local 最近和启动 | S 新对话、历史项、导航抽屉开/关、模型设置；C 加载错误重试 | /api/threads、settings、本机 loading | 与 Hosted 导航视觉重复而域不同 | 复用视觉原语，保留 Local 主壳 | 本机对话入口 | 历史、媒体、桌面托管接口 | 保留两个构建和应用壳 | LOC |
| `L/Conversation.tsx` | Local App | AI SDK Thread 与独立图像区 | P 发送/停止、生成图片；S 对话/图片；C 设置模型、添加参考、选择参考/下载、Markdown 链接；A 本轮技能 | SDK chat、Local images API、refs | Hosted 已有相似 UI，媒体/持久语义不相同 | 保持 Runtime，复用 primitive 和 Renderer 的安全子集 | 统一主题的 Local Creation | 模型配置、流式、图片上传引用与保存 | 不能凭 Hosted 接口假定 Local 能力 | LOC、foundation |
| `L/SettingsDialog.tsx` | Local App | LiteLLM 模型、key 与测试 | P 保存设置；S 取消/关闭；A 网关、访问密钥/清空、读取列表、对话/图片模型 | Local settings/模型发现 | 与 Hosted 表单字段重复，认证域不同 | 保留 API，共用对话框/样式 | 本机模型配置 | 脱敏和本地数据隔离 | 空配置可以通过设置恢复 | LOC foundation |
| `H/room-lab/RoomLab.tsx` | `/room-lab/` 开发原型 | 模拟成员、草稿/候选/共同版本/临时聊天 | A 模拟成员/布局、生成、场景、抽屉、比选、发送及采用；R 这些模拟控件均不进入生产，真实入口见 Studio/Workbench/CandidateList | fixture 内存状态 | 原型模拟了现有业务 | 保留独立验收原型 | 开发 Lab | 历史设计行为、单独测试 | 不作真实房间或在线证据 | LAB |
| `H/room-lab/Preview.tsx` | RoomLab | 原型图像/文本预览 | 无独立业务按钮 | 模拟 Piece fixture | 与生产预览概念相同，测试输入不同 | 保留原型支撑 | 开发 Lab | fixture 保持隔离 | 不引入真实运行与权限 | LAB/源码 |
| `H/looseleaf/Stamp.tsx` | RoomPage/Timeline/RoomStudio/MessageBubble 等 | 状态章面 | 章本身无按钮，调用方按钮见对应行 | props、确认上下文 | 同一状态有标签和章面 | 替换皮肤，语义迁移完成后删除组件 | 标准状态文字和图标 | 原确认、作者、撤回 | 搜调用、样式、读屏文本再删 | INT/OLD、源码 |

删除前对每个 R 项查 import、动态加载、CSS selector、`aria-label`、测试、setup/登录/邀请/任务/设置深链接，以及在关闭态是否还有调用。每个接受删除的批次记下受影响用例和替代入口。当前移除项仅为实施建议。
