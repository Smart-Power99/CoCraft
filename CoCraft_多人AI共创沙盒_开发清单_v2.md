# CoCraft · 多人 AI 共创沙盒开发清单

> **路线：M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7**  
> **目标：让任何人都能与朋友、伙伴和 AI 在同一个共享空间里共同建造、持续演进并留下可追溯的贡献。**  
> 文档类型：项目实施主清单（Roadmap + Backlog + Acceptance Criteria）  
> 修订版本：v2.0 · 共创优先 · 2026-12-02  
> 仓库：[Smart-Power99/CoCraft](https://github.com/Smart-Power99/CoCraft)

---

## 0. 产品定位与开发约定

### 0.1 我们到底在做什么

**CoCraft 是一个受《我的世界》创造模式和 Git 启发的多人 AI 共创沙盒。**

核心理念：**AI 时代，每个人都可以成为建造者；真正有价值的不是一个人用 AI 生成一件作品，而是大家在同一个世界里共同创造、不断叠加彼此的想法，把一件事从无到有、从初稿推进到成熟。**

- 《我的世界》创造模式提供的是共同空间、开放目标、低门槛的建造能力和持续探索的乐趣；不是照搬方块、3D 场景或游戏规则。
- Git 提供的是保留历史、基于同一版本开展独立尝试、比较、采用、分支和追溯贡献；不是要求普通用户学习 Git 命令，也不是宣称任意二进制作品都能自动合并。
- AI 提供的是降低建造门槛的能力：理解自然语言、使用工具、生成和修改作品、参与讨论以及执行分配的任务。AI 是共创伙伴，不是房间所有者或决策者。

CoCraft 的主角是人和他们共同建造的成果。个人对话、独立工作区、生图、定时任务仍然有价值，但应当能够服务于共享建造，而不是形成互不相干的产品孤岛。独自创作也是合法场景：一个人可以先建立自己的房间，之后邀请别人加入；也可以保持私人空间，不被迫共享。

**核心体验循环：进入或创建造物间 → 确定共同目标 → 讨论/领取或发起建造任务 → 人与 AI 产生候选成果 → 成员预览、反馈、比较 → 授权成员采用 → 在共同成果上继续建造。**

例如：三位朋友决定共同制作一个虚拟博物馆网站。A 与 AI 设计页面，B 生成展品插画，C 撰写展览故事并审阅设计；各自的尝试形成可识别的作品与版本，房间持续展示采用的成果。下一位成员加入后，不用重新讲述整个项目，就能了解当前状态并继续贡献。这里的目标、讨论、作品、任务和贡献共同构成一个长期存在的世界。

不是：ChatGPT + 分享链接 + 多人聊天；也不是面向开发者的 Agent 配置平台。底层 Harness 是建造引擎，而不是产品本身。

### 0.2 产品核心对象与关系

| 对象 | 普通用户看到的概念 | 内部实现建议 |
|---|---|---|
| 共创造物间 | 大家一起建造的空间 | 复用 Room/Workspace + ACL |
| 共同目标 | 我们想建成什么、现在做到哪里 | Room brief + revision；初期可为结构化简介 |
| 建造任务 | 我在做什么、谁在做什么、需要谁确认 | Task（业务意图，可关联多个 Run） |
| 讨论 | 所有人可见的交流、针对作品的反馈 | Room timeline / private thread / version discussion |
| 作品 | 共同世界中的一个成果 | Artifact + 现有作品领域对象 |
| 候选与采用版本 | 尝试中的方案、大家当前使用的版本 | Immutable versions + adopted head + CAS |
| 贡献 | 谁做了什么、基于什么、AI 帮了什么 | 由业务操作/版本/Run 派生的贡献记录 |
| AI 执行 | AI 正在帮谁做哪件事 | Run / Step / Tool Call |
| 自动任务 | 按约定持续维护或建设 | Schedule / Job / Run |

约束：一个房间可包含多件作品；任务可关联具体作品和基线；同一作品可存在多个候选版本，但 MVP 只维护一个房间采用指针。房间不是全量共享的 Agent 上下文，也不是一个巨型单一 Git 仓库；共享与私人内容有明确边界。贡献归因区分发起人、人工编辑者、AI 执行者和采用者。初期从已有记录投影贡献，不另造一套复杂账本。

### 0.3 北极星体验与产品验收

以下均为待验证的目标，不是现有产品实测指标。

- [ ] P-01 非技术用户能创建或加入造物间、了解共同目标与当前作品，不必配置 Agent、MCP、Skill 或模型。
- [ ] P-02 房间成员能直接通过自然语言创建真实作品，也能把个人尝试有意识地贡献到房间。
- [ ] P-03 两个以上成员能围绕同一个目标并行建造，明确看到谁正在做什么、各自的成果以及待反馈事项。
- [ ] P-04 同一作品上的并行修改产生独立候选版本；能比较、讨论、选择采用并追溯旧版本，不发生静默覆盖。
- [ ] P-05 新加入或隔天返回的成员可从目标、已采用作品、开放任务与最近变更继续建造，无需通读所有聊天记录。
- [ ] P-06 AI 能在权限和额度内参与房间建造；关页、断线或失败后任务状态可恢复，成员可停止自己的任务并安全重试。
- [ ] P-07 房间共享、私人草稿、公开分享、采用版本和外部写入有清晰权限，敏感动作由授权人决定。
- [ ] P-08 普通用户默认感知创作成果和共同进展；高级用户可以查看运行细节、配置能力。
- [ ] P-09 共同成果能持续演进，作品版本保留贡献者和来源，成员离开房间不会悄悄抹去已经采用的贡献（隐私删除依产品规则处理）。

北极星指标建议：**每周有效共创房间数**（至少两位不同真实成员有实质贡献，且至少一次成果被共享或采用；AI 运行次数、纯浏览、重复请求不计作独立人的贡献）。辅助指标：邀请到首次贡献转化、跨成员接续率、候选到采用率、首件共享成果耗时、次周共创回访率。不得为提升数字强制公开草稿或鼓励无意义生成。

发布前组织至少两组、每组 2–3 名非技术用户进行真实共建测试，至少让两组完成「加入 → 分工或自主发起 → 各自贡献 → 共同采用 → 另一成员接续修改」；记录阻塞与协助次数。独立创作测试仍保留。小样本只用于早期可用性验收。

### 0.4 本清单如何使用

- 每个编号是一个可跟踪的交付任务；`[P0]` 表示本阶段必做，`[P1]` 表示增强，`[P2]` 表示可延后。
- M0–M7 为依赖顺序，不代表各阶段必须完成所有 P1/P2 才能推进。P0 和阶段 Gate 未通过，不开始依赖它的后续功能。
- 一个任务只有在代码、测试、相关文档及回归均完成后才能勾选；不要仅因为创建了文件而勾选。
- 优先保持单体服务及现有业务架构，逐步抽取；不进行一次性全量重写。
- 示例目录、数据表和 API 均为建议契约；必须先在当前分支检查实际源码、已有字段和依赖版本，复用已有实现，不重复建表或重复注册能力。
- 本清单基于用户提供的 `harness-agent-dev-guide.md` 和上一轮 CoCraft 架构讨论整理；不是对当前仓库最新 commit 的完整源码审计。具体改造点以 M0 审计结果为准。

### 0.5 核心架构决策（ADR 基线）

| ADR | 决策 | 理由 |
|---|---|---|
| ADR-001 | 保留 React + Vite、现有 Node.js ESM、assistant-ui | 避免为 Harness 重做整套应用 |
| ADR-002 | CoCraft 拥有 Run 生命周期；复用 AI SDK 的模型协议与流式能力 | 保留独立运行时控制权 |
| ADR-003 | LiteLLM 作为现有模型网关，通过适配器接入 | 保持多模型供应商兼容 |
| ADR-004 | SQLite 起步，持久化从 M0 建立 | 先完成可靠性，再考虑扩容 |
| ADR-005 | 内部事件是执行契约；AI SDK Stream / AG-UI / Room SSE 是外部投影 | 避免 UI 协议反向绑死内核 |
| ADR-006 | 普通聊天先迁移，保留 Hosted / Local 与房间业务兼容 | 降低重构风险 |
| ADR-007 | Agent Definition 是配置；Agent Runtime 是共享执行内核 | 避免每类 Agent 重写循环 |
| ADR-008 | Message Tree、Run Checkpoint、Artifact Version DAG 分离 | 避免聊天分支和作品版本相互污染 |
| ADR-009 | 写入工具必须经过领域服务与权限判断 | 保持多人协作的业务约束 |
| ADR-010 | UI 默认极简，高级配置渐进披露 | 面向所有创作者，而不是只面向开发者 |
| ADR-011 | M1 可保留 SDK 多步循环；M2 对需要恢复的路径明确使用单步执行或具备等价恢复语义的引擎 | 避免两个 Loop Owner 并存 |
| ADR-012 | Room-first 产品语义，个人创作是受控的独立/草稿路径 | 共创不是个人聊天的附加分享功能 |
| ADR-013 | 房间目标、任务、版本、贡献为业务契约；与 Run 执行状态分离 | 支持不同成员共同建造及跨会话接续 |
| ADR-014 | 公共房间事件拥有独立游标；共享采用采用 CAS 与事务化业务事件 | 多人视图收敛，避免私有 Run 泄漏 |

如果 M0 发现现有代码与上述假设不符，应在 ADR 中记录变化与理由，不强行套用。

### 0.6 目标架构

```mermaid
flowchart TD
    U[多个建造者：共同目标 / 任务 / 作品] --> APP[CoCraft 应用服务]
    APP --> ROOM[共享房间 / 采用版本 / 贡献投影]
    ROOM --> U
    APP --> RT[Agent Runtime]
    RT --> RM[Run Manager / Agent Loop]
    RM --> CTX[Context Builder]
    RM --> MODEL[Model Adapter]
    RM --> TOOL[Tool Executor]
    TOOL --> POLICY[Policy / Approval]
    POLICY --> CAP[Built-in Tools / Skills / MCP]
    CAP --> DOMAIN[房间 / 工作区 / 作品领域服务]
    RM --> DB[Run / Step / Event / Checkpoint Store]
    DB --> PROJ[事件投影与订阅]
    PROJ --> U
    S[Scheduler] --> RT
    MODEL --> GW[LiteLLM / Model Providers]
    DOMAIN --> STORAGE[文件与作品存储]
```

原则：应用层依赖 Harness 接口；Harness 不直接依赖 Hosted 业务路由或房间数据库；领域操作通过显式注入的工具与服务执行。

---

## 1. 里程碑总览

| 阶段 | 交付主题 | 用户可感知结果 | Gate |
|---|---|---|---|
| M0 | 架构抽离与执行契约 | 现有功能无回归 | 可测试的状态机和持久化基础 |
| M1 | 统一聊天执行内核 | 个人与最小房间 AI 链路共享 Runtime | 双人房间隔离与旧协议兼容 |
| M2 | 持久化、恢复、消息进阶 | 多人看见一致的活动任务，断线可接续 | 崩溃恢复、幂等、房间事件收敛 |
| M3 | Tool / Skill / MCP / Policy | AI 能安全执行真实操作 | 工具和审批闭环 |
| M4 | Context Engine / 模型能力 | AI 更懂当前任务及作品 | 上下文预算和隔离 |
| M5 | 多人共同建造沙盒 MVP | 共同目标、并行贡献、版本采用、接续创作 | 两人完整共同建造闭环 |
| M6 | Scheduler / Subagent / Loop Agent | 可持续交付、周期自动化 | 独立执行、预算、调度去重 |
| M7 | 产品化与生态扩展 | 普通用户稳定、方便使用 | 可用性、安全、发布门槛 |

推进建议：M0–M2 先做稳定执行内核；M3–M4 做能力装配；M1–M2 就验证最小多人链路，M5 必须让用户真正共同建造。不要为了完成高级 Agent 能力而无限推迟 M5 的用户体验验证。

---

## 2. M0 — 架构抽离、数据模型与状态机

> 目标：在不改变现有产品行为的情况下建立可测试的 Harness 地基。依赖：无。

2026-12-02最终状态：M0-01～31及G0按本阶段原文验收完成，见[最终验收](docs/validation/m0-final-gate.md)。下方保留各批次历史结果；此前额外附加到M0-07/26的真实新旧Runtime比较，按原清单归M1-15/G1-4，仍未实施。HARNESS_ENABLED=1继续明确拒绝，M0完成不表示Runtime已启用；本轮未进入M1。

### M0.1 仓库审计与回归基线

- [x] M0-01 [P0] 记录当前 Git commit、工作分支、Node 版本、锁文件、实际 AI SDK / assistant-ui / Zod 版本及现有测试命令。
- [x] M0-02 [P0] 梳理 Hosted、Local 两种启动模式，画出个人聊天、房间 AI 回复、工作区生成、生图的真实调用链。
- [x] M0-03 [P0] 检查 `server/src/hosted/ai.mjs`、`events.mjs`、`db.mjs`、`models.mjs`、`main.mjs` 及 `shared/litellm.mjs`、`shared/skills.mjs`、`local/main.mjs` 是否存在及职责；如路径变化记录真实路径。
- [x] M0-04 [P0] 列出 `ai.mjs` 内现有模型调用、上下文组装、技能加载、并发控制、取消、消息写入、事件通知和恢复函数，形成「原函数 → 新模块 → 兼容策略」迁移表。
- [x] M0-05 [P0] 审计现有消息结构、分支字段、作品版本、权限、额度、附件存储、SSE 回放机制；标记可复用能力和缺口。
- [x] M0-06 [P0] 为普通聊天、群聊触发、Skill 调用、停止生成、图片生成、作品版本修改建立基线回归测试或可重复的手工验收脚本。
- [x] M0-07 [P0] 建立独立开发分支与数据库备份流程；新增可控功能开关（如 `HARNESS_ENABLED`），支持旧链路回退。

2026-12-02 本批验收见 [M0 审计与回归基线](docs/validation/m0-baseline.md)。M0-07 已完成独立分支、只读备份与恢复演练、`HARNESS_ENABLED=0` 原链路及 `1` 显式拒绝保护；真实 Harness 尚未实现，新旧链路完整切换未验收，保持未勾选。未勾选任何 M0 Gate，也未推进 M1。

### M0.2 模块边界与契约

- [x] M0-08 [P0] 创建 `server/src/harness/`，先实现 `core/`、`schemas/`、`models/`、`events/`、`persistence/`；不创建大量空壳模块。
- [x] M0-09 [P0] 通过 Zod + JSDoc 定义 `AgentDefinition`、`RunInput`、`Run`、`Step`、`ToolCall`、`MessagePart`、`Checkpoint`、`HarnessEvent`、`Usage`。
- [x] M0-10 [P0] 定义 `AgentRuntime.submit/getRun/cancel/resume/subscribe` 接口，明确哪些方法是命令、哪些是查询。
- [x] M0-11 [P0] 定义 `RunRepository`、`EventStore`、`ModelExecutor`、`CheckpointStore` 接口；通过依赖注入隔离数据库和模型供应商。
- [x] M0-12 [P0] 建立 Agent 定义与 Run 的关联规则；Run 记录配置版本、触发来源、主体身份、会话归属、根任务及父任务 ID，不在快照中存储明文密钥。
- [x] M0-13 [P0] 明确 `MessagePart` 支持文本、允许公开的推理摘要、工具调用引用、文件/图片、引用、审批及结构化数据；保留原消息文本字段兼容旧客户端。
- [x] M0-14 [P0] 建立错误模型（`code`、`retryable`、`userMessage`、内部 traceId），对用户隐藏堆栈和敏感参数。

2026-12-02续批见 [M0契约验收](docs/validation/m0-contracts.md)：12项新契约测试、JSDoc接口类型检查、完整98项回归及构建通过。此处完成的是数据/端口契约，未实现状态机、实际Repository或Runtime；M0-07与G0继续未勾选，未进入M1。

### M0.3 Run 状态机

- [x] M0-15 [P0] 实现 `CREATED / QUEUED / RUNNING / SUSPENDED / CANCELLING / COMPLETED / FAILED / CANCELLED` 状态机。
- [x] M0-16 [P0] 实现挂起原因：审批、补充信息、外部任务、重试等待、预算限制；预算挂起只有授权增加预算后才允许恢复，否则明确终止。
- [x] M0-17 [P0] 实现状态转换校验、版本号/CAS 防止并发更新冲突、终态不可重复写入及取消优先规则。
- [x] M0-18 [P0] 定义 Step 和 ToolCall 的独立状态；区分待执行、执行中、成功、失败、拒绝、取消和结果未知。
- [x] M0-19 [P0] 单元测试合法与非法转换、重复完成、取消与完成竞态、挂起和恢复、过期审批等边界。

2026-12-02状态机批次见 [验收](docs/validation/m0-state-machine.md)：191项新测试，完整289项回归、契约类型检查和构建通过。当时M0-17仅有状态/版本守卫，原子CAS未验收；后续M0-20～23持久化批次已闭合并勾选，结果见下一节。未启用Harness、未通过G0、未进入M1。

状态转换最低要求：

| 当前状态 | 允许的后继状态 |
|---|---|
| CREATED | QUEUED, FAILED, CANCELLED |
| QUEUED | RUNNING, FAILED, CANCELLED |
| RUNNING | SUSPENDED, CANCELLING, COMPLETED, FAILED |
| SUSPENDED | QUEUED, FAILED, CANCELLED |
| CANCELLING | CANCELLED, FAILED（仅明确的取消异常） |
| COMPLETED / FAILED / CANCELLED | 无；用户重试创建新 Run |

崩溃恢复允许通过专门的 `recover` 命令将失去租约的 RUNNING Run 安全地重新排队；必须有持久化检查点及恢复依据，不作为普通状态转换开放给客户端。

### M0.4 数据库与事件基础

- [x] M0-20 [P0] 设计增量 migration，复用现有表字段，至少建立 `agent_runs`、`agent_steps`、`agent_tool_calls`、`agent_events`、`agent_checkpoints` 的等价持久化结构。
- [x] M0-21 [P0] 为 Run 与事件提供唯一约束、外键策略、时间戳、索引、schemaVersion；为客户端请求建立按主体与会话隔离的幂等键。
- [x] M0-22 [P0] 实现事务化 `appendEvent + updateRun`，按 Run 分配递增 `seq`；避免出现已发布但未提交的事件。
- [x] M0-23 [P0] 实现 `RunRepository` 与 `EventStore`，支持按 `runId + afterSeq` 查询和排序。
- [x] M0-24 [P0] 实现基础 EventReducer，并用确定性事件序列测试重复、缺口、乱序和回放。
- [x] M0-25 [P0] 加入 traceId、parentRunId、usage 等观测字段；禁止持久化 API Key 和未经授权的隐私内容。
- [x] M0-26 [P0] 验证新数据库、旧数据库升级、备份恢复及功能开关回退；SQLite 迁移必须在副本上先执行。

2026-12-02持久化续批见 [验收](docs/validation/m0-persistence.md)：14项新测试，完整303/303回归、类型检查和构建通过。非空Hosted v10备份副本迁移、Run/事件/检查点故障回滚、双进程同旧快照CAS与重复创建已验证，M0-17闭合。当前启动未接入Harness迁移或执行器，M0-07与G0继续未勾选，下一批M0-24～26。

2026-12-02回放续批见 [验收](docs/validation/m0-replay-recovery.md)：新增32项，完整335/335、类型和构建通过，M0-24/25与G0-2已勾选。24组真实SQLite序列验证顺序/重复/逆序批次一致；强制同步授权、实际成员撤权及仅元数据观测，结构化凭据和注册密钥阻断。未知自由文本密钥不能通用识别，适配器仍需核实输入来源并注册实际凭据。M0-26的副本升级、业务/图片/Harness恢复、事务强杀回滚和禁用态回退通过；无真实新Runtime，完整切换仍未验收，M0-07/26保持未勾选，G0整体未通过。下一批M0-27～31，未进入M1。

### M0.5 共创领域基线（不提前重写产品）

- [x] M0-27 [P0] 审计现有 Room、成员、作品、候选/采用版本的真实关系和权限；明确公共时间线与个人对话边界，绘制双人共创调用链。
- [x] M0-28 [P0] 定义共享建造的业务契约：roomId、taskId（可选）、artifactId/baseVersionId（可选）、actorId、visibility、roomContextRevision。Run 通过引用绑定业务，不直接拥有作品采用权。
- [x] M0-29 [P0] 明确共享目标、任务、贡献和采用版本的事实源；优先复用现有表及字段，只为缺失语义增量扩展。
- [x] M0-30 [P0] 为两个成员分别生成候选、采用冲突、私人草稿隔离、成员离开及断线加入建立基线；记录既有功能是否真实可用，不假定当前实现完整。
- [x] M0-31 [P0] 定义共创 MVP 的核心不变量：公共历史不被个人改写、候选不可静默覆盖、授权采用、贡献可追溯、房间和私人上下文隔离。

最终领域契约见[事实源、权限矩阵、双人链路与不变量](docs/architecture/co-creation-domain.md)。新增5项回归，完整340/340、类型检查、构建通过；采用无CAS、自动总结自动采用和旧在途撤权列为真实缺口，未改产品行为。M0-07/26的开发保护与副本迁移/恢复/禁用回退通过；真实新旧执行比较明确仍在M1-15/G1-4待做，不能把1拒绝启动描述为新Runtime可用。

### M0 Gate

- [x] G0-1 不调用真实模型即可通过模拟执行测试，状态转换有确定结果。
- [x] G0-2 至少 20 组事件回放样例终态一致；重复事件不产生重复消息。
- [x] G0-3 旧版聊天、房间、作品和生图基线无回归。
- [x] G0-4 提交 `docs/architecture/harness-adr.md`、`docs/architecture/current-flow.md` 及真实函数迁移表。

- [x] G0-5 双人共创领域关系与权限矩阵有明确记录，共享/私人边界已落实到 Run 契约和回归基线。

交付物：核心 schemas、状态机、数据迁移、Repository、EventStore、测试和 ADR。此阶段不开发新聊天页面。

---

## 3. M1 — 统一聊天执行内核

2026-12-03最终：M1-01～24及G1-1～5均按本阶段范围通过，见[最终验收与保留风险](docs/validation/m1-final-gate.md)。447/447回归、类型/构建、新旧Chrome16/14项和14次可控基线通过；真实模型沿用已完成3次Qwen。M2未开始，默认0，无提交/推送/部署。以下批次说明保留各自时点。

> 目标：先迁移普通聊天作为技术验证，随后以最小房间 AI 链路证明 Runtime 能支持多人建造。依赖：G0。

### M1.1 Model Adapter 与 Run Manager

M1-01～03已按单步适配范围验收：[实现契约](docs/architecture/model-adapter.md) · [360项回归与边界](docs/validation/m1-model-adapter.md)。Runtime尚未接入，真实模型/切换及G1继续未完成。

M1-04～06已完成submit入队、SDK技能循环及旧Hosted上下文抽取：[385项回归与边界](docs/validation/m1-admission-loop.md)。仅内部组件组合闭环，不宣称生产Runtime或房间入口迁移。

M1-07～09已完成当前文本/只读技能范围的受控执行、取消与安全错误分类：[412项回归与边界](docs/validation/m1-controls.md)。最终Checkpoint不等于公共消息协议或增量恢复，每Run额度授权尚未接入旧Hosted全局额度事实源。

M1-10～12已完成真实输出事件、旧Hosted/UIMessage协议适配及合并增量持久化：[428项回归与边界](docs/validation/m1-output-events.md)。已提交前缀可恢复，streaming快照不代表自动续跑；未切换生产入口或关闭G1。

M1-13～15已完成Hosted个人普通聊天/明确@AI真实入口、原额度/权限/历史及SSE接入，0/1同输入、1→0→1、停止/重试与强杀回退验证：[441项回归与边界](docs/validation/m1-hosted-entry.md)。默认0，Hosted1显式迁移/启用，Local1仍拒绝；其他触发保留。真实模型、客户端后续项和G1未验收，无生产部署。

- [x] M1-01 [P0] 抽取现有模型调用，将 LiteLLM、AI SDK 的模型实例创建及请求转换封装到 `models/ai-sdk-adapter.mjs`。
- [x] M1-02 [P0] 统一模型输出：文本增量、工具请求、可公开的推理摘要、结束原因、用量及错误；保留需要原样回传给供应商的协议字段并限制访问。
- [x] M1-03 [P0] 封装 `executeStep` 或等价模型执行接口；以当前锁定的 SDK 文档验证调用方法，不照抄不兼容版本示例。
- [x] M1-04 [P0] 实现 `RunManager.submit`：认证主体、校验输入、读取 Agent 配置、固定配置快照、生成 Run ID、记录请求幂等键、入队。
- [x] M1-05 [P0] 实现最小 Agent Loop，先复用现有 SDK 的工具循环保持行为；声明 Loop Owner、明确终止条件和最大步数，不再外套一个重复工具循环。
- [x] M1-06 [P0] 将已有上下文构建逻辑抽成最小 ContextBuilder，不在 M1 提前重写记忆和压缩算法。
- [x] M1-07 [P0] 设置单次模型调用超时、最大步数、输出限制、Run 执行期限及基础额度保护；达到限制不得伪装成功。
- [x] M1-08 [P0] 实现 `AbortController` 与取消命令的桥接，确保模型、工具和最终消息状态协调；未能取消的外部操作必须明确记录。
- [x] M1-09 [P0] 统一模型错误分类：认证、限流、网络、上下文超限、供应商异常、内容限制、用户取消。

### M1.2 事件与旧协议兼容

- [x] M1-10 [P0] 定义 `run.started`、`message.started/delta/completed`、`run.completed/failed/cancelled`、`usage.updated` 等最小内部事件。
- [x] M1-11 [P0] 编写旧聊天流协议 Adapter，将内部事件映射为现有 UI 可消费的格式；保留已有房间 SSE 语义。
- [x] M1-12 [P0] 按短时间或字节阈值合并文本增量写库，终态前强制 flush；用户刷新后至少恢复所有已提交内容。
- [x] M1-13 [P0] 改造 Hosted 个人聊天入口，使业务层只负责认证、权限、组装 RunInput、调用 Runtime，不再直接驱动模型。
- [x] M1-14 [P0] Local 与其他房间触发路径可暂保留；选取一个明确 @AI 的房间链路在 M1 后半段迁移，并记录剩余迁移接口；避免同一条用户消息同时触发新旧两套执行。
- [x] M1-15 [P0] 在功能开关下对新旧路径进行相同输入的回归比较，检查消息保存、Token、权限及停止行为。

### M1.3 聊天体验与测试

2026-12-03：M1-16～18完成Hosted个人/工作区assistant-ui投影、普通操作及真实状态/错误恢复，[445项回归与两轮浏览器证据](docs/validation/m1-chat-ui.md)。用户随后授权真实网关，qwen3.7-plus三次真实Hosted请求通过，M1-20的mock+真实要求已满足：[真实联调](docs/validation/m1-real-model.md)。M1-19、21～24及G1继续未验收。

- [x] M1-16 [P0] assistant-ui 接入现有兼容 Adapter；服务端为事实来源，前端 Runtime 为状态投影。
- [x] M1-17 [P0] 普通用户可发送、查看流式文本、停止、复制、重新生成；停止后保留已生成内容。
- [x] M1-18 [P0] 区分排队、正在生成、已完成、已停止、失败；错误展示可操作的重试方式。
- [x] M1-19 [P0] 优化首屏空状态、滚动锚定、移动端输入区域和键盘操作；避免流式内容抢夺用户滚动位置。
- [x] M1-20 [P0] 使用 Mock Provider 测试文本、工具请求、超时、限流、取消、终态竞争；至少用现有一个真实模型完成联调。
- [x] M1-21 [P1] 增加延迟、首 Token 时间、输出 Token、错误率基线；对比旧链路，不预设未测量的性能提升。

### M1.4 最小多人垂直切片

- [x] M1-22 [P0] 在个人聊天通过后，将一个现有房间的明确 @AI 触发接入同一 Runtime；复用原房间 UI 和消息服务，不必等待完整作品工具。
- [x] M1-23 [P0] 两个成员各自发起 Run 时保存真实主体、房间 ID、授权上下文水位；界面展示发起者与运行状态，禁止 AI 消息反复触发自身。
- [x] M1-24 [P0] 以两个真实登录会话或测试账号验证同一房间收到允许共享的 AI 回复；第三个无权账号不得订阅，私有草稿或工具参数不得广播。

### M1 Gate

- [x] G1-1 新 Runtime 完成普通对话，并保留旧客户端行为。
- [x] G1-2 模拟模型错误及用户停止，终态唯一，部分内容正确保存。
- [x] G1-3 同一请求重放不会创建两个 Run 或两条用户消息。
- [x] G1-4 Hosted、Local 和房间原有功能不受影响；开关可以安全回退，已提交新 Run 不被旧路径再次执行。

- [x] G1-5 两名成员使用同一房间 AI 链路可分别发起执行，公共输出正确归因且无重复触发或越权。

交付物：AgentRuntime、RunManager、Model Adapter、最小 Loop、兼容 Adapter 与回归测试。

---

## 4. M2 — 持久化执行、后台任务与断线恢复

> 目标：把 AI 任务与浏览器连接解耦。依赖：G1。此阶段是 M3 审批和 M6 自动化的前置条件。

首批 M2-01～03（2026-12-03）已完成，[验收与依赖](docs/validation/m2-run-api-queue.md)。只验收独立API、授权持久取消及队列领取/续约；Worker调度、在线取消及单步循环接入见[M2-04～06验收](docs/validation/m2-worker-loop.md)。跨进程安全恢复、Room完整恢复和G2仍待后续。

### M2.1 Run API、队列与调度

- [x] M2-01 [P0] 将创建 Run 与订阅 Run 事件拆为独立接口；请求返回 runId，不依赖单个 HTTP 连接维持任务生命周期。
- [x] M2-02 [P0] 实现 Run 查询、取消、事件回放、会话 Run 列表 API；所有读写均鉴权及校验资源归属。
- [x] M2-03 [P0] 建立 SQLite 持久化队列，支持 queuedAt、priority、attempt、leaseOwner、leaseUntil、fencingToken；原子领取任务并续约。
- [x] M2-04 [P0] 实现 Worker 并发上限、每用户/房间并发额度、公平排队和背压；同一私有会话默认串行执行。
- [x] M2-05 [P0] 浏览器断开只取消订阅，不自动取消后台 Run；显式取消必须落库并唤醒 Worker。
- [x] M2-06 [P0] 将可恢复路径的 Loop Owner 切换为 CoCraft 单步循环，或通过 ADR 选择具有等价持久化语义的引擎；模型执行、工具执行与检查点边界唯一。

### M2.2 Checkpoint 与崩溃恢复

已验证安全阶段的进程重启、同一 Run 续步及多个只读工具的部分恢复。已验证失约写入保护、中断结算、待核实事务与用户重试关联。[M2-07～09 验收](docs/validation/m2-checkpoint-recovery.md) · [M2-10～14 验收](docs/validation/m2-interruption-retries.md)

- [x] M2-07 [P0] 定义 Checkpoint phase：before-model、after-model、executing-tools、after-tools；保存模型响应引用、待执行/已执行工具、用量、上下文版本和下一步位置。
- [x] M2-08 [P0] 在模型结果提交后、工具执行前后及 Step 完成时建立事务化恢复边界；Checkpoint 与事件及状态更新一致。
- [x] M2-09 [P0] 实现恢复 dispatcher，根据 phase 继续未完成工作，而不是重新开始整个 Loop；支持一个模型 Step 的多个工具部分完成。
- [x] M2-10 [P0] 过期 Worker 租约的结果不得覆盖新 Worker；使用 fencing token 验证写入，避免双执行。
- [x] M2-11 [P0] 模型生成中途断电时标记未完成尝试，保留已提交内容；只有安全的模型步骤可重新发起，不能承诺 Token 级无损续跑。
- [x] M2-12 [P0] 为外部副作用预留幂等键、外部 jobId、结果核实状态；如果无法确认外部动作是否已经成功，挂起等待核实，不盲目重试。
- [x] M2-13 [P0] 区分用户重试（新 Run，链接原 Run）与系统安全重试（同 Run 新 attempt）。
- [x] M2-14 [P0] 通过故障注入验证进程退出、租约丢失、模型返回后崩溃、工具执行前后崩溃、最终事务前崩溃。

### M2.3 SSE、历史与消息分支

已验证私人会话快照、Run 续流、队列取消、问题与回复分支及终态保留。公共 Room 后续仍使用独立游标验收。[M2-15～22 验收](docs/validation/m2-stream-history.md)

- [x] M2-15 [P0] 建立 `GET /api/agent/runs/:runId/events?after=seq` 或现有等价 API，使用单调序号和事件 ID 支持重连。
- [x] M2-16 [P0] 实现订阅与历史回放的无缝切换，避免读取历史与挂接实时流之间漏事件；客户端检测序号缺口后重新同步。
- [x] M2-17 [P0] 前端刷新后先加载持久化消息及活动 Run 快照，再订阅增量；同一消息不会重复渲染。
- [x] M2-18 [P0] 个人会话使用现有消息分支字段或 `parentId + headId`；编辑与重新生成创建新分支，不删除旧分支。
- [x] M2-19 [P0] 房间公共消息保留公开时间线；个人分支不得悄悄改写其他成员已看到的历史。
- [x] M2-20 [P0] 实现运行中追加消息的明确策略：先支持 FIFO 排队和取消队列项，不隐式注入当前模型 Step。
- [x] M2-21 [P1] 提供消息分支切换、历史分页、跨设备恢复、运行中任务列表；AG-UI Adapter 可在内部事件稳定后逐步增加。
- [x] M2-22 [P0] 定义事件保留、快照压缩和删除策略；事件被清理时向客户端明确要求全量同步，不返回不完整历史。

### M2.4 共享房间状态与接续

公开房间快照、独立游标、撤权和双客户端接续已通过。 [M2-23～26 与 G2 验收](docs/validation/m2-final-gate.md)

- [x] M2-23 [P0] 复用或补齐房间级事件游标；Run 的 seq 只在单个 Run 内有序，不能直接用作房间多 Run 的全局顺序。业务变更与房间事件事务提交或使用可靠 outbox。
- [x] M2-24 [P0] 新加入/重连成员通过房间快照加增量事件获得授权的公共历史、活动 Run 和当前采用版本；检测事件缺口并全量重同步。
- [x] M2-25 [P0] 明确个人任务取消权与房间管理权；断开某个成员的连接不取消他人任务。权限撤销后停止相关订阅、拒绝后续未授权读写。
- [x] M2-26 [P0] 用双客户端验证并行 Run、断线期间他人贡献、重复事件和快照/订阅竞态；公共视图最终一致，私有数据始终不进入公共投影。

### M2 Gate

- [x] G2-1 关闭浏览器后任务继续，重开可看到完整已提交结果。
- [x] G2-2 强制断开 SSE，重连后事件无重复、无缺失；历史与实时流竞态测试通过。
- [x] G2-3 在每个安全检查点强制退出进程，重启后能恢复或明确失败，不盲目重复副作用。
- [x] G2-4 编辑历史消息后旧分支仍可访问；房间公共历史不被篡改。
- [x] G2-5 重复领取、取消、重试、过期 Worker 写入均不产生双执行或非法状态。

- [x] G2-6 两个成员并行执行、其中一人断线重连，双方获得一致的授权共享任务与作品状态。

交付物：Run API、Worker、Checkpoint、持久化事件、前端恢复和历史分支能力。

---

## 5. M3 — Tool、Skill、MCP 与权限治理

> 目标：AI 不只是回复文字，而是可以安全地调用能力完成任务。依赖：G2。

### M3.1 Tool Registry / Tool Executor

- [x] M3-01 [P0] 建立 ToolDefinition：稳定 ID、模型可见名称、描述、输入/输出 schema、来源、风险、权限、超时、重试、幂等及并行属性。
- [x] M3-02 [P0] 实现 ToolRegistry 的注册、发现、版本、名称冲突处理、按 Agent 与用户授权过滤；工具名称适配模型供应商约束。
- [x] M3-03 [P0] 实现 ToolExecutor：参数校验 → 权限判断 → 审批判断 → 持久化执行意图 → 执行 → 结果校验 → 持久化。已用 `load_skill` 实测，持久人工审批与结构化结果见后续任务。
- [x] M3-04 [P0] 建立结构化 ToolResult：status、modelContent、artifactRefs、displayData、error、usage；模型上下文、用户视图和内部日志分别投影。
- [x] M3-05 [P0] 建立 ToolCall 状态与完整事件：requested、started、completed、failed、denied、cancelled；等待审批与结果未知有独立标记。等待审批由模拟写入的真实 Runtime/SQLite 验证，Hosted 用户审批链路依赖 M3-14～17。
- [x] M3-06 [P0] 支持安全的只读工具并行执行；有依赖、写入同一资源或不具备幂等性的工具默认串行执行。
- [x] M3-07 [P0] 实现最大工具调用次数、单工具限时、重试退避、失败分类；模型收到可理解的结构化错误，不能无限重试。
- [x] M3-08 [P0] 将现有技能调用封装为统一工具执行入口；先实现 `load_skill`、`read_attachment`、`read_artifact`（或已有等价工具）。
- [x] M3-09 [P0] 建立 tool contract tests，覆盖无效参数、超时、重复调用、拒绝、取消及副作用结果不确定。

### M3.2 Policy Engine / Human-in-the-loop

- [x] M3-10 [P0] 实现统一 PolicyEngine：Agent 能力 ∩ 当前主体授权 ∩ 资源范围 ∩ 风险和预算；工具内部的领域服务仍必须检查真实业务权限。
- [x] M3-11 [P0] 定义 allow / deny / require-approval 三类决策；默认拒绝未知工具及未知权限。
- [x] M3-12 [P0] 建立 `agent_approvals` 等价表，保存 runId、callId、参数哈希、申请主体、批准人、状态、过期时间。
- [x] M3-13 [P0] 审批前保存 Checkpoint，将 Run 挂起并释放执行并发槽位；模拟写入在真实 Runtime、队列和 SQLite 中覆盖。
- [x] M3-14 [P0] Hosted 批准、拒绝、过期和取消 API 已实测。提交决定后强杀重启恢复同一 Run，并发重复批准只执行一次。审批模拟读工具通用链路已验，外部写入验收见 M3-30。
- [x] M3-15 [P0] 执行前重新验证授权、资源绑定及预算。实测批准后资源版本变动、预算失效和父房间成员撤权均阻止执行。
- [x] M3-16 [P0] 结构化补充信息通过 `request_input` 暂停，支持文本、选项和布尔值，提交后恢复原 Run。普通对话追问仍使用普通回复。
- [x] M3-17 [P0] Hosted 私人对话和工作区显示审批卡。展示动作、影响和费用说明，技术详情默认折叠。Chrome 实测批准、拒绝、刷新和结构化补充表单。
- [x] M3-18 [P0] 工具返回、附件和 SKILL.md 作为模型资料，授权和审批由服务端判定。实测伪造审批声明、跨房间作品请求和模型伪造续步工具均不执行越权调用。真实网页和 MCP 返回待 M3-30 实测。

### M3.3 Skill Engine

- [x] M3-19 [P0] 复用现有 `shared/skills.mjs` 解析 SKILL.md frontmatter、名称、描述、目录和声明版本，Hosted 1 技能目录返回当前账号的启用状态。
- [x] M3-20 [P0] Hosted 私人和公开 @AI 先获得摘要，再加载选定正文及授权引用。实测第二批工具的 Checkpoint 强杀恢复。
- [x] M3-21 [P0] 区分内置技能、用户私有技能、房间共享技能和管理员批准技能。持久 Run 固定内容版本，实测运行中更新并重启仍使用旧版。
- [x] M3-22 [P0] 提供安装、启用、停用、卸载和版本更新。入库内容为 Markdown 正文及声明的静态文本资源。
- [x] M3-23 [P0] 包使用有大小限制的 JSON 文本格式。仅接受声明的引用文件，实测拒绝越界路径和 ZIP 上传。
- [x] M3-24 [P1] 内置网页设计、图像创意、文档撰写和内容改写技能，支持自动加载及用户手选。
- [x] M3-25 [P1] Hosted 设置的独立技能页管理安装及更新，输入区沿用创作技能入口。Chrome 实测窄屏安装、启停和卸载。

### M3.4 MCP Manager

- [x] M3-26 [P0] 复用官方 MCP SDK，实测协议协商、工具发现、HTTP 调用、只读重连和有时限的调用。
- [x] M3-27 [P0] 按用户和工作区保存 MCP 配置及加密凭据，Hosted 使用受控 HTTP，独立适配器通过本地 STDIO 握手。
- [x] M3-28 [P0] 采用稳定的 MCP 工具命名空间、配置和 schema 指纹，接入 ToolRegistry 及统一 ToolExecutor。刷新后仅新 Run 发现新配置。
- [x] M3-29 [P0] MCP 连接与凭据按用户及工作区隔离。部署级地址与工具白名单、现有公网 DNS 校验、禁止重定向和回填脱敏共同约束连接。
- [x] M3-30 [P0] 实测只读、需批准的写入、断线后待核实和禁止自动重发。网页片段以不可信工具数据回填。
- [x] M3-31 [P1] Hosted 设置及 API 提供健康检查、状态、启停、工具详情和故障提示。

### M3.5 共创工具与权限语义

- [x] M3-32 [P0] 共享目标、授权作品读取、候选发布和采用请求复用既有 Room 内容、版本和采用服务。
- [x] M3-33 [P0] 实测通过认证发起成员收窄权限。公开 @AI 读取，授权私人工作区编辑可批准发布，房主可批准采用。
- [x] M3-34 [P0] 只有有权且发起的用户可见审批。版本、基线、revision 和参数摘要参与绑定，采用在业务事务中执行 CAS。实测批准后、恢复前主线变化仍被拒绝。
- [x] M3-35 [P0] 审批及接续复用原 Run 的额度预留。实测房主和编辑分别记各自模型调用额度。

### M3 Gate

- [x] G3-C1 共创工具通过房间 ACL、审批和采用版本校验。实测撤权和批准后更换采用基线。

- [x] G3-1 一次完整 Run 能经过模型调用、工具执行、结果回填，再生成最终回答。已用本机模拟网关和 Hosted 真实 HTTP/SSE 验证技能、附件、固定作品版本路径。
- [x] G3-2 审批可以跨刷新与进程重启恢复；拒绝结果正确反馈模型；审批重复提交不重复执行。Hosted 真实 HTTP/SSE、Chrome 和受控模拟读工具通过。
- [x] G3-3 Skill 正文与引用按需加载，真实本机 MCP 读写经统一 ToolExecutor 回填。
- [x] G3-4 跨房间访问、撤权和资料中的伪造授权被拒绝。MCP 输出保留工具角色，远端工具描述不能授予权限。
- [x] G3-5 实测审批、工具开始、结果未知和 Run 挂起的持久事件。审批卡、工具错误和待核实状态可供用户查看。

交付物：ToolRegistry、ToolExecutor、PolicyEngine、ApprovalStore、SkillRegistry、MCPManager 及工具渲染基础。

---

## 6. M4 — Context Engine、模型管理与 Agent 定义

> 目标：同一套运行时能够可靠地理解不同任务，自动装配适合的模型、技能和工具。依赖：G3。

### M4.1 Context Engine

- [x] M4-01 [P0] 将上下文来源抽象为 ContextProvider：系统/Agent 指令、当前消息、会话历史、房间讨论、附件、作品版本、技能和工具结果。
- [x] M4-02 [P0] 明确上下文优先级与可信度；用户指令、外部数据、工具结果不得混为系统指令。
- [x] M4-03 [P0] 构建前校验每个来源的访问范围，房间 Agent 不得读取成员私人会话，私人工作区不自动共享给房间。
- [x] M4-04 [P0] 固定当前任务目标、会话分支 head、房间历史水位、作品基线版本及配置快照；需要实时信息时通过明确的 ContextProvider 或工具重新查询。
- [x] M4-05 [P0] 实现 TokenBudget：考虑模型上下文窗口、输出预留、工具 schema、附件、多模态及协议开销；未知模型采用保守预算。
- [x] M4-06 [P0] 支持上下文构成统计、预算预警、工具/历史裁剪和大工具结果截断；完整结果存为受控资源引用。
- [x] M4-07 [P0] 实现 Compaction：保留当前目标、用户要求、关键决策、待办、工具结果和作品引用；保留原始聊天历史，不破坏工具调用与结果配对。
- [x] M4-08 [P0] 建立可审计 ContextSnapshot，记录来源 ID、版本、预算、摘要版本及生成模型；避免不必要地重复存储完整敏感内容。
- [x] M4-09 [P1] 使用 SQLite 全文索引支持会话/作品相关内容检索；待明确检索需求与评测结果后再考虑向量检索。
- [x] M4-10 [P1] 实现用户可查看、关闭或清除的任务记忆；长期记忆按空间隔离，不默认记住所有信息。

### M4.2 Model Registry / Router

- [x] M4-11 [P0] 统一现有模型配置，描述 provider、modelId、文本、视觉、工具调用、结构化输出、生图、编辑、上下文上限及凭据引用。
- [x] M4-12 [P0] 区分对话/推理模型、图片模型、Embedding 模型（后者可延后），不假定所有模型都兼容同一协议。
- [x] M4-13 [P0] 实现模型能力校验：任务需要视觉、工具或图像生成时选择兼容模型；不可用时给出解释或备选，不静默忽略用户选择。
- [x] M4-14 [P0] 支持默认模型、用户指定模型及简单规则路由；设置页可以测试连接。
- [x] M4-15 [P0] 统一供应商 usage、真实费用或估算标记、超时、限流及降级策略；仅在兼容且无重复副作用风险时自动回退。
- [x] M4-16 [P0] API Key 仅服务端可读；日志、前端事件、上下文快照不得暴露密钥。
- [x] M4-17 [P1] 对不同供应商建立兼容测试矩阵，包括文本流、工具、多模态、结束原因、取消及 Token 统计。

### M4.3 Agent Registry / Hooks

- [x] M4-18 [P0] 实现 AgentDefinition 注册、版本、默认策略及能力组合；Agent 配置不能突破服务端 Policy。
- [x] M4-19 [P0] 建立内置 Chat Agent、Room Agent、Workspace Agent、Image Agent 定义；此阶段只要求配置与能力映射有效，业务全面接入在 M5。
- [x] M4-20 [P0] 实现可信 Hook 生命周期：beforeRun、beforeModelCall、afterModelCall、beforeToolCall、afterToolCall、afterRun；Hook 参数修改后必须重新校验。
- [x] M4-21 [P0] 记录配置版本、模型版本与技能版本，支持在同一任务执行中保持稳定。
- [x] M4-22 [P1] 提供 Agent 配置高级设置：指令、模型、能力、预算和权限；普通用户不需要自行创建 Agent 即可创作。

### M4.4 共创上下文

- [x] M4-23 [P0] Room Context 优先注入共享目标、当前采用版本、关联任务和授权参考资料，而非整间房的聊天全文；固定 revision/引用便于追溯。
- [x] M4-24 [P0] 为工作中的候选固定基线；共享目标或采用版发生变化时提示可能过期，不静默修改运行中任务的输入。
- [x] M4-25 [P0] 提供可验证的房间进展摘要：已采用成果、尚未完成任务、待决策候选；由业务状态生成事实，AI 只辅助概括并附来源。

### M4 Gate

- [x] G4-C1 房间上下文固定共同目标与版本依据；新加入成员可依授权进展摘要理解当前状态，私人上下文未泄漏。

- [x] G4-1 超长历史触发压缩后能够继续任务，关键约束及未完成工具调用不丢失。
- [ ] G4-2 至少两类现有可用模型完成能力校验和兼容测试；没有相应模型账号时明确记录阻塞，不能假装通过。
- [ ] G4-3 个人、房间、作品、定时上下文隔离测试通过。
- [x] G4-4 更换 Agent/Skill 配置不会破坏已启动的 Run；配置快照无明文密钥。

交付物：ContextBuilder、TokenBudget、Compaction、ModelRegistry、ModelRouter、AgentRegistry、Hooks。

[实现与验收记录](docs/validation/m4-final-gate.md)。G4-2 等待两类真实模型授权，G4-3 的定时上下文等待 M6 的 Scheduler。

---

## 7. M5 — 多人 AI 共创沙盒：共同建造产品 MVP

> 目标：让普通人进入共同空间、贡献成果、选择版本并接续他人的建设，而不是止于个人创作或 Agent Demo。依赖：G4。UI 原型及可用性测试可以提前开展，正式接入以 G4 为前提。

### M5.0 先建立共同建造体验（产品骨架，优先于新增产物类型）

- [x] M5-45 [P0] 房间首页展示共同目标、当前采用作品、成员与活动任务；复用已有房间结构，无需模拟 3D 世界。新建房间允许简单描述目标或先自由探索。
- [x] M5-46 [P0] 增加可编辑的共同目标/简介及 revision，保存编辑人和历史；改目标不覆盖此前任务依据。
- [x] M5-47 [P0] 建造任务最小模型：标题、房间、发起人、可选负责人、目标作品/基线、状态、关联 Run/候选版本；允许直接创作后关联任务，不强制项目管理流程。
- [x] M5-48 [P0] 任务状态由业务命令管理（开放、进行中、待反馈、已完成、取消），不与 Run 状态等同；一个任务可有多个 Run 和多个候选成果。
- [x] M5-49 [P0] 成员可主动开始、领取、交还或参与任务；支持人手工上传/编辑的成果与 AI 生成成果并列贡献，不要求每项贡献都调用模型。
- [x] M5-50 [P0] 在房间内提供统一的作品引用输入：选中作品及版本、输入修改意见、@AI 或直接人工贡献；自动绑定基线与授权范围。
- [x] M5-51 [P0] 房间默认呈现采用成果及待反馈候选；明确「私人尝试」「贡献到房间」「采用为共同版本」是三个不同动作。
- [x] M5-52 [P0] 增加贡献活动时间线，显示谁创建/修改/分享/采用哪个版本、AI 协助来源与变更摘要；从实际业务事件与版本记录投影，不依赖模型自述。
- [x] M5-53 [P0] 提供接续入口：新成员可直接查看共同目标、当前成果、最近变化及开放任务，点击即可基于已有版本继续，不需要理解 Git。
- [x] M5-54 [P0] 第一条产品切片只用一种现有作品类型验证：双人同房间 → 创建基线 → 并行产生候选 → 反馈 → 授权采用 → 第三次接续修改；通过后再推广到图片、网页及文档。

产品 UI 不需要同时出现任务看板、复杂编辑器和聊天三列。建议默认一个房间对话视图，旁边/顶部可打开作品、成员与进度；移动端使用可切换面板。共同目标和采用成果应始终容易找到。

2026-12-07 完成 M5-45/46 与 M5-56：共同目标及历史、采用 CAS 与显式替换。[实现与验收记录](docs/validation/m5-goal-and-adoption.md)

M5-47～54 已完成 Markdown 房间切片，M5-01～03 与 M5-05 的 Hosted 入口已接通。[建造任务、Markdown 共创与首页入口](docs/validation/m5-co-building.md)

### M5.1 统一创作入口（产品优先）

- [x] M5-01 [P0] 设计极简首页：创建/加入造物间、最近共同建造空间、正在参与的任务；个人创作仍可直接进入；不在首页堆满 Agent/MCP/模型配置卡片。
- [x] M5-02 [P0] 统一 Composer：自然语言输入、上传附件、选择参考作品、发送/停止；自动模式默认开启，专业参数放在可选入口。
- [x] M5-03 [P0] 提供从共同目标出发的示例：一起做网站、共创绘本、共同制作活动方案；同时保留文本、图片、网页、文档等独立创作提示，新用户可直接点击进入创作而无需配置环境。
- [x] M5-04 [P0] 根据用户明确意图和已授权能力路由到普通问答或创作 Agent；不清楚且会影响产物时才追问。
- [x] M5-05 [P0] 确定个人造物间、共创房间及对话关系；尽量复用现有业务对象，不重复建立一套 Workspace/Room 数据结构。
- [x] M5-06 [P0] Hosted 房间、工作区和 Local 聊天逐步切到共享 Runtime；分别通过功能开关迁移，保留原有业务行为与权限语义。
- [x] M5-07 [P0] 将原文本标记式作品操作（如当前分支确有 `@@COCRAFT_ACTION`）逐步迁移为结构化工具，并保留历史兼容；不再依赖自由文本触发写入。

M5-04/06/07 已完成本阶段入口与迁移验证。[创作 Agent 与运行入口](docs/validation/m5-creation-runtime.md)

### M5.2 Artifact 与版本系统

M5-08～18 的 Artifact、工具、版本与分享闭环见[本地验收](docs/validation/m5-room-artifacts.md)。

- [x] M5-08 [P0] 复用现有作品/候选/采用版本体系，定义 Artifact 作为实际执行产物；只有缺失部分才补建表与索引。
- [x] M5-09 [P0] Artifact 包含 owner、scope、runId、mimeType、storageKey、checksum、size、创建时间及来源；文件存储复用现有后端，不把大文件放进事件正文。
- [x] M5-10 [P0] 作品业务版本引用 Artifact，记录 parentVersion、baseVersion、creator、runId、变更摘要；历史版本不可原地覆盖。
- [x] M5-11 [P0] 实现 `create_artifact_draft`、`read_artifact`、`revise_artifact` 等工具，委托现有领域服务执行；重试时防止重复创建版本。
- [x] M5-12 [P0] 作品生成完成后以结构化 `artifact.created`/`artifact.updated` 事件通知前端，并关联到对应对话。
- [x] M5-13 [P0] 支持作品预览、下载、复制内容、重命名、继续修改和版本切换；作品结果不能只是聊天中的代码块或失效 URL。
- [x] M5-14 [P0] 每次修改固定一个基线版本；多人同时编辑时分别生成候选版本，采用操作校验最新 revision；冲突时引导重新选择或基于新版本修改。
- [x] M5-15 [P0] 版本回退通过新指针或新版本实现，不因 Run checkpoint 回退而自动撤销已发布业务操作。
- [x] M5-16 [P0] 作品预览采用安全渲染：HTML 隔离 iframe/独立 origin、CSP、脚本权限及网络访问控制；Markdown/文件内容防 XSS；下载使用受控资源地址。
- [x] M5-17 [P0] 实现私有草稿、房间共享、显式公开的状态与权限；分享链接可撤销，未授权访问返回拒绝。
- [x] M5-18 [P1] 提供版本对比（文本 diff、图片并排、网页预览）、候选作品收藏及简洁的作品历史。

2026-12-03 完成可独立审阅的版本体验。作品详情可切换版本历史，选择基准版和目标版，查看 Markdown 差异、图片并排或隔离的静态网页预览。候选收藏按账号和房间保存在当前浏览器，作品区可重新打开或取消收藏。版本详情沿用现有读取权限。2026-12-07 完成 M5-08～18 的 Hosted Artifact 集成与复验。

### M5.3 图片创作（保持对话式，不做复杂工作台）

- [x] M5-19 [P0] 将现有图片生成/编辑服务封装为 `generate_image`、`edit_image` 工具，接入统一 Runtime、预算和 Artifact 系统。
- [x] M5-20 [P0] 支持用户自然语言生成图片、上传参考图、基于上一张图片继续修改、指定比例与数量（参数依据实际模型能力）。
- [x] M5-21 [P0] 明确请求参数时支持直接生图路径，跳过不必要的 LLM 规划；同样经过 Run、Policy 与用量记录。
- [x] M5-22 [P0] 外部异步生成任务保存 jobId、幂等键、请求摘要、状态查询信息；长时间等待时挂起 Run 并释放 Worker。
- [x] M5-23 [P0] 处理外部回调或轮询、重复通知、过期、失败及用户取消；未能撤回的供应商费用明确展示。
- [x] M5-24 [P0] 用户能看到生成中、失败、结果预览和重试；每次生成可独立保存为作品或候选版本。
- [x] M5-25 [P0] 图片与参考图按资源 ACL 读取；临时 URL 到期后能通过授权接口刷新，不把临时 URL 当永久作品 ID。

2026-12-07 完成 M5-19～25 的 Hosted 实现和本机模拟闭环，见 [图片创作验收](docs/validation/m5-image-creation.md)。真实图片模型、供应商异步协议和计费授权尚缺，未关闭相关真实验收或 G5；Local 图片旧接口与 Room R2/R3 继续保持独立边界。

### M5.4 网页、文档与其他创作

- [x] M5-26 [P0] 打通至少一种网页作品及一种文档作品的真实文件生成、保存、预览、下载闭环；优先 HTML 和 Markdown，其他格式根据现有依赖逐步支持。
- [x] M5-27 [P0] 支持「将这段讨论做成作品」：通过授权的房间消息引用与固定历史水位构建输入。
- [x] M5-28 [P0] 支持在作品卡片直接发起修改对话，并自动绑定选中的作品版本；不要求用户重复上传或解释原内容。
- [x] M5-29 [P0] 基础结构化渲染：Markdown、代码、工具结果、图片、文件、任务进度；未知类型使用安全的通用降级视图。
- [x] M5-30 [P1] 按实际需求引入表格、图表、Mermaid、PDF/DOCX 等格式；对流式未完成内容安全降级。
- [x] M5-31 [P1] 增加创作质量检查：HTML 可解析、引用资源可读取、图片尺寸正确、文档可打开；自动修复受预算控制。

2026-12-08 完成 M5-26～31 的 Hosted 本机模拟闭环：HTML/Markdown 实际文件、固定讨论范围、固定版本修改、安全预览与质量提醒。M5-30 复用现有表格及代码降级，不新增无调用方格式；外部资源未联网核验、真实模型与费用仍待授权。G5 和 Room R2/R3 保持独立验收。见 [网页与文档创作验收](docs/validation/m5-web-doc-creation.md)。

### M5.5 多人共创

- [x] M5-32 [P0] 复用房间成员与角色体系，实现邀请、加入、离开、成员权限检查；明确谁能查看、创作、发布和采用版本。
- [x] M5-33 [P0] Room Agent 根据现有触发规则（@提及或明确操作）执行，避免每条群聊消息都自动调用昂贵模型或产生自触发循环。
- [x] M5-34 [P0] 公共消息与私有创作上下文分离；成员可以选择是否将私有草稿分享进房间。
- [x] M5-35 [P0] 支持多成员并行提交任务，所有作品变更通过领域服务生成候选版本，采用版本需满足业务权限与必要确认。
- [x] M5-36 [P0] 新成员和重新连接的成员能加载正确的公共历史、当前采用版本、活动任务状态；无权查看的内部上下文和工具参数不可泄露。
- [x] M5-37 [P0] 实现作品讨论与采用闭环：讨论 → 生成草稿 → 成员提出修改 → 候选版本 → 选择采用 → 后续基于采用版继续创作。
- [x] M5-38 [P1] 支持引用特定消息、作品版本、成员建议；反馈与评论关联对应版本，不随当前采用版变化而错误移动。

2026-12-08 完成 M5-32～38 的 Hosted 本机模拟验收，复用既有成员/候选/采用体系，补齐公开创作任务快照与重连状态、历史 Artifact 事件的私人 Run 标识隔离。验证同基线并行、权限变化、私人共享、固定版本讨论/反馈、采用及新成员续作。未调用真实模型，G5 与 Room R2/R3 保持独立验收。见 [多人共创验收](docs/validation/m5-multiplayer.md)。

### M5.5.1 Git 式共同建造语义

2026-12-08：M5-55、57～61 完成本地实现/验证或明确的探索交付，M5-60 尚未开放复制功能。[版本协作验收与 Fork/Remix 探索](docs/validation/m5-version-workflow.md)。G5 与 Room R2/R3 发布验收分别保留。

- [x] M5-55 [P0] 提供候选变更摘要、版本来源与并排预览；允许同一版本上留言、反馈和发起下一次修改，反馈固定关联版本。
- [x] M5-56 [P0] 采用命令携带 candidateVersionId 与 expectedHeadRevision；事务中校验角色、版本归属、可访问性和 revision。并发冲突返回最新采用版本及可继续操作的候选，不丢任何成果。
- [x] M5-57 [P0] 不同作品可独立并行建设；作品间引用固定版本或明确声明跟随采用版，禁止无提示的依赖变化导致共同成果损坏。
- [x] M5-58 [P0] 成员可在授权范围内从任意历史版本创建新候选，采用旧版以新变更记录体现；不可直接修改历史记录。
- [x] M5-59 [P1] 对文本/代码提供可审查的合并建议与冲突提示，最终由人确认；图片、音视频及其他二进制类型优先并排选择或让 AI 重新生成，不承诺自动语义合并。
- [x] M5-60 [P1] 探索对授权公开成果进行 Fork/Remix：新房间或作品独立演进，保留来源、授权及贡献归属，不复制原房间私人数据和凭据；不作为 MVP 阻塞项。
- [x] M5-61 [P0] 建立普通用户语言映射：「试一个新方案」= 创建候选；「用这个版本」= 采用；「从旧版本继续」= 分支；「看看别人做了什么」= 贡献与历史。高级 Git 术语可选展示。

### M5.6 前端页面与交互验收

2026-12-08：M5-39～42/44 完成本机验证；M5-43 等待实际非技术成员参与。[前端与 G5 验收](docs/validation/m5-frontend-and-gate.md) · [真人试用流程与记录表](docs/validation/m5-user-trial.md)。

| 页面 | 默认展示 | 高级能力 |
|---|---|---|
| 首页 | 创建/加入造物间、最近参与、继续建造 | 模板、个人创作入口 |
| 个人对话 | 聊天、作品卡片、输入框 | 模型切换、Skill、上下文详情 |
| 共创房间（主场景） | 共同目标、公共讨论、采用成果、活动成员 | 任务、候选版本、贡献、权限 |
| 作品详情 | 预览、修改、版本、下载/分享 | 来源、运行记录、参数 |
| 图片创作 | 对话、参考图、图片结果 | 模型、比例及生成参数 |
| 任务中心 | 运行中、待确认、完成、失败 | Trace、预算、Checkpoint |
| 设置 | 账户、默认模型、隐私 | Models、Skills、MCP、Agents |

- [x] M5-39 [P0] 使用 assistant-ui Elements / Primitives 渲染已具备的底层能力；不为尚未实现的功能摆放假按钮或伪造运行状态。
- [x] M5-40 [P0] 把工具执行过程折叠成简洁进度，审批和错误突出显示；只展示模型允许公开的摘要，不以原始推理内容作为产品必需品。
- [x] M5-41 [P0] 统一各页面 Loading、Empty、Error、Offline、Permission denied 状态及恢复方式。
- [x] M5-42 [P0] 支持桌面 Web 与移动 Web 的关键操作；检查键盘导航、焦点、对比度、可访问标签和进度提示。
- [ ] M5-43 [P0] 初步邀请非技术用户完成图片、网页或文档创作，记录卡点并修改流程；不以完成所有配置页面为验收目标。
- [x] M5-44 [P1] 接入 AG-UI / ExternalStoreRuntime（若相较现有流适配有明确收益），保留内部事件协议与 room SSE；不建立多个相互冲突的消息事实源。

### M5 Gate：造物间 MVP

2026-12-08：下方勾选项为临时 SQLite、本机 HTTP/SSE、模拟网关与隔离 Chrome 的实际功能验收；G5-7 尚未完成，G5 总 Gate 不关闭。真实模型、计费及供应商行为未获本阶段验证授权，Room R2/R3 继续独立验收。

- [x] G5-1 新用户无需理解 Agent/MCP/Skill，可从首页直接生成第一件作品。
- [x] G5-2 至少支持图片、网页与文档三类实际产物，能够预览、保存和下载。
- [x] G5-3 用户对一件已有作品发起自然语言修改，生成新版本，旧版本仍完整可访问。
- [x] G5-4 两个成员在同一个房间对相同作品并行修改，不丢失任何候选版本；只有授权成员能采用版本。
- [x] G5-5 任务断线恢复、审批、失败重试、停止和额度展示均能在创作链路中工作。
- [x] G5-6 完成私有→房间共享→撤销公开链接的权限测试，以及 HTML/Markdown 预览安全测试。

- [ ] G5-7 至少两名非技术成员无需手工配置工具，从共同目标开始，各自贡献真实成果、反馈并采用版本；其中一名成员离线后另一名仍可继续建造。
- [x] G5-8 新成员能从当前目标、作品及开放任务继续参与；人工贡献与 AI 协助记录可追溯。
- [x] G5-9 双人并发采用同一 head 只允许一个成功，失败方候选完整可用；私有草稿从未被隐式共享。

**G5 通过即可作为第一版可对外试用的造物间，不必等到 Subagent 或插件市场完成才验证用户价值。**

---

## 8. M6 — Scheduler、Subagent 与 Loop Agent

> 目标：从一次性创作扩展到可以定期、持续执行的自动任务。依赖：G5；底层队列、审批、预算沿用 M2–M4。

### M6.1 Schedule / 定时任务

- [ ] M6-01 [P0] 定义 Schedule、ScheduleOccurrence、Run 关系；任务规则包含主体、Agent 配置、输入、时区、重复条件、下次执行时间、并发策略。
- [ ] M6-02 [P0] 支持一次性、每日、每周等规则，明确时区和 DST；高级 Cron 表达式可后置。
- [ ] M6-03 [P0] 将调度状态持久化，进程重启后恢复；每次触发创建独立 Run，使用 scheduleId + scheduledAt 唯一键防重复。
- [ ] M6-04 [P0] 支持暂停、启用、删除、立即执行、查看历史；暂停不默认取消已经开始的 Run，界面明确区别。
- [ ] M6-05 [P0] 定义错过执行策略（跳过/合并/有限补跑）、重叠策略（默认跳过或排队），禁止无限积压。
- [ ] M6-06 [P0] 每次触发重新校验账户权限、Agent、工具及模型预算；不能依赖过期批准或被撤销的共享权限。
- [ ] M6-07 [P0] 提供自然语言创建任务的确认摘要：要做什么、何时执行、时区、数据范围、交付位置、预计限制；确认后才启用。
- [ ] M6-08 [P0] 任务结果保存为对话或作品，展示上次执行、下次执行、失败原因及待审批情况；支持可配置通知，不因重复失败无限通知。
- [ ] M6-09 [P0] 测试系统重启、并发触发、时区边界、暂停与触发竞态、权限撤销和余额不足。

### M6.2 Subagent / Task Loop

- [ ] M6-10 [P0] 区分 Agent Loop（模型/工具）、Task Loop（有界目标迭代）与 Schedule Loop（重复触发独立 Run）。
- [ ] M6-11 [P0] 实现 `delegate_task` 或等价能力：创建子 Run，记录 rootRunId、parentRunId、objective、contextRefs。
- [ ] M6-12 [P0] 子 Run 继承或缩小父 Run 的权限、资源范围和预算，不允许提升权限；限制递归深度、子任务数量和并发。
- [ ] M6-13 [P0] 子 Run 等待时父 Run 释放执行槽位，避免父子任务占满 Worker 造成死锁。
- [ ] M6-14 [P0] 实现父任务取消传播、子任务失败策略及预算汇总；取消不能伪装已完成外部操作的撤销。
- [ ] M6-15 [P0] 子 Agent 返回结构化摘要、证据与 Artifact 引用，而非无条件回填全部子对话。
- [ ] M6-16 [P0] Task Loop 必须有可检查的完成条件、最大轮次、期限、预算和无进展终止策略；不实现无界自主循环。
- [ ] M6-17 [P1] 提供任务计划、待办、分工与进度 UI；模型生成的计划不是实际执行成功证明，状态由运行时确认。
- [ ] M6-18 [P1] 在需要复杂拓扑或跨服务持久化时，评估 LangGraph/Mastra/Temporal 等引擎，明确唯一 Loop Owner，不为选框架而迁移。

### M6.3 让 AI 持续参与共同建造

- [ ] M6-19 [P0] 定时任务允许显式绑定房间、共同目标及授权的数据范围；每次执行固定当前依据，产出候选/报告供成员审阅，不静默覆盖采用版。
- [ ] M6-20 [P0] 子 Agent 可承担共同任务的不同子目标，汇总候选与来源；人类负责人能随时查看、停止或接手，父子任务不重复发布成果。
- [ ] M6-21 [P0] 房间任务执行时重新校验授权主体与预算；发起成员离开、任务取消或目标变更时按明确策略暂停或取消未来执行。
- [ ] M6-22 [P1] 提供房间进展摘要、待审候选提醒及可选定期维护任务；通知由成员订阅或房间明确授权，避免机器人占据讨论。

### M6 Gate

- [ ] G6-5 房间自动任务在明确授权下创建可审阅成果，成员能接手或停止未来执行，不能无授权采用。

- [ ] G6-1 创建每周报告任务后，可手动执行一次并查看真实产物；自动触发、暂停及下次执行时间正确。
- [ ] G6-2 模拟同一计划被调度两次，只有一个独立 Run 产生。
- [ ] G6-3 子 Run 并行运行，状态、上下文、预算与产物不串线；父任务取消及失败策略有效。
- [ ] G6-4 持续任务在预算耗尽、无进展或目标完成时停止；用户可以随时取消未来执行。

---

## 9. M7 — 产品化、可靠性与生态扩展

> 目标：让造物间具备公开试用和持续迭代条件。依赖：G5；自动化相关发布依赖 G6。安全、测试与观测并非到此阶段才开始。

### M7.1 用户体验与产品化

- [ ] M7-01 [P0] 完善首次使用引导：直接试用默认能力、首次作品成功提示、必要权限按需申请。
- [ ] M7-02 [P0] 完善统一作品库：最近使用、搜索、类型筛选、归属空间、版本状态、删除与恢复策略。
- [ ] M7-03 [P0] 完善任务中心：运行中、等待用户、失败、已完成；允许用户按任务定位对应对话和作品。
- [ ] M7-04 [P0] 优化移动端创作、图片预览、作品分享、协作邀请；检查主要用户路径不依赖桌面专属悬浮交互。
- [ ] M7-05 [P0] 进行非技术用户实测，记录 P-01 至 P-09 验收结果，优先修复不能完成作品的阻塞问题。
- [ ] M7-06 [P1] 提供用户可理解的创作模板、精选能力与可复用工作流；先做高频真实场景，不堆积低价值模板。

### M7.2 可观测性与评测

- [ ] M7-07 [P0] 完善 Trace 树：Run、Step、模型请求、工具、审批、外部任务、子 Run；支持错误关联 traceId。
- [ ] M7-08 [P0] 记录排队耗时、首 Token、完成耗时、失败率、取消率、工具成功率、模型与图像费用；用户数据按权限与保留策略处理。
- [ ] M7-09 [P0] 建立可重复的任务评测集：普通问答、网页生成、图片修改、长上下文、多人共创、审批、定时任务。
- [ ] M7-10 [P0] 对比不同模型的任务完成率、产物质量、耗时及成本；用真实评测决定默认模型及路由策略。
- [ ] M7-11 [P0] 建立并发及压力测试，测量 SQLite 锁、SSE 数量、内存、Worker 租约及队列积压；根据测量结果制定容量目标。
- [ ] M7-12 [P1] 按需要接入 OpenTelemetry、集中式日志和告警；禁止为了观测记录明文凭据或完整私人上下文。

### M7.3 安全、部署与维护

- [ ] M7-13 [P0] 完成权限矩阵及越权测试：个人/房间/作品/任务/事件/审批/文件/模型密钥；覆盖用户离开房间与授权撤销。
- [ ] M7-14 [P0] 完成文件上传、SSRF、XSS、路径穿越、Prompt Injection、恶意 MCP、速率限制和资源耗尽检查。
- [ ] M7-15 [P0] 建立额度与消耗保护、错误预算、账户限流及异常费用告警；后台任务必须同样受限。
- [ ] M7-16 [P0] 建立用户数据导出、删除、保留周期及分享撤销流程，覆盖文件、消息、事件、任务、索引与备份生命周期。
- [ ] M7-17 [P0] 建立数据库与对象文件一致的备份/恢复演练；确认升级与回退兼容性，避免删除用户数据。
- [ ] M7-18 [P0] 建立 CI：schema/migration、单元、集成、E2E、依赖与秘密扫描；发布前执行关键场景冒烟测试。
- [ ] M7-19 [P0] 编写运行手册：模型供应商故障、队列阻塞、SQLite 写锁、事件丢失、审批异常、外部任务结果未知的处理方式。
- [ ] M7-20 [P1] 根据瓶颈决定是否升级 PostgreSQL、多 Worker 队列或工作流引擎；先保留现有 Repository/Executor 接口以降低迁移成本。

### M7.4 高级生态（可延后，不阻塞 MVP）

- [ ] M7-21 [P2] 为含代码的第三方 Skill/插件提供隔离 Worker 或 Sandbox：独立文件系统、资源限制、受控网络、最小权限、凭据注入。
- [ ] M7-22 [P2] 支持受控 npm/npx 扩展安装：版本锁定、可信来源、审计、安装脚本限制、卸载及隔离执行；不得在共享主服务进程安装运行任意用户代码。
- [ ] M7-23 [P2] 支持 Agent/Skill 导入导出和团队共享；明确版权、来源、版本及权限。
- [ ] M7-24 [P2] 评估高级 Generative UI、可视化编排、浏览器操作、长期记忆等需求；先通过小规模实验验证价值，再纳入核心路线。

### M7.5 共创增长与长期使用

- [ ] M7-25 [P0] 打磨邀请链接、首次加入房间、首次贡献及回访路径；邀请者不能绕开房间访问规则。
- [ ] M7-26 [P0] 进行两组以上非技术用户共同建造测试，记录 P-01 至 P-09；另测试成员离开、隔天返回、冲突处理、隐私误操作和无障碍使用。
- [ ] M7-27 [P0] 建立有效共创房间数、首次贡献转化、跨成员接续等指标，基于授权聚合事件，避免采集私人内容或把 AI 当独立成员。
- [ ] M7-28 [P1] 探索经过授权的公开成果展示、可复用模板、Fork/Remix 和贡献署名；公开内容默认不包含私人讨论、运行日志或凭据。

### M7 Gate：公开试用准备

- [ ] G7-5 两组共创用户完成共同建造闭环，贡献可追溯且跨成员接续顺畅；失败与协助情况有真实记录。

- [ ] G7-1 P-01 至 P-09 有明确验收记录，首件作品用户测试达到初始目标或记录并解决关键阻塞。
- [ ] G7-2 关键 E2E、安全、权限、数据迁移和备份恢复测试通过。
- [ ] G7-3 可定位失败 Run、恢复任务、撤销分享、控制费用，并有对应运维操作说明。
- [ ] G7-4 发布内容无未接入的假功能；已知限制明确写在发布说明中。

---

## 10. 开发契约附录

### 10.1 建议目录（按阶段逐步增加）

```text
server/src/
  harness/
    schemas/           # M0: Run, Event, MessagePart, ToolCall
    core/              # M0-M2: state-machine, runtime, loop, run-manager
    persistence/       # M0-M2: run/event/checkpoint repositories
    models/            # M1/M4: AI SDK adapter, registry, router
    events/            # M0-M2: event store, bus, protocol adapters
    tools/             # M3: tool registry, executor, result
    policy/            # M3: permission, approval, budget
    skills/            # M3: registry, loader
    mcp/               # M3: client manager, tool adapter
    context/           # M1/M4: builder, budget, compaction
    hooks/             # M4: trusted lifecycle hooks
    scheduler/         # M2/M6: queue, worker, schedule
    telemetry/         # M0 onward: trace, usage
  agents/              # M4: chat, room, workspace, image definitions
  hosted/              # Existing business adapters and domain services
  local/               # Existing local adapters
  shared/              # Existing common capabilities
server/test/harness/   # Unit / integration / fault injection tests
web/                   # Existing frontend, actual path verified in M0
```

规则：目录和文件名可根据仓库实际结构调整；不要为了符合目录树而引入未使用的接口或空模块。Artifact 领域服务保留在业务层，Harness 只需要通用产物引用与工具结果契约。

### 10.2 建议数据表与约束

| 表（或已有等价结构） | 关键字段/约束 | 阶段 |
|---|---|---|
| agent_runs | id、actorId、sessionId、status、configSnapshot、version、rootRunId、lease、clientRequestId | M0/M2 |
| agent_steps | runId、stepIndex、phase、attempt、status；UNIQUE(runId, stepIndex) | M0 |
| agent_tool_calls | runId、callId、stepId、args、status、resultRef、idempotencyKey、externalJobId；UNIQUE(runId, callId) | M0/M3 |
| agent_events | runId、seq、type、payload、schemaVersion；UNIQUE(runId, seq) | M0 |
| agent_checkpoints | runId、version、phase、state、lastEventSeq；UNIQUE(runId, version) | M0/M2 |
| agent_approvals | callId、argsHash、approver、decision、expiresAt | M3 |
| agent_definitions | agentId、version、config；UNIQUE(agentId, version) | M4 |
| agent_usage | runId、stepId、attempt、modelId、usage、cost、estimateFlag | M1/M4 |
| artifacts / artifact_versions | owner、scope、runId、storageKey、checksum、parentVersion、baseVersion | M5，优先复用 |
| room brief / build tasks（复用优先） | roomId、revision、objective、assignee、status、artifact/baseVersion、runRefs | M0 契约 / M5 实现 |
| room event projection（复用优先） | roomId、roomSeq、visibility、sourceEventId；UNIQUE(roomId, roomSeq) | M2 |
| agent_schedules | owner、timezone、rule、nextAt、enabled、overlapPolicy | M6 |
| agent_schedule_runs | scheduleId、scheduledAt、runId；UNIQUE(scheduleId, scheduledAt) | M6 |

SQLite 领取任务、状态更新、持久化事件等操作应使用短事务；不要在数据库事务内等待模型或外部 HTTP 请求。用幂等键与可核实的外部状态处理跨系统副作用，不能声称数据库事务能够保证外部操作 exactly-once。

### 10.3 建议 API 契约

| Method | Path | 用途 |
|---|---|---|
| POST | `/api/agent/runs` | 创建 Run（携带幂等请求 ID） |
| GET | `/api/agent/runs/:runId` | 获取 Run 快照 |
| GET | `/api/agent/runs/:runId/events?after=seq` | SSE 回放与实时订阅 |
| POST | `/api/agent/runs/:runId/cancel` | 显式取消 |
| POST | `/api/agent/runs/:runId/resume` | 恢复补充输入等挂起任务 |
| GET | `/api/agent/sessions/:sessionId/runs` | 会话任务历史 |
| POST | `/api/agent/approvals/:approvalId/resolve` | 审批决策 |
| GET | `/api/agent/definitions` | 获取可用 Agent |
| GET | `/api/artifacts/:artifactId` | 授权获取作品（复用原 API） |
| GET | `/api/rooms/:roomId/build-state` | 授权的共同目标、采用成果、开放任务及事件水位（或现有等价接口） |
| POST | `/api/rooms/:roomId/build-tasks` | 建造任务（优先复用原接口） |
| POST | `/api/artifacts/:artifactId/adopt` | 提交 candidateVersionId + expectedHeadRevision；授权采用 |
| POST | `/api/schedules` | 新建已确认的定时任务 |

如现有 API 已具备同等语义，保留路径并添加适配。主体 ID 从服务端认证会话获取，不信任客户端提交的 actorId。所有订阅与资源查询必须校验当前权限。

### 10.4 内部事件 Envelope

```ts
interface HarnessEvent {
  schemaVersion: number;
  id: string;
  type: string;
  runId: string;
  sessionId: string;
  stepId?: string;
  seq: number;
  timestamp: number;
  traceId: string;
  payload: unknown;
}
```

| 事件族 | 最小事件 |
|---|---|
| Run | run.created, run.queued, run.started, run.suspended, run.resumed, run.cancelling, run.completed, run.failed, run.cancelled |
| Step | step.started, step.completed, step.failed |
| Message | message.started, message.delta, message.completed |
| Tool | tool.requested, tool.started, tool.completed, tool.failed, tool.denied, tool.cancelled, tool.unknown |
| Approval | approval.requested, approval.resolved, approval.expired |
| Context | context.built, context.compacted |
| Artifact | artifact.created, artifact.updated |
| Runtime | checkpoint.saved, usage.updated |

外部协议映射单独实现。内部 run.suspended 不等同于 UI 协议中的任务最终结束；如果外部协议不具备直接表达能力，使用其支持的扩展事件或应用状态进行投影，并明确客户端恢复语义。

### 10.5 Agent 能力与默认策略

| Agent | 默认场景 | 能力组合 | 特殊约束 |
|---|---|---|---|
| Chat | 个人问答 | Model, read-only Tools, Skills | 私有上下文 |
| Room | 公开讨论 | Room Context, Artifact Tools | 公开范围、成员权限 |
| Workspace | 作品创作 | Files, Skills, Artifact Tools | 默认私有草稿 |
| Image | 对话式生图 | Image Tools, Vision, Artifact | 模型额度、参考图 ACL |
| Scheduled | 周期任务 | Scheduler + 已授权 Agent | 每次触发重新授权与计费 |
| Subagent | 任务分工 | 受限上下文和工具 | 继承或缩小权限与预算 |

### 10.6 工具风险基线

| 工具/操作 | 默认策略 |
|---|---|
| load_skill、read_attachment、read_artifact、search_room_messages | 当前授权范围内自动执行 |
| create_artifact_draft、revise_artifact | 创建私有或指定授权范围的候选版本，不覆盖已有作品 |
| generate_image、edit_image | 检查费用、额度和用户授权，超出约定范围需确认 |
| publish_artifact | 检查发布范围与权限，需明确授权/确认 |
| adopt_artifact_version | 检查房间角色及当前 revision，需明确授权/确认 |
| 第三方外部写入、发送通知、删除资源 | 默认审批；具备幂等或结果核实机制 |
| 未知工具、未知权限 | 默认拒绝 |

### 10.7 端到端回归矩阵

| 编号 | 场景 | 通过条件 | 最迟阶段 |
|---|---|---|---|
| T01 | 普通流式聊天 | 增量与最终消息一致 | M1 |
| T02 | 停止与模型异常 | 唯一终态、保留部分文本 | M1 |
| T03 | 重复提交 | 只创建一次 Run 与输入消息 | M1 |
| T04 | 断网/刷新/关页 | 后端独立执行，恢复已提交内容 | M2 |
| T05 | 进程崩溃 | 从安全边界恢复或明确失败 | M2 |
| T06 | 消息编辑与重生成 | 原分支完整可达 | M2 |
| T07 | 重复 Worker/租约过期 | 无双写、无重复副作用 | M2 |
| T08 | 审批跨刷新与重启 | 挂起可恢复，拒绝可继续 | M3 |
| T09 | 工具超时/错误/结果未知 | 安全分类与重试 | M3 |
| T10 | MCP/Skill 恶意指令 | 不扩大权限、不泄漏凭据 | M3 |
| T11 | 长上下文与模型切换 | 预算有效、约束保留 | M4 |
| T12 | 跨用户与房间权限 | 无越权上下文或事件泄漏 | M4/M5 |
| T13 | 首件作品 | 能直接生成、保存、预览、下载 | M5 |
| T14 | 自然语言修改作品 | 新版本生成、旧版本保留 | M5 |
| T15 | 多人并行创作 | 候选版本均保留、采用操作防冲突 | M5 |
| T16 | 私有→共享→撤销 | 访问范围正确 | M5 |
| T17 | 图片异步回调重复 | 不重复创建作品或执行生成 | M5 |
| T18 | HTML 与 Markdown 预览 | 不执行未经授权脚本或访问主站秘密 | M5 |
| T19 | 定时任务重复触发 | 同一 occurrence 唯一 Run | M6 |
| T20 | 父子任务预算与取消 | 正确聚合和传播，无死锁 | M6 |
| T21 | 配额/费用超限 | 明确挂起或结束，不继续超额调用 | M6 |
| T22 | 数据迁移/备份恢复 | 关键业务数据一致 | M0/M7 |
| T23 | 非技术用户首次创作 | 无需人工配置即可完成 | M5/M7 |
| T24 | 两个成员共用 Runtime | 归因正确、公共输出可见、私有数据不外泄 | M1 |
| T25 | 双端重连与多 Run 事件 | 房间快照与 roomSeq 收敛 | M2 |
| T26 | 同一 head 并发采用 | 一次成功，另一候选保留，冲突可理解 | M5 |
| T27 | 新成员接续他人工作 | 可了解目标、采用成果和开放任务并贡献 | M5 |
| T28 | 人工与 AI 共同贡献 | 版本来源与贡献者正确，人工上传无需调用模型 | M5 |
| T29 | 房间授权撤销和任务继续 | 未授权后续读写被拒绝，历史按规则保留 | M2/M3/M6 |
| T30 | 两组非技术用户共同建造 | 多人贡献、采用、接续闭环，记录卡点 | M5/M7 |

---

## 11. 实施节奏与 AI 编程协作约定

### 11.1 第一个开发迭代：只做 M0

1. 新建重构分支，记录 commit 和现有行为；先读仓库，不先生成代码。
2. 完成 M0-01 至 M0-07，输出实际函数迁移表与现有数据库结构。
3. 完成 M0-08 至 M0-19，建立 schemas、状态机与单元测试。
4. 完成 M0-20 至 M0-26，建立增量 migration、Repository、事件存储和回放测试。
5. 完成 M0-27 至 M0-31，明确共创领域契约；完成 G0 Gate，提交审计文档与测试结果，再进入 M1。

建议 PR 划分：

| PR | 内容 | 验收 |
|---|---|---|
| PR-01 | 源码审计、基线测试、ADR | 不修改生产行为 |
| PR-02 | Schemas、状态机、错误模型 | 单元测试通过 |
| PR-03 | 数据库 migration、Repository | 新旧 DB 测试通过 |
| PR-04 | EventStore、Reducer、回放 | 重复/缺口/乱序测试通过 |
| PR-05 | 最小 Model Adapter 与 Runtime | M1 开始，Mock Provider 通过 |
| PR-06 | Hosted 个人聊天迁移 | 普通聊天回归、旧路径兼容 |
| PR-07 | 房间最小 AI 链路迁移 | M1 Gate、双人归因和权限隔离 |

### 11.2 每个任务的 Definition of Done

- [ ] 实现符合当前 ADR，且没有将未来阶段的复杂系统提前塞进本次改造。
- [ ] 相关单元测试、集成测试和既有功能回归测试通过；未执行的测试明确标记。
- [ ] 新增数据库迁移、API 契约、错误码及配置项有对应文档。
- [ ] 涉及写入/发布/外部调用时，权限、预算、幂等与取消语义清晰。
- [ ] 失败状态可定位，不存在吞掉异常、伪造成功或遗留长期运行的无主任务。
- [ ] 用户可感知功能具备加载、空、成功、失败和权限不足的真实交互状态。
- [ ] 本次变更记录实际修改文件、测试结果、剩余问题、兼容与回退方式。

### 11.3 可直接交给 Coding Agent 的开发指令

```text
你是 CoCraft 项目的开发协作者。以 docs/CoCraft_多人AI共创沙盒_开发清单_v2.md 为实施清单。
CoCraft 是受《我的世界》创造模式和 Git 启发的多人 AI 共创沙盒。
最终目标是让不同背景的人与 AI 在共享空间里共同建造、贡献、采用和持续演进作品，
而不是个人 AI 聊天系统附加多人功能，也不是单纯堆砌 Agent 框架。
每阶段保留多人权限、共享状态、版本与贡献的产品约束，优先验证双人垂直切片。

本轮只处理 M0 中尚未完成的 P0 任务，先执行 M0-01 至 M0-07。
开始前阅读仓库实际目录、README、现有测试、依赖锁文件和数据库 schema，
梳理 Hosted/Local/Room/Workspace 真实调用链。不要假定文档中的建议路径一定存在。

约束：保留当前技术栈与已有功能；优先抽取而非重写；不引入无明确必要的框架；
不修改无关 UI；不覆盖用户未提交修改；不执行破坏性数据库操作；不泄露密钥。

每次实施一个小而完整的变更，先说明涉及的任务 ID、实际文件及兼容策略，
完成后执行相关测试，输出实际结果、未完成项及风险。只有真实通过验收才勾选任务。
不虚构测试结果，不跳过 Gate，不直接推进下一阶段。

本轮交付：现状调用链、函数迁移表、技术决策记录、回归测试基线和下一批改动范围。
```

### 11.4 阶段记录模板

```markdown
## Mx 阶段记录
- 当前 commit / 分支：
- 已完成任务 ID：
- 实际修改文件：
- 架构决策变更：
- 测试命令与真实结果：
- 已通过 Gate：
- 尚未通过 Gate / 原因：
- 已知风险及回退方式：
- 下一批 P0 任务：
```

### 11.5 明确暂不做的事

除非真实需求或性能测量证明有必要，否则不在 M0–M4 引入微服务、Kubernetes、Kafka、全量向量数据库、复杂 Multi-Agent Graph、可视化工作流编辑器、插件市场、全量 UI Elements 或任意代码执行环境。

不因为 AI SDK 或 assistant-ui 发布了新版本就立即升级。先锁定可工作的依赖版本，建立兼容测试，再做独立升级任务。

---

## 12. 最终发布判断

CoCraft 的成功，不是完成了多少 Harness 模块，也不是生成了多少件个人作品，而是一个共同空间能否因不同人的贡献而持续成长。一个成员离开后，另一个人仍能理解、使用和接续已有成果。

- M0–M2：**执行可信**。
- M3–M4：**能力可装配，权限可控制**。
- M5：**不同的人可以共同建造、评审、采用并继续他人的作品**。
- M6：**创作与任务可以持续进行**。
- M7：**可以安全、可靠地交给更多用户使用**。

每增加一个底层模块，都应该能够说明它最终解决了哪个真实创作问题。若暂时无法说明，优先延后。

### 参考资料与边界

- 用户原始方案：`harness-agent-dev-guide.md`（M0–M6、assistant-ui Elements、消息 parts、工具审批、检查点、观测等基础思路）。
- 上一轮 CoCraft 架构讨论（M0–M7、Run 生命周期、内外事件分离、现有业务渐进迁移、Artifact 版本模型）。
- [CoCraft 仓库](https://github.com/Smart-Power99/CoCraft)
- [Vercel AI SDK](https://ai-sdk.dev/)
- [assistant-ui](https://www.assistant-ui.com/)
- [AG-UI](https://docs.ag-ui.com/)
- [MCP](https://modelcontextprotocol.io/)
- [Agent Skills](https://agentskills.io/)

以上外部链接用于后续实现时查阅实际依赖文档。本清单未重新核验仓库最新提交及各 SDK 版本，不给出未经验证的具体 SDK 调用代码；M0 审计和版本锁定是正式实施的必要前置步骤。
