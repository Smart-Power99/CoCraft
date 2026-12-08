# CoCraft 线上 H5 房间 · 系统设计（PLAN B 阶段）

> 本文是早期 PLAN B 历史设计；当前 Runtime、assistant-ui 私人消息投影、作品与运行状态以 [M5 验收](../validation/m5-frontend-and-gate.md)为准。原始阶段范围保留追溯，不作为当前能力清单。

> 设计：Opus 5.5　后端实现：GPT-6.2 Sol　前端实现：Gemini 4 Neon　
> 配套文档：[接口契约 api.md](api.md) · [UI 定稿 ui/README.md](ui/README.md)
>
> 读法：后端看第 1–2、4–10 节和 api.md；前端看第 1、3 节、api.md 和 ui/README.md。

## 1. 目标与范围

本期就是 PLAN 的 B 阶段：在线上 H5 上做多人文本房间，加上被点名才回复的 AI 成员。

验收标准（前三条来自 PLAN 原文，其余是本期补充）：

1. 三名独立成员从至少两台设备加入，同时发消息，断线重连后看到的历史完全一致，顺序和内容都相同。
2. 撤销邀请后，链接不能再用。移除成员后，对方的事件流立即断开，之后所有房间接口都返回 403。
3. 成员点名 AI 后，回复逐字出现，所有在线成员同时看到。提问人或房主可以停止。断线重连后能接上正在进行的回复。
4. 默认模型有每人每日额度。用户可以改用自己的 LiteLLM 网关；网关密钥加密保存，不会回传给浏览器。
5. Mac 版行为不变：原有 `pnpm test` 继续通过，`pnpm macos` 的产物不受影响。
6. 用 Docker Compose 部署到一台服务器，通过 `http://IP:端口` 访问。

本期不做：图片和附件、作品与版本（C 阶段）、AI 主动发言（D 阶段）、删除房间、转让房主、编辑或撤回消息、自助找回密码（由管理员用命令行重置）、推送通知、PWA。HTTPS 本期不做，但代码支持放在反向代理之后，部署文档会给出示例。

后续在这套线上 H5 中接入了文本作品。房间仍以「聊天」为默认入口，公开 AI 回复保持现有消息样式。聊天笔记使用人工确认记录作为「已确认」的唯一来源，待办和待确认问题可定位到原话。只有成员明确发起的生成、改版、采用和导出进入「操作」，改版保存基于版本与触发消息。作品和确认事项采用 Markdown。个人对话沿用登录账号和该账号的模型设置，共用流式回复与额度，但独立于房间列表和邀请。SQLite 从版本 1 迁移到版本 2，已有房间与消息保留原行为。

## 2. 运行模式与服务端结构

同一个 server 包，用环境变量切换两种模式：

- **local**（默认）：现有的 Mac 和本机单人工作台。代码整体迁到 `server/src/local/`，行为、接口、环境变量都不变。
- **hosted**：设置 `COCRAFT_MODE=hosted`，启动多人房间服务。

`server/src/index.mjs` 只负责分派：

```js
if (process.argv[2] === "admin") await import("./hosted/cli.mjs");
else if (process.env.COCRAFT_MODE === "hosted") await import("./hosted/main.mjs");
else await import("./local/main.mjs");
```

esbuild 仍然打包成单个 `dist/index.mjs`。字面量形式的动态 import 会被打进同一个文件，所以 Mac 打包脚本不用改。

建议的目录结构如下。实现者可以调整拆分方式，但要说明理由，并且不能改变 local 模式的行为。

