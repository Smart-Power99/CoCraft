# CoCraft（造物间）— 项目设计理念与技术栈 V1.0

> 让创造始于对话，让想法成为现实。
>
> Think together. Build together. Evolve together.

## 1. 项目定位

CoCraft 是一个 AI 原生的开放式协作创造平台，以自然语言为交互入口，以 Agent Harness 为底层驱动力，以人与 AI 共同创造为核心目标。

项目采用基础设施优先的建设方式，首先构建统一、独立、可扩展的 AI 执行底座，再逐步实现智能对话、智能体、内容生成、自动化任务、创作空间及多人协作等上层产品能力。不以功能堆砌为目标，而是通过稳定的核心抽象与开放的能力体系，支撑产品长期演进。

2026-12-09 起 `main` 重新开始建设。重置前的实现保留在 `slave` 分支（`9aeb652`），其 `docs/architecture/` 中的 ADR 和验收记录可作为经验参考，但不约束本轮选型。

## 2. 核心设计理念

| 设计理念 | 英文 | 核心原则 |
|---|---|---|
| AI 原生 | AI Native | 围绕模型与智能体构建系统，而非为传统系统附加 AI 功能 |
| 基础设施优先 | Infrastructure First | 先建设底层通用能力，再实现上层产品 |
| Harness 优先 | Harness First | 以统一的智能体运行时作为 AI 执行核心 |
| 模型驱动 | Model Driven | 由模型进行意图理解、决策、工具选择与任务推进 |
| 模型无关 | Model Agnostic | 不依赖特定模型或供应商，支持自由切换 |
| 协议优先 | Protocol First | 先定义核心接口、数据结构与通信协议，再实现具体能力 |
| 事件驱动 | Event Driven | 通过标准化事件实现执行状态管理、流式输出和模块解耦 |
| 模块化设计 | Modular Design | 模块职责清晰，保持高内聚、低耦合 |
| 能力可组合 | Composable | 模型、工具、技能、智能体均可独立注册、组合与替换 |
| 开放生态 | Open Ecosystem | 兼容 MCP、Agent Skills 等开放规范 |
| 状态持久化 | Persistent State | 支持执行追踪、状态保存、任务恢复与历史回溯 |
| 安全优先 | Security First | 权限控制、执行隔离、资源限制与操作审计 |
| 可观测性 | Observability | 记录模型调用、工具执行、运行状态与资源消耗 |
| 渐进式演进 | Evolutionary Architecture | 避免过度设计，按实际需求逐步扩展 |
| 极简主义 | Minimalism | 保持架构、代码、交互与产品设计的简洁性 |

## 3. 整体架构

采用 **Monorepo + 模块化单体**。初期 Run 在 API 进程内执行；出现长耗时任务或定时任务后，再拆出复用同一套 Harness 包的独立 Worker。初期不引入微服务，后期根据业务规模进行服务拆分。

```mermaid
flowchart TD
    A[Application Layer: Chat / Agents / Creation / Automation / Collaboration]
    B[Service Layer: API / Auth / Workspace / Artifact / Scheduler]
    C[CoCraft Harness: Agent Loop / Context / Session / Run / Memory / Events]
    D[Capability Layer: Model Gateway / Tools / MCP / Skills / Sandbox / Plugins]
    E[Infrastructure Layer: Database / Cache / Storage / Queue / Observability]
    A --> B --> C --> D --> E
```

箭头表示调用方向，不表示编译依赖。Harness 只依赖自己定义的接口，不依赖 Web 框架、数据库或特定模型供应商；能力层与基础设施层以适配器实现这些接口，并在启动时注入。

## 4. 技术栈选型清单

「阶段」列的含义：

- **V0.1**：首期引入，见第 7 节。
- **前端**：底层执行链路稳定后的前端阶段。
- **按需**：出现明确需求时引入。
- **后期**：长期规划，引入前需要 POC。

只有标为 V0.1 的项是已确认的首期依赖。

### 4.1 基础工程

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 开发语言 | TypeScript | V0.1 |
| 运行环境 | Node.js 24 LTS（通过 `engines` 和 `.nvmrc` 锁定主版本） | V0.1 |
| 包管理与多包管理 | pnpm workspace + Turborepo | V0.1 |
| 代码规范与格式化 | ESLint + Prettier | V0.1 |
| 版本管理与提交规范 | Git + Conventional Commits | V0.1 |
| 持续集成 | GitHub Actions（lint、类型检查、测试） | V0.1 |

