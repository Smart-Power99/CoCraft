# 开发指南

设计理念与技术选型见 [FOUNDATION.md](architecture/FOUNDATION.md)。

## 代码结构

| 路径                | 职责                                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `packages/protocol` | 对外协议：会话、Run、事件和 API 请求的 TypeBox schema                |
| `packages/harness`  | Agent 运行时：Run 生命周期、模型网关、MCP 工具接入；不依赖 Web 框架和数据库 |
| `apps/server`       | Fastify API、SSE 事件流和 PostgreSQL 存储                            |

## 本地运行

需要 Node.js 24+、pnpm 12 和 PostgreSQL。Node 直接运行 TypeScript 源码，没有构建步骤。

```bash
pnpm install
cp cocraft.config.example.json cocraft.config.json   # 选择启用的模型和 MCP 服务
export DEEPSEEK_API_KEY=...                          # 供应商密钥只通过环境变量提供
DATABASE_URL=postgres://... pnpm --filter @cocraft/server start
```

服务启动时自动执行数据库迁移，并把上次进程遗留的运行中 Run 标记为 `interrupted`。也可以用 `docker compose up --build` 同时启动 PostgreSQL 和服务，默认绑定 `127.0.0.1:3000`。内网测试可在 `.env` 中设置 `COCRAFT_BIND_HOST` 和 `COCRAFT_PORT`。当前服务只支持单实例，API 仅供受信网络使用。

环境变量：`DATABASE_URL`（必填）、`HOST`（默认 `127.0.0.1`）、`PORT`（默认 `3000`）、`COCRAFT_CONFIG`（默认 `cocraft.config.json`）、`LOG_LEVEL`（默认 `info`）。

## 账号与登录

首次迁移完成后，从受信终端创建账号。没有公开注册接口。下例用于 Bash 或 Zsh，密码只从标准输入读取。用户名使用 2–40 位小写字母、数字、下划线或短横线，密码为 8–256 个字符。去掉 `--admin` 即创建普通用户。重复用户名会失败，不覆盖已有凭据。

```bash
read -rs password
printf '%s\n' "$password" | docker compose exec -T server node apps/server/src/provision.ts admin --admin
unset password
```

直接运行时，导出与服务相同的 `DATABASE_URL`，将上面管道右侧改为 `node apps/server/src/provision.ts admin --admin`。测试站使用已有 Compose 项目名。

浏览器从 `/workbench/` 登录。API 客户端先以 JSON 向 `POST /auth/login` 提交 `username` 和 `password`，随后携带响应中的 HttpOnly Cookie，包括 SSE、下载和预览。登录有效期为 7 天，`POST /auth/logout` 撤销当前登录。使用 HTTPS 反向代理时设置 `COCRAFT_SECURE_COOKIE=1` 并保留原 Host。内网 HTTP 无传输加密，禁止复用其他系统密码。

`GET /auth/me` 返回账号资料。通过 `PATCH /auth/presence` 设置 `presence` 为 `online`、`focus` 或 `dnd`。状态为个人选择，不代表实时连接或通知策略。管理员管理共享配置，所有账号只可访问自己的会话及关联资源。迁移前无归属的会话保留在数据库中。浏览器记忆按账号 ID 区分，旧访客记忆不自动导入。本机存储不适合保存秘密。

## 配置文件

- `models`：启用的模型，写作 `provider/modelId`，只有列出的模型能被 Run 使用；`defaultModel` 必须在其中。
- `providers`：自定义模型连接，每项配置 `id`、`api`、`baseUrl`、`apiKeyEnv` 和 `models`。`apiKeyEnv` 填环境变量名，Key 只放在服务进程环境。免 Key 网关可省略该字段。
- `mcpServers`：与其他 MCP 客户端相同的格式，支持 stdio（`command`）和 Streamable HTTP（`url`）。`env` 和 `headers` 中的 `${VAR}` 从环境变量读取，缺失时启动失败。