```
server/src/
  index.mjs              分派
  local/main.mjs         现 index.mjs 原样迁入，只改 import 路径
  shared/litellm.mjs     现 litellm.mjs；connectLiteLLM 增加可选的 fetch 参数
  shared/skills.mjs      现 skills.mjs
  shared/http.mjs        HttpError、json、readBody、静态文件；两种模式共用，local 行为不变
  hosted/main.mjs        读取配置、打开数据库、启动 HTTP 服务、优雅退出
  hosted/config.mjs      用 zod 解析环境变量；缺少必填项时启动失败，并给出中文说明
  hosted/db.mjs          连接、PRAGMA、按 user_version 迁移
  hosted/auth.mjs        密码哈希、会话、首次设置码、限流
  hosted/rooms.mjs       房间、成员、邀请、消息（含 seq/rev 分配）
  hosted/events.mjs      SSE 连接、广播、回放、心跳、踢出
  hosted/ai.mjs          AI 回复：组装上下文、技能、流式输出、停止、失败处理
  hosted/models.mjs      模型来源、额度、密钥加解密、用户网关 SSRF 防护
  hosted/routes.mjs      路由与参数校验
  hosted/cli.mjs         管理命令
server/scripts/
  fake-litellm.mjs       假网关，流式返回固定中文，供开发和演示使用
  dev-hosted.mjs         一条命令启动 hosted 服务和假网关，并打印设置码
server/test/
  foundation.test.mjs    原有测试，不改
  hosted-*.test.mjs      新增测试
```

`server/package.json` 增加脚本 `dev:hosted`（运行 `node scripts/dev-hosted.mjs`），根目录 `package.json` 增加 `dev:hosted`，转发到 server。

实现将房间、邀请、消息持久化和房间路由分成各自的模块，集中管理事务和计数器。单独的 `gateway.mjs` 负责公网地址校验，便于对连接时的 DNS 检查做离线测试。

## 3. 前端结构

`web/` 里放两个互相独立的应用：

```
web/index.html, web/src/        本机工作台（不改）
web/hosted/index.html           线上 H5 入口
web/hosted/src/                 线上 H5 代码
web/vite.config.ts              本机构建，输出 web/dist（不改）
web/vite.hosted.config.ts       root 为 hosted，输出 web/dist-hosted
```

- 构建脚本：`build` 改为 `tsc --noEmit && vite build && vite build -c vite.hosted.config.ts`；新增 `dev:hosted`，即 `vite -c vite.hosted.config.ts`，把 `/api` 代理到 `COCRAFT_API_URL`（默认 `http://127.0.0.1:4318`）。
- 代理需要把 SSE 原样透传，不能缓冲。另外要像现有配置一样改写 Origin 头，否则服务端的来源校验会拒绝请求。
- `tsconfig.json` 的 include 加上 `hosted/src`。`.gitignore` 加上 `dist-hosted/`。
- 依赖只用 react、react-dom、react-markdown、remark-gfm（已经加好）。不引入路由库、状态管理库、UI 组件库或 CSS 框架，也不使用 assistant-ui 和 AI SDK，因为房间用的是自己的 SSE 协议。
- 路由用 history API 自己写，大约 50 行：`/setup`、`/login`、`/invite/:token`、`/`（房间列表）、`/rooms/:id`、`/settings`。
- 构建目标沿用 `safari16.4`。**HTTP 下页面不是安全上下文**，`crypto.randomUUID`、`navigator.clipboard`、Service Worker 都不能用。ID 用 `crypto.getRandomValues` 生成，复制按 ui/README.md 的降级方案处理。

服务端在 hosted 模式下，对 `/api/` 以外的 GET 请求：命中 `dist-hosted` 里的文件就返回文件，否则返回 `dist-hosted/index.html`（SPA 回退）。

## 4. 数据模型

