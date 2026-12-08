# M5R 外部组件与宿主样式清单

Phase A 审计于 2026-12-08，基线 `0d5cbfc`。当时只读取源码、许可和现有锁文件。Phase B 的实际取舍见下方。维护负责人按库注明，CoCraft 接入由对应实施批次负责。Vite 产品当前以客户端渲染为主，SSR 栏反映源码限制，未运行候选组件的 SSR 或集成构建。

## 已锁定或已有的组件

| 来源、版本和许可 | 实际路径和依赖 | 使用与兼容判断 | 下一批改动与验证 |
| --- | --- | --- | --- |
| [assistant-ui 官方仓库](https://github.com/assistant-ui/assistant-ui) · AgentbaseAI · MIT · `@assistant-ui/react@0.15.32`、`@assistant-ui/ai-sdk@0.0.16` | 锁文件现有依赖。Hosted 的 `components/HostedThreadProjection.tsx`、普通 Web 的 `src/Conversation.tsx`。React 19.3.0；AI SDK 适配 peer 为 `ai ^7.0.101`，项目锁 `7.0.163` | 两个 Vite 入口均已构建。官方 API 示例随版本变化，通过本地类型决定可用 hook、回调和 primitive。候选 composer、viewport、parts 复用无需换 UI 框架。保持现有纯客户端接入 | M5R-09～13 先按 [运行时审计](runtime-decision.md) 验证。业务审批/附件/分支继续走 CoCraft。 |
| [Looseleaf](https://github.com/kevintngo/looseleaf/tree/4bdb647) · Kevin T. Ngo / contributors · MIT | [基线版本的来源和许可证](https://github.com/Smart-Power99/CoCraft/tree/af9d04ca0b4734600c69e6df34b81c651c9c0bf2/web/hosted/looseleaf)。源码副本只供 Node 生成素材，运行期是 SVG/PNG/CSS 和 Kevin Sans 字体。 | 老浅色宿主的真实依赖。新主题不能单靠换变量清除烘焙的颜色和墨线。 | 分批下线见下表。仍分发素材时保留 MIT 许可，旧截图和历史版本保留。 |
| [shadcn/ui](https://github.com/shadcn-ui/ui) · shadcn/ui contributors · MIT · 未选定组件提交 | 源码型 registry。仓库现有原生 `RoomDialog`、表单和焦点处理，未发现 Tailwind 或 shadcn registry 配置。 | 先复用原生 dialog、按钮、菜单和现有可访问交互。上游示例的 Tailwind、Radix 或 Base UI 依赖按具体项目选择核对，SSR 视 primitive 而定。 | 只有现成 primitive 缺口有明确复用收益才选具体文件，锁提交、记录许可证和 CSS 适配，不运行整站初始化。 |

## Bencho 与 Byunie

Bencho 以 Lorenzo Cabra 的公开仓库提交 [2702ce8](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7) 为证据。下列七个候选均存在于该提交的公开源码树，并受该树的 [MIT 许可证](https://github.com/cabralorenzo/bencho/blob/2702ce8f983519794a9268bb61abd8c282b66fa7/LICENSE) 覆盖。商业使用和再分发须保留许可声明。商店内其他组件和 Pro 按各自条款审核。上游演示项目用 React 19、Vite 8、TS 6，CoCraft 使用 React 19、Vite 7、TS 5.9。候选的安装方式仅评估为按提交复制需要的 TSX/CSS，映射颜色并保存出处，避免复制演示数据、字体、示例网络图片和声音。下表中的兼容结论为源码评估，待 Phase B 的构建、主题及交互验证。

| 候选源码 | 实际依赖与兼容性 | 判断、目标和验证 |
| --- | --- | --- |
| [Huddle](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/huddle) · `Huddle.tsx/.css` | `@outpacelabs/avatars`、`@phosphor-icons/react`、`framer-motion`，浏览器 effect 定时模拟说话，菜单无命令，令牌需要映射 | 借鉴紧凑排列，用现有 `Avatar` 和授权成员列表。无在线 TTL 证据，去掉麦克风、语音、随机头像及伪状态。用成员变更与窄屏验证。 |
| [Context meter](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/context-meter) · `ContextMeter.tsx/.css` | `framer-motion`，交互依赖 hover/pointer，演示占用与 Compact 行为需移除 | 暂缓。现有 TokenBudget、上下文与额度属于不同事实，先证明有当前授权线程的真实分母与分子。必要时只在高级菜单做只读统计，同时提供触屏和键盘入口。 |
| [Image compare](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/image-compare) · `Compare.tsx/.css` | 仅 React，无动画包。含 slider、键盘、pointer cancel，拖动含惯性。浏览器逻辑需做 Vite 及必要的 SSR import 验证。 | **首选候选**。现有 `WorkVersionComparison` 只在双方均为可读的固定图片版本时可试用。保留现有并排视图，验证授权地址、图片尺寸差异、触控滚动和 reduced motion。未有收益或权限/手势验证失败则沿用并排。 |
| [Emoji reactions](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/emoji-reactions) · `Reactions.tsx/.css` | `framer-motion`、`lucide-react`，motion、长按、计数和本地状态需重接，含 window 和 layout effect | 暂缓。已有 AI 回复反馈、文字版本反馈，不能将其当作持久多人 Emoji 计数。 |
| [Step player](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/step-player) · `StepPlayer.tsx/.css` | 仅 React。动画播放进度自驱动，含浏览器 motion 判断 | 借鉴信息密度，保留现有 `RunToolProgress` 和 assistant-ui parts。时间条不映射运行进度，无明确总量时不显示百分比。 |
| [Todo tower](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/todo-tower) · `Tower.tsx/.css` | `lucide-react`、浏览器拖拽、layout effect，演示 TODO 与拖动状态 | 暂缓。现有 `RoomTasks` 是协作任务，现有 Run/Tool 状态是执行事实。两者均不应与可删除的演示砖块绑定。 |
| [Asset swap](https://github.com/cabralorenzo/bencho/tree/2702ce8f983519794a9268bb61abd8c282b66fa7/blocks/asset-swap) · `Swap.tsx/.css` | `framer-motion`、`lucide-react`，金融交换演示语义 | 暂缓。选择浏览版本和采用是不同命令，沿用 `CandidateList`、原生选择器和现有确认。 |
| [Byunie UI](https://ui.byunie.com/components) · 维护者、版本、源码与许可待确认 | 官方目录浏览工具不可达，直接请求返回 HTTP 403。公开 GitHub 搜索未确认可归属的授权源码。 | 仅作参考，当前可复用组件为零。已有 CSS/primitive 覆盖最小实现，拿到官方许可与可核对源码后再登记。 |

搜索、创建菜单也按真实能力显示。当前可复用 `RoomList` 创建房间和私聊、`RoomHome` 的同源邀请链接处理。无全站作品搜索的用户入口验收，不从示例移植预设搜索结果。

## Looseleaf 退出顺序

| 位置 | 现在的作用 | 后续操作与删除条件 |
| --- | --- | --- |
| `web/hosted/src/main.tsx`、`styles/tokens.css`、`web/src/style.css` | Hosted 的 Kevin Sans、`color-scheme: light` 和 `--ll-*`；普通 Web 有独立调色板 | B05 从两个入口映射共用语义颜色，迁移主题状态与字体。旧 `--ll-*` 和生成器仍有引用时保留。生成资产的契约不受主题切换影响。 |
| `styles/common.css`、`styles/layout.css`、`styles/paper.css` | 按钮与焦点、字段、蒙版图标、纸面、胶带、消息样式 | B06～07 逐个替换皮肤，保留禁用/可见焦点/forced-colors、弹层与键盘规则。CSS selector 迁完再移除，禁止整文件盲删。 |
| `styles/auto-summary.css`、`chat-polish.css`、`model-dialogue.css`、`room-content.css`、`room-studio.css`、`images.css`、`panel.css` | 自动总结/纸面、对话、舞台、工作台、预览、焦点与尺寸 | 按页面替换覆盖色和纸面装饰，保留滚动、响应式、附件、ARIA 和状态语义。非资产导入的硬编码色与 `--ll-*` 也需查全。 |
| `pages/RoomPage.tsx`、`components/{RoomStudio,Timeline,MessageBubble,MessageActionBubble}.tsx` | `Stamp` 或其确认上下文的真实调用方 | 用语义文字/状态替代章面。确认事项和自动总结的来源、撤回、操作可见性保留。先迁移 `Stamp.tsx` 的调用，`useConfirmations.ts` 里的领域反馈先迁出再考虑换目录。 |
| `web/hosted/src/looseleaf/{materials,fonts}`、`web/hosted/looseleaf/{generate.ts,upstream,README.md,LICENSE}` | 仅宿主在用的烘焙素材、字体与生成链 | 宿主 TSX/CSS、生成器、docs、构建入口及测试均无依赖后，成组删除废弃材料和生成工具。需要时用生成器 `--check` 核对过渡期一致性。保留尚在分发的许可证。 |
| `web/hosted/src/room-lab/room.css`、`docs/design/ui/` | 独立原型样式、历史设计资料 | 原型单独验证，保留历史证据。Arch/验收文档中的旧素材路径不当作生产运行依赖。 |

Phase B 起用 `rg -n 'looseleaf|--ll-|ll-stamp|KevinSans' web scripts`、两套 Vite 构建和 dist 资产清单联查。对照本批 Hosted 主 CSS 467.23 kB（gzip 94.67 kB）与 Legacy 普通 Web CSS 7.06 kB（gzip 2.36 kB），度量后续变化。包体数字来自打包输出，未进行运行时性能基准。


## Phase B 实际取舍

- 引入 Bencho Image Compare 的同框分层、裁切和分隔线，用原生 range 替代弹性曲线、惯性和自定义指针循环。组件在 `WorkVersionComparison` 的两份同源授权图片之间按需打开。默认使用原并排比较，加载失败自动回退。外链媒体仍保留既有点击加载行为，不会作为叠图的自动请求。客户端不缩放改变图像比例，两图各按原比例适配同一框，仍可切回并排查看各自细节。React/Vite 两套构建通过，无新增运行依赖或 Tailwind。来源固定到本页记录的 Bencho 提交，分发包含 [完整 MIT 许可证](../../web/hosted/public/licenses/bencho-image-compare.txt)。
- Byunie 在 Phase A 无法核对源码和许可，本批无引入。其余 Bencho 候选对当前阶段没有需要新增的行为，继续用现有成员、版本和进度组件。
- Hosted 宿主移除 Looseleaf 字体、纹理、生成代码与状态章，替换公共样式中的贴图、摆动和手绘外框。原确认视图仍读取既有确认 API，`useConfirmations` 已移到状态目录。Room Lab 继续独立运行并共用主题，历史方案仍可从基线追溯。