### 接入自定义模型

| API | `api` | 官方 Base URL |
| --- | --- | --- |
| OpenAI Chat Completions | `openai-completions` | `https://api.openai.com/v1` |
| OpenAI Responses | `openai-responses` | `https://api.openai.com/v1` |
| Anthropic Messages | `anthropic-messages` | `https://api.anthropic.com` |

1. 在现有配置中添加连接。可先设置连接内的 `models: []`，重启后调用 `GET /providers/:providerId/models` 获取目录。兼容网关可以保留自己的 Base URL 路径前缀。网关未提供目录时，从供应商文档获取模型 ID 并手动填写。
2. 在该连接的 `models` 中配置 `id`、`contextWindow` 和 `maxTokens`，再把 `连接 ID/模型 ID` 加入顶层 `models`。已有模型可用 `reasoning` 声明思考能力，或用 `thinkingLevelMap` 映射兼容网关的具体档位（`null` 表示不支持）。Anthropic 自定义模型需要时可用 `adaptiveThinking` 指定是否采用自适应思考。
3. 模型配置可用 `defaults: { "thinkingLevel": "low", "maxTokens": 4096 }` 设置默认值。客户端可在创建 Run 的 `options` 中覆盖这两项，服务按模型校验并在 `run.started` 中记录采用的设置。Anthropic 旧版预算思考由 Pi 额外计算思考 token，需结合模型上限理解 `maxTokens`。
4. 用 `POST /models/test` 和 `{"model":"连接 ID/模型 ID"}` 发送短流式探测。该操作会实际调用所选模型。目录探测只访问连接中配置的地址。

### 远程 MCP

通过 `mcpServers` 配置 Streamable HTTP 端点和认证头，例如 `{"remote":{"url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer ${REMOTE_MCP_TOKEN}"}}}`。令牌来自进程环境。填写服务的实际 MCP 端点，请求遇到 HTTP 重定向时会明确失败。可选 `timeout` 以秒为单位，传给 Pi 的请求超时设置。

会话过期或传输断开时，在途调用会明确失败。下一次调用重新连接和发现，沿用启动时允许的工具定义。连接失效的原调用不会被重发。Pi 可以按服务提供的事件 ID 续读同一个请求的响应。远端删除工具或修改参数 schema 后，需要重新加载 CoCraft 配置。

### Run 收尾

一次 Run 的终态和结束事件由 PostgreSQL 同一事务写入。连接短暂中断时会重试终态写入。如果仍失败，服务会关闭 SSE 并在同一会话下一次发起 Run 时重试结算。数据库仍不可用时，新请求收到 503。客户端用最后收到的事件 ID 补读。服务关闭时停止接收新 Run，已受理的工作按中断或既有终态保存。


## API

| 方法与路径                      | 说明                                                       |
| ------------------------------- | ---------------------------------------------------------- |
| `POST /sessions`                | 创建会话                                                   |
| `GET /sessions/:id/messages`    | 会话消息（不含模型思考内容）                               |
| `POST /sessions/:id/runs`       | 发起一次 Run，body 为 `{ input, model?, options? }`；同一会话同时只能有一个运行中的 Run |
| `GET /runs/:id`                 | Run 状态                                                   |
| `GET /runs/:id/events`          | SSE 事件流；用 `?after=` 或 `Last-Event-ID` 从指定序号续读 |
| `POST /runs/:id/cancel`         | 取消运行中的 Run                                           |
| `GET /models`                   | 已启用模型和每个模型的能力、默认参数                           |
| `GET /providers/:providerId/models` | 获取自定义连接的供应商模型目录                            |
| `POST /models/test`             | 对已启用模型发起短流式探测                                  |
| `GET /health`                   | 健康检查                                                  |
| `GET /openapi.json`             | 由路由 schema 生成的 OpenAPI 文档                          |

## 浏览器工作台