数据库是 SQLite，用 `node:sqlite`，文件为 `$COCRAFT_DATA_DIR/hosted.sqlite`。开启 WAL、`foreign_keys=ON`、`busy_timeout=5000`。用 `PRAGMA user_version` 做有序迁移，第一版即 version 1。
```sql
users(
  id TEXT PRIMARY KEY,                 -- uuid
  nickname TEXT NOT NULL,              -- 显示名，同时也是登录名
  nickname_key TEXT NOT NULL UNIQUE,   -- NFKC 规范化 + 转小写，用于判重和登录
  password_hash TEXT NOT NULL,         -- scrypt$N$r$p$salt$hash
  is_admin INTEGER NOT NULL DEFAULT 0,
  model_source TEXT NOT NULL DEFAULT 'default' CHECK (model_source IN ('default','own')),
  gateway_url TEXT, gateway_model TEXT, gateway_key_enc TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
sessions(
  id_hash TEXT PRIMARY KEY,            -- sha256(token)，库里不存原文
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
);
rooms(
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  seq INTEGER NOT NULL DEFAULT 0,      -- 房间计数器，seq 和 rev 都从这里取号
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
members(
  room_id TEXT NOT NULL REFERENCES rooms(id), user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  joined_at TEXT NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id)
);
invites(
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  token_hash TEXT NOT NULL UNIQUE,     -- sha256(token)，用于查找
  token_enc TEXT NOT NULL,             -- 加密后的 token，方便邀请人以后再次复制
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL
);
messages(
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
  seq INTEGER NOT NULL,                -- 创建顺序，之后不再改变
  rev INTEGER NOT NULL,                -- 最后一次变化时取到的号
  kind TEXT NOT NULL CHECK (kind IN ('user','ai','system')),
  author_id TEXT REFERENCES users(id), -- user 消息为发言人；ai 消息为提问人；system 消息为触发人，可以为空
  client_id TEXT,                      -- user 消息的幂等键
  text TEXT NOT NULL DEFAULT '',
  reasoning TEXT NOT NULL DEFAULT '',  -- AI 思考内容，最多 32,000 个 Unicode 字符
  reasoning_ms INTEGER,                -- 从首段思考到首段正文的毫秒数
  ask_ai INTEGER NOT NULL DEFAULT 0,   -- user 消息是否点名 AI
  skill TEXT,                          -- 'auto' 或技能 slug
  reply_to TEXT REFERENCES messages(id),
  status TEXT CHECK (status IN ('streaming','done','stopped','failed')),
  error_code TEXT, error_message TEXT,
  stopped_by TEXT REFERENCES users(id),
  event TEXT, data TEXT,               -- 仅 system 消息使用：事件类型和 JSON 参数
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (room_id, seq), UNIQUE (room_id, rev), UNIQUE (room_id, author_id, client_id)
);
usage_daily(user_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY (user_id, day));
ai_pending_usage(
  message_id TEXT PRIMARY KEY REFERENCES messages(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  day TEXT NOT NULL, has_text INTEGER NOT NULL DEFAULT 0
);
```

需要的索引：`messages(room_id, rev)`、`members(user_id)`、`invites(room_id)`、`sessions(user_id)`。

`ai_pending_usage` 记录使用默认模型且尚未结束的回复扣费人、扣费日期和输出标记 `has_text`。首段思考或文本到达时更新一次标记。思考和正文增量保存在内存中，不分配 rev。

### seq 与 rev（核心）

- 房间里每新增一条消息或改动一条消息，都在同一个事务里先执行 `UPDATE rooms SET seq = seq + 1, updated_at = ? WHERE id = ? RETURNING seq`，取得号 n。
- 新增消息时 `seq = rev = n`。改动消息时（例如 AI 回复完成、被停止或失败）只把 `rev` 改为 n。
- 客户端按 `seq` 排序显示，按 `rev` 断点续传：`SELECT … WHERE room_id = ? AND rev > ? ORDER BY rev`。SSE 的 `id:` 就是 rev。
- 正文和思考的流式增量不写库，也不分配号。

这样房间里所有可见的变化共用一个全序。重连时补发"rev N 之后变过的所有消息"，离线期间完成的 AI 回复也会补上。不需要单独的事件表。

成员变化（加入、离开、被移除、角色变化）和改房间名，都以 `kind = 'system'` 消息的形式写入时间线。客户端看到这类消息后，重新拉取成员列表。改名接口返回与房间详情相同的 `room` 元数据。

## 5. 认证、权限与安全

**密码**：用 `node:crypto` 的 scrypt，参数 N=2^15、r=8、p=1，盐 16 字节，输出 32 字节；比较时用 timingSafeEqual。密码长度 8–128 个字符。