### 4.2 前端技术栈

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 框架与构建 | React + Vite（SPA） | 前端 |
| 样式与组件 | Tailwind CSS + shadcn/ui | 前端 |
| 图标库 | Lucide | 前端 |
| 对话界面 | assistant-ui（候选） | 前端 |
| 客户端状态管理 | Zustand | 前端 |
| 服务端状态管理 | TanStack Query | 前端 |
| 表单管理 | React Hook Form | 前端 |
| Markdown 渲染 | react-markdown | 前端 |
| 动画效果 | Motion | 前端 |
| 实时流式响应 | SSE | 前端 |
| 代码编辑器 | Monaco Editor | 后期 |
| 富文本编辑器 | Tiptap | 后期 |
| 实时协作通信 | WebSocket | 后期 |

选用 SPA 而非 Next.js 的原因：API、SSE 与鉴权由独立后端负责，产品主体是登录后的工作台，不需要 SSR 或 SEO。引入 Next.js 会多出一层服务端。如果公开营销页需要 SEO，再单独评估。

### 4.3 后端技术栈

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| HTTP 框架 | Fastify | V0.1 |
| 接口规范 | RESTful API | V0.1 |
| 数据结构校验 | TypeBox 1.x（`typebox` 包）+ JSON Schema，经 Fastify TypeBox Type Provider 接入 | V0.1 |
| 接口文档 | OpenAPI，由路由 schema 经 `@fastify/swagger` 生成 | V0.1 |
| 流式通信 | SSE | V0.1 |
| 后台任务执行 | V0.1 在 API 进程内执行；需要时拆出独立 Worker | 按需 |
| 异步任务与定时任务 | PostgreSQL 队列（pg-boss 候选） | 按需 |
| 身份认证 | OAuth 2.0 / OIDC（对外开放前必须完成） | 按需 |
| 访问控制 | RBAC | 后期 |
| 双向通信 | WebSocket | 后期 |
| Redis 队列 | BullMQ（仅当 PostgreSQL 队列不能满足吞吐时） | 后期 |
| 持久化工作流 | Temporal（需与自研 Run/Checkpoint 二选一，不同时维护两套持久执行） | 后期 |

不采用 NestJS 的原因：NestJS 的校验和 OpenAPI 生成基于装饰器 DTO 类，与「TypeBox 作为唯一协议来源」相冲突，需要额外的胶水层。Fastify 原生用同一份 JSON Schema 完成请求校验、类型推导和接口文档。模块化依靠 Fastify 插件封装和 monorepo 包边界实现。

### 4.4 AI 与 Agent Harness

| 技术领域 | 技术选型 | 实现方式 | 阶段 |
|---|---|---|---|
| 多模型接入 | `@earendil-works/pi-ai` | 开源复用 | V0.1 |
| Agent 执行循环 | `@earendil-works/pi-agent-core` | 开源复用，唯一的循环所有者 | V0.1 |
| Model Gateway | 模型目录、凭据注入、路由 | 自研薄层；Provider 适配由 pi-ai 承担 | V0.1 |
| Harness Runtime | CoCraft Harness | 自研 | V0.1 |
| 执行管理与状态机 | Run Manager / State Machine | 自研 | V0.1 |
| 执行事件 | Event Engine | 自研 | V0.1 |
| 会话管理 | Session Manager | 自研 | V0.1 |
| 工具注册 | Tool Registry | 自研 | V0.1 |
| 工具协议 | `@earendil-works/pi-mcp`（MCP 客户端） | 开源复用 | V0.1 |
| 上下文构建 | Context Engine，经 `transformContext` / `convertToLlm` 接入 | 自研 | V0.1 |
| 权限策略 | Policy Engine，经 `beforeToolCall` 拦截 | 自研；V0.1 仅工具白名单 | V0.1 |
| 上下文压缩 | Context Compaction | 自研，参考 pi-coding-agent 实现 | 按需 |
| Prompt 管理 | Prompt Registry（初期 prompt 随代码版本管理） | 自研 | 按需 |
| 技能规范与管理 | Agent Skills 开放规范 + Skill Engine | 自研，参考 pi-coding-agent 实现 | 按需 |
| 执行检查点 | Checkpoint | 自研 | 后期 |
| 人工介入与审批 | Human-in-the-Loop | 自研 | 后期 |
| 记忆管理 | Memory Engine | 自研 | 后期 |
| 多智能体协作 | Agent Orchestration | 自研 | 后期 |