先运行 `pnpm --filter @cocraft/web build`，再启动服务。工作台地址为 `/workbench/`。Docker Compose 构建会自动打包工作台。前端独立开发用 `pnpm --filter @cocraft/web dev`，默认代理至本机 API 的 3000 端口，可通过 `COCRAFT_API_ORIGIN` 指定其他地址。

对话调试使用已有的会话、Run、SSE 和取消接口。会话 ID 保存在页面 URL 中。Pi Agent 的每轮开始和结束、模型可见思考、工具进度及结果通过 SSE 展示，刷新后从会话轨迹恢复步骤。

输入框支持图片（PNG、JPEG、WebP、GIF）、HTML、PDF、PowerPoint（`.pptx`）、Word（`.docx`）、Excel（`.xlsx`）及 UTF-8 文本。单个文件最多 50 MB，每条消息最多 10 份，每个会话最多 64 份、共 250 MB。Office 压缩包的解压上限为 160 MB。附件由 Pi 工具按需读取，二进制不会塞入文字消息。

HTML 可以读取正文或源码，不执行脚本。PDF 按页读取，PPTX 按演示文稿中的顺序读取每张幻灯片的文字。启用模型的「支持图片输入」后，可以查看图片或 PDF 的扫描页。旧版 `.ppt` 请另存为 `.pptx`。Word/Excel 可修改或新建，结果在回复中另存为独立文件，原件保留，删除会话会同时删除附件。 对话附件点击后在应用内预览，原件下载由预览窗口中的独立操作触发。图片缩略图与原图使用独立的图片响应，HTML 和文本以纯文本查看。Excel 图表等高级对象未做保真验收。

浏览器中的模型设置使用 `COCRAFT_MODEL_SECRET` 加密保存 API Key。该值为 32 字节的 base64url 字符串，可用 `node -p 'require("node:crypto").randomBytes(32).toString("base64url")'` 生成。测试站的模型设置需要管理员账号登录。

设置页按连接填写协议、Base URL 和 API Key，支持获取目录、手填模型 ID、流式探测、设置默认值和保存。浏览器配置的模型在保存后即时加入调试下拉列表。已保存的密钥用服务端密钥加密写入 PostgreSQL，设置 API 只返回密钥是否存在。保留原密钥的编辑必须使用同一协议和 Base URL。保留应用的加密密钥以便升级或还原 PostgreSQL 数据。

自定义模型的「最大输出 Token」按供应商的输出上限填写。「默认输出 Token」留空时，支持推理且上下文至少 32768 的模型使用 16384，其余使用 4096，均不超过模型上限。联通测试使用相同的默认输出设置。

同一 API 连接可添加多个对话或生图模型，协议、Base URL 和密钥由组内模型共用。暂停是按模型生效。模型目录在原 ID 输入框内筛选，对话和生图模型分别进入对应的选择器。生图支持 OpenAI 兼容同步接口及 ModelScope 异步任务，生成结果保存在对话中。Seedream 用 /images/generations 的 image 字段，OpenAI 兼容连接支持 /images/edits，image_gen 的 imageIds 可指定当前对话中 1 至 4 张 PNG、JPEG 或 WebP，合计不超过 32 MiB。第一张为原图。ModelScope 异步适配器仅支持文生图。

### 插件管理

「应用」管理当前工作台中实际接入的工具组。「技能」控制可选择的单轮工作方式，名称和说明来自 packages/harness/skills 下的 SKILL.md，工具权限由程序注册。关闭应用将过滤对应工具和依赖它的技能，关闭技能会移除其自动匹配指令和手动入口，工具权限由应用开关控制。imagegen 为对话生图技能。页面添加的 MCP 仅在选择该连接的轮次启用。配置开关保存在 PostgreSQL，按单实例内网工作台设计。

### 文件与技能