**昵称**：去掉首尾空格并做 NFKC 规范化后，长度为 1–20 个字符。不能包含控制字符和 `@`。按 nickname_key 判重。保留字不能注册：`ai`、`系统`、`cocraft`、`管理员`（比较 nickname_key）。目的是防止有人冒充 AI 或系统。

**会话**：token 为 32 字节随机数的 base64url 编码，写入 cookie `cocraft_session`。cookie 设置 `HttpOnly; SameSite=Lax; Path=/; Max-Age=30 天`；只有对外地址是 https 时才加 `Secure`。有效期 30 天，使用时每天最多续期一次。退出登录时删除会话；修改密码时删除该用户的其他所有会话。

**首次设置**：启动时如果用户表为空，就使用 `COCRAFT_SETUP_CODE`；没有设置时，从无歧义字符集生成 8 位设置码，打印到标准输出（`首次设置码：ABCD-EFGH，打开 /setup 创建管理员`）。`POST /api/setup` 要求设置码正确，且只在用户表为空时有效（在事务里判断），并限流。完成后再调用返回 409。这样做是为了防止服务器暴露在公网上时，被别人抢先注册成管理员。

**来源校验（防 CSRF）**：所有非 GET/HEAD 的 `/api` 请求都必须带 `Origin` 头。配置了 `COCRAFT_ORIGINS` 时，Origin 必须与其中某一项完全相同；否则 Origin 的 host 必须等于请求的 Host（同源）。写请求一律要求 `Content-Type: application/json`。配置了 `COCRAFT_ORIGINS` 时，Host 也必须是其中某一项的 host。

**反向代理**：设置 `COCRAFT_TRUST_PROXY=1` 后，客户端 IP 取 `X-Forwarded-For` 的第一跳，协议取 `X-Forwarded-Proto`，主机取 `X-Forwarded-Host`。

**权限**：所有房间接口都先查成员关系。房间不存在返回 404 `not_found`；房间存在但当前用户不是成员，返回 403 `not_member`。

| 操作 | 房主 owner | 编辑 editor | 只读 viewer |
| --- | --- | --- | --- |
| 查看消息和成员 | ✓ | ✓ | ✓ |
| 发消息、问 AI | ✓ | ✓ | ✗ |
| 停止 AI 回复 | 任意一条 | 自己发起的 | ✗ |
| 重试 AI 回复 | 任意一条 | 自己发起的 | ✗ |
| 生成邀请 | ✓ | ✓ | ✗ |
| 撤销邀请 | 任意一条 | 自己生成的 | ✗ |
| 改成员角色（编辑 ⇄ 只读） | ✓ | ✗ | ✗ |
| 移除成员 | ✓ | ✗ | ✗ |
| 离开房间 | ✗ | ✓ | ✓ |
| 改房间名 | ✓ | ✗ | ✗ |

**移除成员**：在一个事务里删除成员行并写入一条 system 消息，然后调用 `events.kick(roomId, userId)`：向该用户在这个房间的所有 SSE 连接发送 `revoked` 事件，再关闭连接。之后该用户的所有房间请求都返回 403。

**邀请**：token 是 32 字节随机数，库里存 sha256（用于查找）和 AES-GCM 加密后的原文（方便邀请人再次复制）。加入时依次检查：没有被撤销、没有过期、房间人数小于 `ROOM_MAX_MEMBERS`。如果用户已经是成员，直接返回房间 ID，不报错。加入成功后 `uses + 1`。

**加密**：使用 AES-256-GCM。密钥由 `COCRAFT_SECRET` 经 HKDF-SHA256 派生，网关密钥和邀请 token 用不同的 info 参数，分别是 `gateway-key-v1` 和 `invite-token-v1`。密文格式为 `v1.<iv>.<tag>.<ciphertext>`，各段都是 base64url。更换 SECRET 后，已保存的个人密钥无法解密，用户需要重新填写；部署文档要写明这一点。

更换 SECRET 后，邀请列表略过不能解密的旧链接。已经分享的链接仍可通过哈希匹配，保留原有效期与撤销状态。