与 Pi 的边界：

- `pi-agent-core` 只提供执行循环、工具执行、事件和扩展钩子，包括 `transformContext`、`beforeToolCall` / `afterToolCall` 和 steering / follow-up。上下文压缩、技能加载、会话持久化和模型注册都在 `pi-coding-agent` 中。服务端通过同版本 pi-coding-agent SDK 的自定义 operations 接入按行读取、写入、多处编辑和 Bash。会话、模型配置、权限和持久化继续由 CoCraft 管理。
- 模型和工具循环只由 `pi-agent-core` 负责。Harness 负责 Run 生命周期、持久化、权限和事件投影，不在外层再套一个多步循环。
- 工具参数 schema 使用 TypeBox 1.x。Pi 直接接受 TypeBox 1.x 的 schema，因此 API 校验与工具定义共用同一套协议。
- MCP 客户端沿用 `pi-mcp`：它直接产出 pi-ai 的内容格式，并提供工具命名、输入 schema 规范化和输出截断。官方 TypeScript SDK v2 已拆出 [`@modelcontextprotocol/client`](https://github.com/modelcontextprotocol/typescript-sdk#packages)，可在需要更广的远程协议兼容时比较。

核心开源项目：

- [Pi](https://github.com/earendil-works/pi)（MIT）：复用 `@earendil-works/pi-ai` 和 `@earendil-works/pi-agent-core`，不引入完整的 Coding Agent。
- [pi-mcp](https://github.com/earendil-works/pi/tree/main/packages/mcp)（MIT）：MCP 客户端，支持 stdio 和 Streamable HTTP。
- [Agent Skills](https://agentskills.io/)
- [OpenAI Agents SDK](https://github.com/openai/openai-agents-js)（架构参考）
- [Deep Agents](https://github.com/langchain-ai/deepagents)（架构参考）

### 4.5 数据与存储

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 关系型数据库 | PostgreSQL | V0.1 |
| ORM 与迁移 | Drizzle ORM + Drizzle Kit | V0.1 |
| 事件持久化 | PostgreSQL Event Log | V0.1 |
| 并发控制 | PostgreSQL 事务、乐观版本号、advisory lock | V0.1 |
| 跨进程通知 | PostgreSQL LISTEN/NOTIFY | 按需 |
| 全文检索 | PostgreSQL Full Text Search | 按需 |
| 对象存储 | S3 Compatible Storage | 按需 |
| 缓存 | Redis | 后期 |
| 事件分发 | Redis Streams | 后期 |
| 向量检索 | pgvector | 后期 |
| 文件版本与快照 | Artifact Revision / Snapshot | 后期 |

### 4.6 执行环境与沙箱

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 沙箱抽象 | Sandbox Provider | 后期 |
| 本地执行环境 | Docker | 后期 |
| 云端执行沙箱 | E2B（候选） | 后期 |
| 文件系统 | Workspace File System | 后期 |
| 命令与代码执行 | Shell / Python / Node.js Runtime | 后期 |
| 网络安全 | Network Policy | 后期 |
| 资源限制 | CPU / Memory / Timeout | 后期 |
| 敏感信息管理 | Secret Manager（此前仅通过环境变量注入） | 后期 |
| 操作审计 | Audit Log（此前由 Run 事件记录承担） | 后期 |

Sandbox 落地前，Agent 不提供 shell、代码执行或任意文件写入类工具。

### 4.7 创作与协作能力

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 创作空间 | Workspace Engine | 后期 |
| 创作产物与版本 | Artifact Engine / Artifact Versioning / Revision / Diff / Branch / Merge | 后期 |
| 代码类产物版本 | Git | 后期 |
| 实时协同 | Yjs（CRDT）+ Hocuspocus | 后期 |
| 多人通信 | WebSocket | 后期 |

产物版本、Git 和 Yjs 快照三者的关系在设计 Artifact Engine 时确定，只保留一个版本事实源。

### 4.8 运维、监控与测试

| 技术领域 | 技术选型 | 阶段 |
|---|---|---|
| 日志框架 | Pino | V0.1 |
| 单元测试 | Vitest | V0.1 |
| 接口测试 | Fastify `inject()` | V0.1 |
| 测试数据库 | PGlite（内存 PostgreSQL，与生产共用迁移） | V0.1 |
| 容器化与编排 | Docker + Docker Compose | V0.1 |
| AI 调用追踪 | Langfuse | 按需 |
| 异常监控 | Sentry | 按需 |
| 反向代理 | Caddy | 按需 |
| 端到端测试 | Playwright | 前端 |
| 链路追踪 | OpenTelemetry | 后期 |
| 指标监控与面板 | Prometheus + Grafana | 后期 |
| 容器集群 | Kubernetes | 后期 |

V0.1 依靠 Pino 结构化日志和 PostgreSQL 中的 Run 事件完成观测。之后以 OpenTelemetry 作为统一埋点标准，Langfuse 可以直接接收 OpenTelemetry 数据，不需要为 AI 调用单独埋点。

## 5. 底层核心能力清单

| 模块 | 职责 | 阶段 |
|---|---|---|
| Protocol | 统一领域对象、接口、事件与执行协议 | V0.1 |
| Model Gateway | 模型目录、凭据、路由及能力描述；Provider 适配由 pi-ai 承担 | V0.1 |
| Agent Harness | 智能体运行时与生命周期；执行循环由 pi-agent-core 承担 | V0.1 |
| Context Engine | 上下文构建与动态注入；压缩按需建设 | V0.1 |
| Tool Engine | 工具发现、注册、调用及结果管理 | V0.1 |
| MCP Engine | MCP 服务接入、连接及能力发现 | V0.1 |
| Session Engine | 会话管理、历史记录与上下文持久化 | V0.1 |
| Run Engine | 执行状态与取消；暂停和恢复后期建设 | V0.1 |
| Event Engine | 标准化事件、订阅、持久化与重放 | V0.1 |
| Policy Engine | 工具白名单；人工审批后期建设 | V0.1 |
| Skill Engine | 技能安装、加载、管理与执行 | 按需 |
| Scheduler Engine | 异步任务、定时任务与循环执行 | 按需 |
| Memory Engine | 短期记忆、长期记忆与知识检索 | 后期 |
| Sandbox Engine | 隔离环境、文件系统及代码执行 | 后期 |
| Workspace Engine | 工作空间、资源与协作上下文 | 后期 |
| Artifact Engine | 创作产物、版本与变更管理 | 后期 |

## 6. 技术建设原则

- 不重复造轮子：成熟的基础能力优先复用开源生态。
- 不依赖单一框架：第三方框架是实现手段，而不是系统核心协议。
- 不提前复杂化：没有实际需求，不引入微服务、复杂编排和分布式组件。
- 不混淆层级：业务逻辑不得侵入 Harness 核心，基础内核不得依赖具体产品。
- 不嵌套执行循环：模型与工具循环只有一个所有者，Harness 不另起一套多步循环。
- 不混用事实源：会话消息、Run 事件、产物版本各有唯一事实源，不互相冒充。
- 不追求一次完成：允许模块渐进式实现，但保持架构边界清晰。
- 不牺牲可控性：核心执行协议、状态管理、权限体系与数据结构必须自主掌握。
- 不忽略工程质量：从项目开始就建立测试、日志、文档与版本管理规范。
- 不盲目追新：优先选择稳定版本，锁定依赖，经过验证后再升级。

## 7. 第一阶段技术栈（Foundation V0.1）

以下是首期建设清单，而非要求一次完成全部长期规划。

- [x] TypeScript + Node.js 24 LTS — 基础开发环境
- [x] pnpm + Turborepo — Monorepo 工程
- [x] ESLint + Prettier + GitHub Actions — 代码规范与持续集成
- [x] Pi AI — 统一模型调用
- [x] Pi Agent Core — Agent 执行循环
- [x] TypeBox — 核心协议与数据校验
- [x] Fastify — API 服务与 OpenAPI 文档
- [x] PostgreSQL + Drizzle — 会话、Run 与事件持久化
- [x] pi-mcp — 工具协议接入
- [x] SSE — 事件流式输出
- [x] Pino — 运行日志
- [x] Vitest — 核心能力测试
- [x] Docker Compose — 基础环境部署（PostgreSQL + API）

### V0.1 完成标准

以一条真实的端到端路径作为验收标准，而不是逐个模块打勾：

1. 通过 HTTP 创建 Run，由 pi-agent-core 完成至少一次工具调用（其中包含一个 MCP 工具）并返回最终回答。
2. Run 状态与事件写入 PostgreSQL；SSE 实时推送，断线后可按事件序号补读。
3. 支持取消。取消、模型错误和工具错误都以明确的终态结束，不显示为成功。
4. 切换模型供应商不需要修改 Harness 代码，至少用两家供应商验证。
5. 以上路径都有 Vitest 自动化测试，模型调用使用 pi-ai 的 `fauxProvider()`。

当前进度（2026-12-09）：第 1、2、3、5 条已由自动化测试覆盖，并用真实进程、`pg` 驱动和 stdio MCP 服务做过冒烟；CI 中以 Docker Compose 启动 PostgreSQL 17 和服务并通过健康检查。第 4 条的代码路径已经就绪：切换模型只需改配置，测试中用两个 faux 模型验证过；用两家真实供应商的验证尚未进行，需要提供 API Key。

### V0.1 安全边界

- 不开放 shell、代码执行和任意文件写入类工具；MCP 服务按配置白名单接入。
- 仅在本地或内网运行；对外开放前必须完成身份认证。
- 凭据只通过环境变量或配置注入，不写入事件和日志。

Redis、Temporal、Kubernetes、向量检索、多人协作、多智能体编排等暂不引入。前端等底层执行链路稳定后再正式建设。

选型以 TypeScript 全栈、自托管优先为前提。具体依赖版本、包名、组件兼容性、许可证、并发性能与沙箱安全性仍需通过 POC 验证后锁定。长期规划中的候选组件并非已确认的首期依赖。

## 8. 项目技术总纲

**AI Native · Harness First · Protocol Driven · Modular · Open**

CoCraft 坚持基础设施优先、协议优先和智能体运行时优先的设计理念，以模型驱动为核心，以开放协议为连接，以模块化架构为基础，构建独立、通用、可扩展的 AI 执行体系。

底层能力保持独立，核心协议自主掌控，通用能力充分复用，业务应用逐步演进。

系统不绑定特定模型、不依赖单一框架、不限制未来产品形态，通过标准化的模型、工具、技能、上下文、事件和执行协议，形成可组合、可替换、可持续扩展的 AI 基础设施。

坚持极简设计，拒绝无意义的复杂性。先建立稳定的基础，再逐步赋予系统更多能力。

**Build the foundation first. Everything else evolves from it.**

先构建基础，其他一切由此演进。

## 账号接入后的执行底座建议（2026-12-15）

参考 [Open Vetta](https://github.com/openvetta/open-vetta) 将文件、上下文和执行记录放在同一工作空间，以及[插件权限声明](https://docs.openvetta.com/plugins/manifest-and-permissions/)的方式。CoCraft 运行在共享服务端，权限以服务端记录为准。下表记录初始目标。2026-12-16 首批实现覆盖运行授权、外部调用单次审批、单独等待提问时的重启恢复和压缩来源追踪。跨版本文件检索、未知外部结果核对和流程复用仍待建设。

| 优先级 | 现状与下一步 | 验收 |
|---|---|---|
| P0 工具权限 | 现有会话按用户隔离，MCP 连接和启用开关仍为全站共享。在 Run 创建时绑定操作者和会话，记录允许的工具、文件范围和额度。每次调用前核对资源和动作，写入、外发按风险审批。 | 两个账号用同一工具，请求对方资源时在执行前被拒。审批绑定操作参数，变更后重新确认。 |
| P1 任务恢复 | 把问题、审批、工具调用结果与恢复位置写入数据库，先覆盖等待输入时重启。 | 刷新和服务重启后仍能继续回答。重复提交只生效一次。外部写入结果未知时暂停核对。 |
| P2 上下文与成果 | 当前压缩使用早期对话节选。记录摘要来源、文件版本和工作区授权，检索前过滤权限。把确认过的输入、步骤和产物引用保存为可复用流程。 | 摘要能定位原消息，文件更新后仍能读取当时版本，撤权后不可检索。复用流程重新检查权限与费用。 |