工作台把已启用且有对应工具的内置技能说明提供给模型，由模型按请求选择。也可在输入框或「设置 → 插件 → 技能」手动限定单轮技能。安装的第三方技能和页面配置的 MCP 需要显式选择。内置生成图片、文本与 Markdown、Word、Excel、PDF、HTML、提取与整理。首页快捷入口只填入草稿。对话模型需支持工具调用。生图技能还需要启用生图模型，默认采用列表中的第一个，可在请求中指定模型。图片结果支持 Base64 和可直接读取的公网 HTTPS 地址。工具生成的附件关联 Run，随对话删除。对话上方的文件夹支持预览、下载及手动另存文本副本。聊天侧栏支持独立沙箱中的 HTML、CSS、内联 JavaScript 交互预览和源码编辑，临时修改需下载保存。Word 用 DOCX，Excel 用 XLSX。PDF 支持常用简体中文，替换会重排整页，扫描件识别需视觉模型。

在「设置 → Skills → 安装与管理」选择「安装技能」。管理员可读取公开 GitHub 的 tree 目录或选择本地目录，核对来源、许可、工具和资源再安装。粘贴或 Raw、文件链接仅导入 SKILL.md（64 KiB）。目录还可带 reference、references、library、assets、templates、agents、scripts 下的文本和 PNG、JPEG、WebP，本地资源最多 2048 份，单份最多 1.6 MB，合计 48 MiB（图片按 Base64 计）。GitHub 目录限 40 份资源，连正文合计 700 KB。GitHub 目录从同一棵 Git 树取文件。有外部依赖的包需自行适配。仅明确选择、声明 bash 且策略允许的技能可在受限执行服务中执行独立 JS/MJS 脚本，标准输入由调用提供。Python 和 Shell 文件可阅读。版本回退同时恢复资源。

「Skills → 安装与管理」提供已安装、仓库和 skills.sh。仓库输入公开 GitHub 仓库后刷新，可在结果中筛选。skills.sh 仅在提交搜索时将关键词发送到目录服务。从仓库、搜索或命令安装时保存来源，管理员可从已安装列表检查更新，预览后确认。更新以安装版本号防止覆盖并发修订，缺少资源时拒绝替换。本地目录和手动粘贴的技能保留手动版本管理。

安装页可直接粘贴 `npx impeccable skills install`、`npx impeccable skills update` 或 `npx skills add 作者/仓库 --skill 技能名`。这些命令仅用于识别来源，不启动终端。Impeccable 从官方 universal.zip 读取 .agents 目录，验证版本、摘要和发布签名。可只读挂载 /app/skill-cache/版本号/universal.zip 及同名 .sig.json，仅读取与官方最新版本匹配且验签通过的包。更新需再次确认并检查本地版本。通用安装从 GitHub 默认分支快照选择一个技能，多技能仓库使用 --skill 指定清单名。仓库 ZIP 限 128 MiB，大包超过技能资源上限时会明确提示排除 assets，确认后仅安装预览所列资源。不会注册本机钩子、安装二进制引擎或改变宿主环境。

在空输入框按 `$` 或点击加号，能直接选择已保存的技能组，或复用本次对话最近一次指定的已安装技能。切换组只替换已安装技能，不改变已选 Agent、通用能力或 MCP。重复选择当前组会移除该组。缺失技能的组需先在 Skills 中编辑。发送后恢复单轮选择，不跨对话自动沿用。大包可用 skill_resource 查询目录，例如 references/。

输入框的加号 → Skills 可选择已安装的技能，两项以上可保存为自定义组合。内置通用能力继续自动匹配，MCP 独立选择，均不加入组合，按账号存储在当前浏览器。应用仅影响本轮。选用 Agent 团队时，队长可为每个任务分配所选技能的子集，成员按需读取分配到的资源。组合不提供额外权限。