**用户网关的 SSRF 防护**（重要）：服务器会替用户去请求用户填写的网关地址，所以必须防止有人借此访问服务器所在的内网。

- 地址只能用 https，不能带用户名密码、查询参数或片段，路径规范化到 `/v1`（复用 `parseGatewayURL` 的逻辑，但去掉对本机 http 的放行）。
- 请求通过 undici 的 `Agent({ connect: { lookup } })` 发出。lookup 在解析 DNS 之后检查地址，拒绝回环、私有、链路本地、CGNAT（100.64/10）、组播、保留地址和 0.0.0.0，包括 IPv6 和 IPv4 映射地址。在连接时检查，可以防住 DNS 重绑定。同时设置 `redirect: "error"`。
- 超时：读取模型目录 8 秒，对话 180 秒。
- 管理员配置的默认网关视为可信，允许 http 和内网地址，不经过这层防护，通常是 `http://litellm:4000/v1`。
- 已保存密钥时，更换网关地址须重新填写密钥或传空字符串清除，沿用 local 模式的规则。

**限流**：在进程内存里计数。

- 登录、注册、首次设置共用计数。同一 IP 和同一 nickname_key 各自每 10 分钟最多 10 次。
- 发消息：每人每个房间每分钟 20 条。
- 生成邀请：每人每小时 30 次。
- SSE：每个用户最多同时保持 6 条连接。

**响应头**：

- 所有响应：`Cache-Control: no-store`（带哈希的静态资源除外）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`（避免邀请 token 随 Referer 泄露）、`X-Frame-Options: DENY`。
- HTML 加 CSP：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`。
- `/assets/*` 使用 `Cache-Control: public, max-age=31536000, immutable`。
- 请求头的 Accept-Encoding 包含 gzip 时，静态文件用 gzip 压缩，压缩结果缓存在内存里。`text/event-stream` 不压缩。

**日志**：不记录 token、密钥、密码和消息正文。

## 6. 房间里的 AI

**触发**：发消息时带上 `askAi: true`。服务端先检查以下前置条件；任何一项不满足，就直接返回错误，**什么都不保存**，前端保留草稿。

1. 当前用户的角色可以发言。
2. 房间里没有正在生成的 AI 回复，否则返回 409 `ai_busy`。全站同时进行的 AI 任务数不超过 `AI_CONCURRENCY`，否则返回 503 `ai_capacity`。
3. 能确定用哪个模型（用**提问人自己的**设置）：
   - 提问人选了自己的网关：需要已填写地址和模型，否则返回 422 `model_not_configured`。
   - 提问人用默认模型：管理员需要已配置默认模型，否则返回 422 `default_model_unavailable`；提问人今天的用量要小于 `DAILY_LIMIT`，否则返回 429 `quota_exceeded`；如果设置了全站总量，今天的总用量要小于它，否则返回 429 `quota_exceeded_global`。
4. 技能是 `auto` 或者已知的 slug。

全部通过后，在同一个事务里：写入用户消息（`ask_ai = 1`，记录技能）；写入一条 AI 消息（`status = streaming`，`reply_to` 指向用户消息，`author_id` 为提问人）；如果用的是默认模型，用量加 1。然后广播这两条消息，开始生成。

**上下文**：

- system 提示词由基础提示词和技能部分组成。指定技能时直接附上该技能的正文。
- 技能为 `auto` 且技能正文总长不超过 6,000 个字符时，把所有技能的名称、说明和正文放进 system 提示词。模型按需求选择最合适的一项，普通讨论直接回答，回复中避免提及技能。整个回复只发一次模型请求。
- 总长超过 6,000 个字符时，附上技能目录并提供 `load_skill` 工具，最多两步。首步正文会暂存以拦截调用工具前的短过渡语，思考照常推送。
- 历史消息：取触发消息及之前的消息，只要 user 消息和已完成或已停止的 AI 消息，不要 system 消息、失败的消息和正在生成的消息。从最新的往前取，最多 40 条或 24,000 个字符，然后按时间顺序排列。
- user 消息转为 `{ role: "user", content: "小林：……" }`。触发消息写成 `"小林（点名问 AI）：……"`。AI 历史只取正文，转为 `{ role: "assistant" }`。工具接续请求也会滤除思考片段。

**基础提示词的要点**（中文），这也是 AI 回复内容"去 AI 味"的部分：

- 你是 CoCraft 房间「{房间名}」里的 AI 成员。成员有：小林（房主）、阿周（编辑）……
- 只在有人点名时回答，回答点名的那个人，把房间里的讨论当作背景。
- 不要把某一个人的意见说成大家的共识。
- 直接给内容：不打招呼，不做自我介绍，不说"作为 AI"，不写"希望对你有帮助"，不用 emoji。
- 需要结构时用 Markdown 列表或表格；简单的问题用简短的话回答。用提问人使用的语言回复。
- 思考过程也使用提问人使用的语言。

hosted 对话使用 `@ai-sdk/openai-compatible` 将 LiteLLM 的 `delta.reasoning` 和 `delta.reasoning_content` 转为 SDK 的 `reasoning-delta`。调用 `streamText` 时传入 `abortSignal`（来自停止操作或 180 秒超时），并设置 `maxRetries: 0`。

思考和正文在内存里累加，分别用 `reasoning` 和 `delta` 事件每 80 毫秒合并广播。房间 GET 接口和重连的 `snapshot` 返回当前累加的内容。思考最多保留 32,000 个字符，按 Unicode 码点计。`reasoning_ms` 从首段思考计算到首段正文到达，缺少任一片段或正文先到达时为 `NULL`。

**结束**：

| 情况 | 结果 |
| --- | --- |
| 正常完成 | 写入正文和思考，status 为 `done` |
| 被停止 | status 为 `stopped`，记录 `stopped_by`，保留已生成的正文和思考。在首段正文前停止时正文为空 |
| 出错或超时 | status 为 `failed`，`error_code` 为 `gateway_error`、`timeout` 或 `model_error`。`error_message` 是不含密钥的中文说明，已生成的正文和思考保留 |
| 正常结束但没有正文 | status 为 `failed`，`error_code` 为 `empty_reply`，保留已生成的思考 |

默认模型回复失败时，如果思考和文本片段都未收到，按原扣费日期退还额度。主动停止计入额度。

服务启动时把所有 `streaming` 状态的消息改为 `failed`，`error_code` 为 `interrupted`（"服务重启，回复中断"），并分配新的 rev。根据 `ai_pending_usage` 的标记退还尚未收到任何片段的默认模型额度。进程被强制结束时，尚在内存中的增量会丢失。

**停止**：`POST …/ai/:id/stop`。消息不在生成中时返回 409 `not_streaming`；然后检查权限，再中止生成。接口返回 202，最终状态通过 SSE 推送。

**重试**：只能对 `failed` 或 `stopped` 的 AI 消息重试。前置条件和提问时相同（是否有回复在生成、模型、额度），模型设置和额度均使用**发起重试的人**的账号。重试会新建一条 AI 消息，`reply_to` 指向原来的触发消息，作者和技能沿用原来的。

## 7. 实时事件（SSE）

完整协议见 api.md 第 4 节。要点：

- 每个打开的房间页面使用一条 `GET /api/rooms/:id/events` 连接。
- 断点位置优先取请求头 `Last-Event-ID`，其次取查询参数 `after`。
- 先补发错过的消息，再发包含 `id`、`text` 和 `reasoning` 的 `snapshot`，之后推送实时事件。正文 `delta` 和思考 `reasoning` 的 data 都是 `{ id, text }`，均不带 id 行。每 20 秒发一次心跳。
- 被移出房间时，先推送 `revoked` 再断开。错过的变更超过 500 条时，发送 `reset`，让客户端重新加载。
- 响应头加上 `X-Accel-Buffering: no`，防止 nginx 之类的代理缓冲事件流。