多文件网页需启用浏览器服务。模型用 text_create 写入 HTML 骨架和最多 32 份 JS、TS、CSS、JSON 源文件，以 main.ts 或 main.js 为入口，只支持项目内相对引用，源码快照总计不超过 700 KB。esbuild 合并后在桌面和窄屏检查，通过后才保存。模型可用 read_attachment 的 source、path 查看源码，用 text_replace 局部修订并复测。HTML 内含完整源码，分享前注意其中的私有信息。预览菜单可下载源码压缩包，直接打开 preview.html 查看构建结果。

### 页面管理 MCP

在「设置 → 插件 → 添加 MCP 服务」填入服务标识、Streamable HTTP 端点及可选 Bearer 令牌，测试并保存。回到输入框选择对应 MCP 技能，仅本轮开放该服务的工具。页面连接与服务端预设分开，预设 stdio 仍由管理员配置。令牌用 COCRAFT_MODEL_SECRET 加密。只允许可信内网使用此工作台，真实令牌需在 HTTPS 或本机可信通道填写。远程工具可能产生外部副作用，所有工作台用户均能使用已保存的连接。

默认连接公网 HTTPS 域名，禁用跳转及 URL 内的凭据、查询参数。内网服务需在服务端 COCRAFT_MCP_TRUSTED_URLS 配置完整端点，多个以逗号分隔，更新环境变量后重建 server 容器。连接失败可在页面重连。移除会关闭该连接，进行中的外部操作不会自动重放。

## 检查

```bash
pnpm check   # 格式、lint、类型检查和测试
```

测试使用 PGlite（内存 PostgreSQL）和 pi-ai 的 faux 模型，不需要数据库和 API Key。

## 记忆与上下文

设置在当前浏览器同源下保存。记忆默认关闭，可在设置中维护或在聊天框单独输入 `记住：偏好内容` 追加，最多 2000 字符。此命令不发起 Run。启用后，请求通过 `context.memory` 传给服务端和所选模型，偏好本身不单独写入数据库或事件。模型可能在公开的回答、工具参数和产物中引用偏好。清空后不会删除历史输出。共享设备请勿保存敏感内容。

`POST /sessions/:sessionId/runs` 支持可选的 `context`。先按 `historyTurns` 排除较早的轮次，省略表示全部，0 表示仅本轮。每次 Pi 请求前，按 UTF-8 字节和图片数量估算输入量。`autoCompact` 默认开启，触发比例 `thresholdPercent` 默认 80，同时预留模型输出预算。超过预算后按完整轮次保留最近消息，从早期用户和助手的文本提取首尾片段，空间不足时省略早期片段。当前轮次不切断，单轮过长仍可能超限。压缩仅影响模型输入，不改历史记录，也不额外调用模型。

工作台通过 `context.updated` 事件显示本次请求的估算用量和压缩、排除轮次。该估算不能用于计费。设置从下一次发起 Run 生效。

## 对话模式与预览

输入 @ 可选计划模式或设置对话目标。状态按浏览器、会话保存，新对话从普通模式开始。发送请求时携带可选的 planMode 和 goal。计划模式只允许内置附件及文档读取工具，关闭后下一次请求恢复常规权限。目标最多 600 字符，每轮作为当前目标注入，用户可以修改或结束，不会自行发起额外请求。

预览支持自包含 HTML。iframe 仅允许脚本，不授予同源、弹窗、表单提交或顶层导航权限。CSP 禁用外部脚本、连接和嵌套框架。外部依赖需改为自包含内容。编辑副本后切回预览即可重新运行，关闭前请下载修改版。

### 工作台主动询问

创建运行时传入 `interactive: true` 才会启用 `request_user_input`。通过 `tool.started` 展示问题，在 `POST /runs/:runId/answers` 提交 `toolCallId` 和按问题顺序排列的 `answers` 字符串数组。服务端只接受仍在等待且数量匹配的回答，过期或重复提交返回 409。等待 30 分钟后取消该轮，刷新页面可从事件流恢复问题。重启后仅恢复仍在原 30 分钟期限内、单独等待回答且可核验身份与事件的运行。恢复时重新读取会话设置，与原工具范围取交集。浏览器临时记忆与目标不会随重启恢复。其他未结束运行标记中断，外部调用和待审批操作不自动重试。