## 8. 配置（环境变量）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `COCRAFT_MODE` | `local` | 设为 `hosted` 启用多人服务 |
| `HOST` | `0.0.0.0` | hosted 模式的监听地址 |
| `PORT` | `4318` | hosted 模式的端口（local 模式仍按原有逻辑处理） |
| `COCRAFT_DATA_DIR` | `./data` | 数据目录，hosted 模式使用 `hosted.sqlite` |
| `COCRAFT_WEB_DIR` | `web/dist-hosted` | 静态文件目录 |
| `COCRAFT_SKILLS_DIR` | `skills` | 技能目录 |
| `COCRAFT_SECRET` | **必填**，至少 32 个字符 | 用于派生加密密钥 |
| `COCRAFT_ORIGINS` | 空 | 允许的来源，逗号分隔，例如 `http://1.2.3.4:4318`；留空时按同源校验 |
| `COCRAFT_TRUST_PROXY` | `0` | 部署在反向代理之后时设为 `1` |
| `COCRAFT_SETUP_CODE` | 随机生成 | 首次设置码 |
| `COCRAFT_DEFAULT_GATEWAY_URL` | 空 | 管理员的默认 LiteLLM 地址，允许 http 和内网地址 |
| `COCRAFT_DEFAULT_GATEWAY_KEY` | 空 | 默认网关的密钥 |
| `COCRAFT_DEFAULT_CHAT_MODEL` | 空 | 默认对话模型的别名，例如 `studio-chat` |
| `COCRAFT_DAILY_LIMIT` | `30` | 每人每天使用默认模型的次数 |
| `COCRAFT_DAILY_TOTAL_LIMIT` | `0` | 全站每天使用默认模型的总次数，0 表示不限 |
| `COCRAFT_ALLOW_USER_GATEWAY` | `1` | 是否允许用户填写自己的网关 |
| `COCRAFT_ROOM_MAX_MEMBERS` | `10` | 每个房间的人数上限 |
| `COCRAFT_AI_CONCURRENCY` | `4` | 全站同时进行的 AI 回复数 |
| `COCRAFT_TIMEZONE` | `Asia/Shanghai` | 额度按这个时区的自然日重置 |

只有默认模型的三项都配置了，才算"默认模型可用"。

## 9. 部署

- **Dockerfile**（多阶段构建）：构建阶段使用 `node:24-bookworm-slim`，通过 corepack 安装 pnpm，执行 `pnpm install --frozen-lockfile && pnpm build`。运行阶段只复制 `server/dist/index.mjs`（打包文件已包含全部依赖）、`web/dist-hosted` 和 `skills`。以非 root 用户 `node` 运行，设置 `COCRAFT_MODE=hosted` 和 `COCRAFT_DATA_DIR=/data`，开放 4318 端口，`HEALTHCHECK` 访问 `/api/health`。
- **docker-compose.yml**：
  - `app` 服务：端口映射 `${PORT:-4318}:4318`，读取 `env_file: .env`，挂载 `./data:/data`，`restart: unless-stopped`，`TZ=Asia/Shanghai`。
  - `litellm` 服务：放在 profile `litellm` 下，镜像沿用 README 固定的 `ghcr.io/berriai/litellm:v1.108.20`，挂载 `gateway/litellm.yaml`，**不对外开放端口**，只在内部网络中访问。已有网关的管理员可以不启用这个 profile。
- **`.env.example`**：列出所有变量，并附上中文注释。
- **`docs/DEPLOY.md`** 写清以下步骤：
  1. 安装 Docker。
  2. 复制 `.env`，用 `openssl rand -base64 48` 生成 SECRET。
  3. 填写 `COCRAFT_ORIGINS=http://服务器IP:4318`。
  4. 运行 `docker compose --profile litellm up -d`。
  5. 用 `docker compose logs app` 查看设置码，打开 `/setup` 创建管理员。
  6. 在防火墙放行端口。
  7. 备份。
  8. 升级。

  另外要写：HTTP 明文的风险说明；以后加 HTTPS 的方法（Caddy 反向代理示例）；不用 Docker 时的启动方式（`pnpm build` 之后用 node 启动，附 systemd unit 示例）。
- **管理命令**：
  - `node server/dist/index.mjs admin reset-password <昵称>`：生成并打印一个新的随机密码，同时注销该用户的所有会话。
  - `admin backup <文件>`：用 `VACUUM INTO` 做一次在线备份。
  - 用 Docker 时运行 `docker compose exec app node index.mjs admin …`，具体路径以 Dockerfile 为准。

## 10. 测试计划

### 后端测试

使用 `node:test`，起真实的 HTTP 服务、假的 LiteLLM 上游和临时数据目录：

1. **首次设置**：设置码错误返回 403；设置码正确时创建管理员；再次设置返回 409。
2. **登录与退出**：密码错误返回 401 `bad_credentials`；超过次数返回 429。
3. **来源校验**：缺少 Origin 返回 403；Origin 来自其他站点返回 403。
4. **房间与邀请**：
   - 创建房间；生成编辑邀请和只读邀请；查看邀请信息。
   - 通过邀请注册：昵称已被占用返回 409；保留字返回 400。
   - 已有账号通过邀请加入。
   - 过期、已撤销的邀请被拒绝；房间满员被拒绝。
5. **多人并发**：三个用户各发 20 条消息（用 `Promise.all`）。seq 唯一且连续；三个 SSE 客户端收到的顺序完全相同；用 Last-Event-ID 重连能补齐；用同一个 clientId 重复提交，返回同一条消息。
6. **只读成员**：发消息返回 403，可以正常查看。
7. **AI**：
   - 完整流程为提问 → 用户消息和 AI 消息（streaming）→ `reasoning` 和 `delta` → done。假上游覆盖两种思考字段，所有订阅者最终看到的正文和思考一致。已保存的思考不会进入下一轮上下文。
   - 有回复在生成时再次提问，返回 409。
   - 其他编辑停止回复时返回 403。提问人和房主能停止回复，状态为 stopped，保留已生成的正文和思考。
   - 上游返回 401 时，状态为 failed，`error_code` 为 `gateway_error`，退还尚未收到任何片段的额度。只收到思考并正常结束时，错误码为 `empty_reply`，保留思考及扣费。
   - 生成中途重连，能收到包含当前正文和思考的 `snapshot`。
   - 自动技能正文总长为 6,000 个字符时，模型只收到一次请求，提示词包含技能名称、说明和全文。超过上限时，覆盖工具调用和模型直接回答两种流程。
8. **额度**：额度设为 2 时，第三次提问返回 429 `quota_exceeded`。
9. **用户网关**：http 地址被拒绝；`https://127.0.0.1` 被拒绝（用 lookup 的单元测试覆盖）；`GET /api/me` 的响应里不包含密钥；改了地址但没有填密钥，返回 400 `gateway_key_required`。
10. **移除成员**：被移除者的 SSE 收到 revoked 并断开；之后 GET 和 POST 都返回 403；已撤销的邀请不能再加入。
11. **重启**：streaming 状态的消息变为 failed `interrupted`，其余数据保留。
12. **静态文件**：`/rooms/x` 回退到 index.html；带哈希的资源有长期缓存头；HTML 带有 CSP。
13. **local 模式**：原有的 foundation 测试不做任何修改，照常通过。

### 前端检查

- `pnpm build` 通过，包括类型检查和两份构建。
- 手动检查清单见 ui/README.md 第 9 节。

## 11. 分工

| 角色 | 负责内容 | 工作方式 |
| --- | --- | --- |
| 后端（GPT-6.2 Sol） | 第 2、4–10 节，以及 api.md | 独立 worktree，完成后提交 |
| 前端（Gemini 4 Neon） | 第 3 节、api.md、ui/README.md | 独立 worktree，完成后提交 |
| Opus | 设计、合并两边代码、联调、验收、推送 | 在 `feat/h5-rooms` 分支上进行 |

合并之后的联调：用 `pnpm dev:hosted` 启动完整服务（接假网关），用三个浏览器会话把第 1 节的验收标准逐条走一遍。