## 会话工具与权限

- 设置中的「记忆与上下文」可保存当前会话规则、记忆和权限。通过 GET 和 PUT `/sessions/:sessionId/context` 读写 `rules`、`memory`、`policy` 和 `revision`。初始版本为 0，写入冲突返回 409，需重新读取。规则与记忆从下一轮开始随提示发送给模型，避免填写密钥。压缩记录的 `sourceMessageIds` 指向原始消息。
- `standard` 允许会话文件操作，外部操作按运行的审批模式判断。`local` 禁用全部外部工具，模型请求仍发往配置的服务。`readonly` 额外禁止持久写入。每次执行和审批放行后重新检查权限，放宽权限需开启新一轮。
- 订阅运行事件，收到 `approval.requested` 后核对工具和参数，POST `/runs/:runId/approvals` 提交 `approvalId` 和 `decision`（`allow` 或 `deny`）。每次只能回答一次，结果通过 `approval.resolved` 通知。非交互客户端也须处理审批。
- `ls`、`find`、`grep`、`read` 限于当前会话附件。`write` 与 `edit` 创建新文件并保留原件。未配置容器服务时，`bash` 在独立 Node 子进程用 just-bash 解释命令，仅挂载会话文本副本到内存目录 /work，最多 2 MiB。不提供宿主机命令、联网命令或持久写入，执行预算 3 秒，进程上限 6 秒。这种隔离适合文本处理，不能承载任意原生程序。
- 安装技能时可在 SKILL.md 的 YAML 头部添加 `cocraft-tools: [read, grep]`。省略时沿用原有文档工具集。单独选择该技能时只暴露声明的业务工具，多选取并集后再受会话权限约束。交互模式另提供提问工具。声明 MCP 或生图工具会被拒绝。

### 任务清单与手动续做

登录后在交互式对话中使用内置技能或不指定技能，模型可调用 `update_tasks` 保存完整清单。计划模式和第三方技能不提供此工具。每次提交包含 goal 和 1 至 12 项 tasks，状态为 pending、active、blocked 或 done。任务标题唯一，同时最多一项 active，blocked 须给出 note。清单反映模型报告的进度。

最后一轮存在未完成项时可选择「继续未完成的任务」。创建运行时传入 `interactive: true` 和 `checkpointRunId`，服务端从同会话或同账号同项目的已结束运行的工具结果中读取最近成功保存的清单，按当前权限重新开始推理。即使 historyTurns 为 0，也会提供清单。计划执行与续做互斥。无有效清单返回 409。续做不重放工具调用，也不恢复进程、沙箱文件或先前审批。模型仍可能重新提出调用，须核对已有成果与外部操作结果。

### 账号记忆、联网和独立复核

账号记忆在「记忆与上下文」中手动保存，默认关闭。GET 和 PUT `/auth/memory` 使用当前登录账号，字段为 enabled、memory 和 revision。版本冲突返回 409。保存空文本可清空内容。启用后在新一轮和重建待答任务时传入主模型。停用不影响已发送的请求或历史回答。账号记忆、会话记忆和本机偏好独立保存，均不授予工具权限。

交互式标准模式下，不指定技能或仅使用内置技能可调用以下工具。联网审批可选仅本次（allow）、本轮搜索与阅读（allow_web_run）或本轮跳过联网（deny）。授权随运行结束或服务重启失效，每次仍检查当前权限。有风险提示的调用只接受单次决定，不继承本轮联网授权。仅会话工具、只读、计划模式与第三方技能均不开放。网页和助手输出是参考材料，禁止视作授权。

- `web_search` 将查询词发送到 cn.bing.com 的 RSS 入口，最多五个 HTTPS 结果。公开入口可能限流或改变格式。未配置备用供应商，失败会返回工具错误。
- `web_read` 读取默认端口的公网 HTTPS HTML 或纯文本，按 UTF-8 解码，上限 150 万字节，返回前 1 万字符。拒绝 IP 直连、非公网解析和跨源重定向，不执行页面脚本。同源跳转最多三次，连接瞬时故障及 502、503、504 最多重试一次。网页来源按 URL 合并，区分摘要、已读页面和未核实项。有最终正文且仅联网工具出错时保留成功状态。
- `delegate_task` 使用主模型的独立 Pi Agent，每个运行实例最多两次，每次单轮 60 秒、最多 1600 输出 token。仅传入 task 和 material，不注入历史、账号偏好或工具。模型调用可能计费。停止主任务时同步取消。

### 输入框审批模式

创建运行时传递 approvalMode。未传时服务端沿用 ask。输入框默认 auto，按账号保留在当前浏览器。切换只影响新运行。

- ask 请求批准。搜索、网页、独立复核、生图及 MCP 请求确认。普通联网调用支持按轮授权。
- auto 帮我批准。普通联网、生图、独立复核及明确的低风险 MCP 直接运行，可能产生费用。按工具、描述、MCP 标注及实际参数判断。疑似敏感信息、破坏性操作或用途不明时，approval.requested 携带 reason。判断属于启发式规则，不能保证识别所有风险。
- full 完全访问权限。只对本轮免除工具弹窗，切换会话或发送后恢复之前的偏好。服务重启恢复待答任务时回到 ask。不会突破账号归属、已启用工具、会话策略、文件限额、沙箱和计划模式。

## 个人项目与跨会话续做

在「历史会话」通过文件夹旁的加号创建项目。展开项目查看最近对话，从普通对话菜单可加入项目。项目菜单支持重命名和删除，删除会清除项目记忆并保留对话和附件。每段对话最多属于一个项目，现有对话不会自动归入项目。顶部普通新对话入口仍创建独立对话。

- 项目内成功完成的轮次默认只从用户短句提取明确的主色、语言、技术栈等约定，按主题替换，最多六条。在项目对话的设置 → 上下文中可以续做任务、关闭自动整理与检索或清空自动条目。不会回扫旧对话。手写备注优先，最多 24,000 字符。每行一条，星号开头的条目优先。主模型每轮收到项目名和最多 5 条匹配结果，含行号，每条截取前 400 字符。使用分词和关键词匹配，不调用外部嵌入服务。清空后保存可停止后续检索。版本冲突返回 409。
- 对话顶部的文件菜单分输出内容和来源。查看全部可筛选当前对话文件，并按对话浏览项目最近 200 个附件或成果。用户在目标对话中点「导入」复制一份，按目标会话的文件配额检查，不授予模型遍历其他对话的权限。删除源对话会删除其文件、检查点，其他对话里已导入的副本保留。
- 未完成任务从最近 200 条成功保存的任务清单中提取。在项目的目标对话中点击续做，只传清单和匹配记忆，不自动复制附件。新运行保存下一份清单后取代其来源条目。服务重启时仍只自动恢复原期限内的待答问题。
- GET 和 POST /projects 操作登录账号的项目。GET 和 PUT /projects/:id 读取详情与修改名称、记忆。PATCH 和 DELETE /projects/:id 分别重命名和删除项目。POST /projects/:id/sessions 可传 sessionId 加入现有会话，不传则创建会话。POST /projects/:id/copy 需要 from、to 和 fileId。服务端独立核验账号与所属项目。

## 技能版本

管理员在 Skills 的「安装与管理」中展开已安装技能，选择「管理版本」。修改 SKILL.md 后校验名称和工具声明，通过才替换。仅保留上一版，回退后版本号继续增加。更新不会启用已禁用的技能。已在执行的运行会在下一次受保护的工具调用前检查技能是否变化。MCP 使用原有连接、重连、停用、移除流程。

## 容器执行

测试部署使用 deploy/sandbox 的 systemd 套接字与受限启动程序。宿主机须安装 Python 3、systemd 和 Docker。runner.py 放在 /usr/local/lib/cocraft-sandbox 并由 root 管理。两个 unit 放在 /etc/systemd/system。/etc/cocraft-sandbox.env 只包含 SANDBOX_IMAGE，值为宿主机已验证的 Node 24 bookworm slim 完整 sha256 镜像 ID。SocketGroup 与应用容器组 ID 对齐。启动 cocraft-sandbox.socket 后，将 /run/cocraft-sandbox 只读挂入应用同路径，设置 COCRAFT_SANDBOX_SOCKET=/run/cocraft-sandbox/exec.sock。

每次 bash 调用创建新的 Linux 容器。仅有会话内文本和 HTML 副本，通过标准输入传入，总量 2 MiB。提供 Bash 和 Node.js。使用非 root、无网络、只读根文件系统、32 MiB 临时目录、192 MiB 内存、0.75 CPU、48 进程和 8 秒命令时限。容器退出后丢弃改动。配置了套接字却无法连接时会明确报错。应用不挂载 Docker 接口，启动程序具有 Docker 管理权限，须限制脚本与配置写权限。容器与宿主共享内核。回退时先还原应用配置和镜像，再停用套接字。保留增量数据库表。

## Coding 与网页交付检查

服务端使用 @earendil-works/pi-coding-agent 1.8.0 的 read、write、edit、bash。按行读取使用 line 和 limit，旧的 offset 仍是字符偏移。一次 edit 可以传 edits 数组（oldText、newText），所有片段匹配原件后只写一个版本。按会话授权后才读取字节，Pi 只获得虚拟路径。Bash 由受限沙箱执行，保留原有配额和网络限制。

在 Compose 根目录运行以下命令启用浏览器服务。将 browser.compose.yml 作为最后一个覆盖文件，并保留环境已有的覆盖文件。应用和浏览器使用 UID 1000，通过独立目录中的 Unix socket 通信。

```sh
docker build -t cocraft-browser:local -f deploy/sandbox/Dockerfile.browser deploy/sandbox
install -d -m 0700 -o 1000 -g 1000 browser-socket
docker compose -f docker-compose.yml -f deploy/sandbox/browser.compose.yml up -d browser server
```

配置 COCRAFT_BROWSER_SOCKET 后，HTML 创建与修订会先在断网 Chromium 的独立浏览器进程中运行。桌面 1280 和窄屏 390 分别检查报错和横向溢出。模型用 checks 提供最多 10 步 CSS 定位的 fill、click、expect。带表单控件或 onclick 的页面要求操作后有文字断言。视觉模型收到两张最终视口截图。仅支持自包含网页，检查时不读取其他附件或外部资源。服务一次处理一个页面，忙、超时或检查未通过均不写入。未配置套接字时仅保存文件，不提供渲染验证。

### 按需回看

视觉模型在 imagegen 技能下可用 view_attachment 和生成回执的 fileId 查看已有图片。可选 region 的 x、y、width、height 为按原图方向校正后的整数百分比。裁切只影响本次模型输入，不改变原件，也不触发生图。

已有 HTML 通过 read_attachment 传 checks 数组重新运行，不保存新版本。空数组只回看，非空时按顺序执行操作。除 click、fill、expect 外还支持 press（按键）、select（选项值）、reveal（滚动定位）、visible 和 hidden。按需传 imageIds 指定最多六张同会话配图，合计最多 4 MiB，按 img 的 src 文件名关联。脚本动态加载、CSS 背景和外部资源不在关联范围内。通过 passed、errors、views 中的滚动位置和 missingImages 判断检查结果及缺图情况。视觉模型同时收到最终画面。回看失败的断言用于指导修订，写入前仍须通过检查。
