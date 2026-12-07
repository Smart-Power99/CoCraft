# CoCraft hosted API 契约 v1

前端和后端都以这份文档为准。要改动接口，先改这份文档。背景说明见 [h5-rooms.md](h5-rooms.md)。

## 1. 约定

- 所有接口都在 `/api` 下。上传请求和图片读取响应使用原始图片字节，其他请求和响应使用 UTF-8 JSON。时间使用 ISO 8601 格式的 UTC 字符串，ID 是 UUID 字符串。
- 鉴权靠 HttpOnly cookie `cocraft_session`。前端用 `fetch` 发请求即可，同源请求会自动带上 cookie。
- **写请求**（POST/PUT/PATCH/DELETE）都要通过 `Origin` 校验。图片上传使用对应的图片 `Content-Type`，其他写请求使用 `application/json`，没有参数时传 `{}`。
- 请求成功时返回 2xx。204 没有响应体。
- 请求失败时，返回 HTTP 状态码和下面的结构：

```json
{ "error": { "code": "quota_exceeded", "message": "今日默认模型额度已用完（30/30）" } }
```

前端默认直接显示 `message`。下表中标注 ★ 的错误码，前端要做专门的处理。

### 错误码

| code | 状态码 | 含义 |
| --- | --- | --- |
| `unauthenticated` ★ | 401 | 未登录或会话已过期，跳转到登录页，登录后回到原页面 |
| `forbidden` | 403 | 当前角色不允许这个操作 |
| `not_member` ★ | 403 | 已不是房间成员（被移出或已离开），显示"已不在房间"的拦截页 |
| `not_found` ★ | 404 | 资源不存在；房间不存在时也显示拦截页 |
| `invalid_input` | 400 | 参数校验没通过，message 会说明是哪一项 |
| `upload_too_large` | 413 | 图片体积超过上传上限 |
| `unsupported_media_type` | 415 | 图片格式不受支持，或与声明的类型不一致 |
| `bad_origin` | 403 | 请求来源无效 |
| `rate_limited` | 429 | 操作太频繁 |
| `setup_done` | 409 | 已经完成首次设置，前端跳转到登录页 |
| `setup_code_invalid` | 403 | 设置码不对 |
| `nickname_taken` | 409 | 昵称已被占用 |
| `nickname_reserved` | 400 | 这个昵称不能使用 |
| `bad_credentials` | 401 | 昵称或密码不对（两种情况返回相同的提示） |
| `password_incorrect` | 403 | 修改密码时，当前密码不对 |
| `invite_invalid` ★ | 404 | 邀请链接无效 |
| `invite_expired` ★ | 410 | 邀请链接已过期 |
| `invite_revoked` ★ | 410 | 邀请链接已被撤销 |
| `room_full` ★ | 409 | 房间人数已满 |
| `ai_busy` ★ | 409 | 房间进行中的 AI 回复达到上限，错误信息含当前数量 |
| `ai_capacity` | 503 | 全站 AI 任务已满，稍后再试 |
| `model_not_configured` ★ | 422 | 选了自己的网关，但地址或模型没有填完整 |
| `default_model_unavailable` ★ | 422 | 管理员还没有配置默认模型 |
| `quota_exceeded` ★ | 429 | 今天的个人额度用完了 |
| `quota_exceeded_global` ★ | 429 | 全站今天的总额度用完了 |
| `user_gateway_disabled` | 403 | 管理员关闭了自定义网关 |
| `gateway_url_invalid` | 400 | 网关地址必须是 https 公网地址 |
| `gateway_key_required` | 400 | 换了网关地址，需要重新填写密钥 |
| `gateway_unreachable` | 502 | 无法读取网关的模型列表 |
| `not_streaming` | 409 | 这条回复已经结束 |
| `cannot_retry` | 409 | 这条回复不能重试 |
| `conflict` | 409 | 请求撤回的 AI 总结版本已无法撤回 |
| `owner_cannot_leave` | 409 | 房主不能离开房间 |
| `internal_error` | 500 | 服务暂时无法处理请求 |

### 字段限制

| 字段 | 限制 |
| --- | --- |
| 昵称 | 1–20 个字符，去掉首尾空格并做 NFKC 规范化后计算；不能包含控制字符和 `@` |
| 密码 | 8–128 个字符 |
| 房间名 | 1–40 个字符 |
| 消息正文 | 去掉首尾空格后最多 4000 个字符，无附件时至少 1 个字符 |
| `clientId` | 8–64 个字符，只能包含 `[A-Za-z0-9_-]` |
| `attachments` | 最多 9 个互异的文件 ID，数组顺序为显示顺序 |

## 2. 数据结构（TypeScript）

```ts
type Role = "owner" | "editor" | "viewer";          // 界面显示：房主 / 编辑 / 只读
type UserRef = { id: string; name: string };

type FileRef = {
  id: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  size: number;                            // 清理元数据后的字节数
  width: number; height: number;          // 像素
  url: string;                             // "/api/files/<id>"，同源访问
};

type Me = {
  id: string; name: string; isAdmin: boolean;
  model: {
    source: "default" | "own";
    defaultAvailable: boolean;          // 管理员是否已配置默认模型
    vision: boolean;                    // 当前选用的模型是否启用图片
    userGatewayAllowed: boolean;        // 是否允许填写自己的网关
    own: { baseURL: string; chatModel: string; hasApiKey: boolean; vision: boolean } | null;
    quota: { used: number; limit: number; resetsAt: string };  // 今天的默认模型用量
  };
};

type Skill = { slug: string; name: string; description: string };

type RoomSummary = {
  id: string; name: string; role: Role; memberCount: number;
  lastMessage: {
    kind: "user" | "ai" | "system";
    authorName: string | null;          // ai 消息为 "AI"；system 消息为 null
    preview: string;                    // 最多 80 个字符，无正文时图片摘要为 "[图片]" 或 "[3 张图片]"
    createdAt: string;
  } | null;
  updatedAt: string;
  unread: boolean;                      // 有别人发的、自己还没读到的 user 或 ai 消息
};

type Member = { id: string; name: string; role: Role; joinedAt: string };

type RoomAuto = {
  enabled: boolean;
  status: "idle" | "pending" | "working" | "limit" | "unavailable";
  phase: "waiting" | "reading" | "thinking" | "writing" | null;
  messageIds: string[];                  // 本轮待总结消息，按 seq 升序
  likely: boolean;                       // 本轮消息中有可能是安排的内容
  startedAt: string | null;              // 开始处理本轮的时间
  workId: string | null;                 // 本轮基于的采用版 id
};

type SystemEvent =
  | "room.created" | "room.renamed" | "room.ai_concurrency_changed"
  | "member.joined" | "member.left" | "member.removed" | "member.role_changed"
  | "notes.confirmed" | "notes.unconfirmed"
  | "work.submitted" | "work.adopted" | "work.unadopted" | "work.exported" | "work.auto" | "work.auto.undone";

type Message = {
  id: string; roomId: string;
  seq: number;                          // 创建顺序，按它排序
  rev: number;                          // 最后一次变化的顺序号
  kind: "user" | "ai" | "system";
  text: string;                         // ai 消息生成中时，是目前已有的文本；system 消息是服务端拼好的中文，例如"阿周 加入了房间"
  attachments: FileRef[];               // 按发送顺序，无附件时为 []
  reasoning: string;                    // AI 思考内容，最多 32,000 个字符，按 Unicode 码点计。其他消息为 ""
  reasoningMs: number | null;           // 从首段思考到首段正文的整数毫秒数。缺少首段思考或正文时为 null
  createdAt: string; updatedAt: string;
  author: UserRef | null;               // user：发言人；ai：提问人；system：触发人（可能为 null）
  clientId: string | null;              // 仅 user 消息
  askAi: boolean;                       // 仅 user 消息：是否点名 AI
  skill: string | null;                 // "auto" | 技能 slug | null
  replyTo: string | null;               // 触发消息或系统事件关联的消息 id
  status: "streaming" | "done" | "stopped" | "failed" | null;   // 仅 ai 消息
  error: { code: string; message: string } | null;            // 仅失败的 ai 消息
  stoppedBy: UserRef | null;            // 仅被停止的 ai 消息
  event: SystemEvent | null;            // 仅 system 消息
  data: Record<string, unknown> | null;
  purpose?: "notes" | "operation";      // 房间笔记和作品相关消息
};

type WorkVersion = {
  id: string; createdAt: string; author: string; origin: "manual" | "auto"; adopted: boolean;
};

type StageWork = WorkVersion & {
  rootId: string; title: string;
  preview: string;                       // 去掉首个标题后的摘要，最多 2400 个字符
  text?: string;                         // 已采用时提供完整 Markdown
  adoptedAt: string | null; adoptedBy: string | null;
  versionCount: number;                  // 同根已完成版本总数
};

type StageSnapshot = { works: StageWork[]; pending: { id: string; title: string; author: string }[] };

type RoomWork = WorkVersion & {
  title: string; text: string; baseId: string | null;
  versions: WorkVersion[];               // 同根最新 50 版，按创建顺序从新到旧排列
  autoUndo: boolean;                     // 当前采用的版本由 AI 总结生成时为 true
};

type AiStatus = "streaming" | "done" | "stopped" | "failed";

type RoomNotes = {
  latest: { status: AiStatus; error: string | null } | null;
  note: { text: string; sources: { id: string; author: string; text: string }[] } | null;
  confirmed: { id: string; text: string; work: boolean; confirmedBy: string; confirmedAt: string }[];
};

type RoomOperation = {
  id: string; createdAt: string;
  kind: "generate" | "revise" | "submit" | "adopt" | "unadopt" | "auto" | "undo" | "export";
  status: AiStatus; text: string; author: string; error: string | null;
  sourceId: string | null; baseId: string | null; resultId: string | null;
};

type Invite = {
  id: string; role: "editor" | "viewer";
  path: string;                         // "/invite/<token>"，前端用 location.origin 拼出完整链接
  createdBy: UserRef; createdAt: string; expiresAt: string; uses: number;
};

type InvitePreview = {
  status: "valid" | "expired" | "revoked" | "full";
  room: { name: string; memberCount: number };
  inviter: string;                      // 邀请人昵称
  role: "editor" | "viewer";
  expiresAt: string;
  alreadyMember: boolean;               // 已登录且已经是成员时为 true
  roomId: string | null;                // 只有 alreadyMember 为 true 时才有值
};
```

system 消息的 `data` 字段：

| event | data |
| --- | --- |
| `room.created` | `{ by }` |
| `room.renamed` | `{ by, name }` |
| `room.ai_concurrency_changed` | `{ by, aiConcurrency }` |
| `member.joined` | `{ user, invitedBy, role }` |
| `member.left` | `{ user }` |
| `member.removed` | `{ user, by }` |
| `member.role_changed` | `{ user, by, role }` |
| `work.auto` | `{ sourceMessages: string[], previousAdoptedId: string \| null, title: string, summary: string }` |
| `work.auto.undone` | `null` |

其中 `by`、`user` 和 `invitedBy` 都是 UserRef；`invitedBy` 可以为 null。

## 3. 接口

### 健康检查与首次设置

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/health` | — | `{ ok: true }`，不需要登录 |
| `GET /api/setup` | — | `{ needsSetup: boolean }`，不需要登录 |
| `POST /api/setup` | `{ code, nickname, password }` | 201 `{ me }`，同时设置会话 cookie |

### 会话与个人

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/session` | `{ nickname, password }` | `{ me }`，同时设置会话 cookie |
| `DELETE /api/session` | `{}` | 204，清除 cookie |
| `GET /api/me` | — | `{ me }`；未登录时返回 401 |
| `PATCH /api/me` | `{ nickname }` | `{ me }`（新昵称也是新的登录名） |
| `PUT /api/me/password` | `{ currentPassword, newPassword }` | 204；该用户的其他会话全部失效 |
| `PUT /api/me/model` | `{ source: "default" }`，或者 `{ source: "own", baseURL, chatModel, apiKey?, vision?: boolean }` | `{ me }`。`apiKey` 不传表示保留原密钥，传 `""` 表示清除 |
| `POST /api/me/model/check` | `{ baseURL, apiKey? }` | `{ models: string[] }`。不传 apiKey 并且地址和已保存的相同时，使用已保存的密钥 |
| `GET /api/skills` | — | `{ skills: Skill[] }` |

登录、邀请注册和首次设置共用限流计数。已有个人网关密钥时，修改地址须提供 `apiKey`，可显式传 `""` 清空密钥。

新建个人模型设置时，`vision` 默认关闭。地址和模型均相同时，省略 `vision` 会保留原设置。切换到默认模型时，已保存的个人设置仍可从 `me.model.own` 读取。

### 房间

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/rooms` | — | `{ rooms: RoomSummary[] }`，按 updatedAt 从新到旧排列 |
| `POST /api/rooms` | `{ name }` | 201 `{ room: RoomSummary }`；创建者成为房主，并写入一条 `room.created` 消息 |
| `GET /api/rooms/:id` | — | `{ room: { id, name, ownerId, createdAt }, role, members: Member[], messages: Message[], hasMore, rev, aiConcurrency, aiConcurrencyMax, auto?: RoomAuto }`。messages 是最近 50 条，按 seq 从旧到新排列。正在生成的 AI 消息带有内存中的正文、思考和已确定的 `reasoningMs`。`rev` 是房间当前的计数器。`auto` 仅在群聊房间返回 |
| `PATCH /api/rooms/:id` | `{ name?, aiConcurrency? }`，至少提供一项 | `{ room: { id, name, ownerId, createdAt } }`。设置 `aiConcurrency` 时，响应也包含 `aiConcurrency` 和 `aiConcurrencyMax`。只有房主可以操作 |
| `GET /api/rooms/:id/messages?before=<seq>&limit=<1..100>` | — | `{ messages: Message[], hasMore }`，按 seq 从旧到新排列。limit 默认 50。正在生成的消息与房间详情一样返回当前内容 |
| `POST /api/rooms/:id/messages` | `{ clientId, text?: string, attachments?: string[], askAi?: boolean, skill?: string }` | 201 `{ message, aiMessage: Message \| null }`。skill 只在 askAi 为 true 时有效，默认是 `"auto"`。**同一用户在同一房间重复提交相同的 clientId 时**，返回 200 和已有的那条消息，`aiMessage` 为 null |
| `POST /api/rooms/:id/read` | `{ seq }` | 204，把已读位置推进到 seq |
| `POST /api/rooms/:id/ai/:messageId/stop` | `{}` | 202 `{}`，最终结果通过 SSE 推送 |
| `POST /api/rooms/:id/ai/:messageId/retry` | `{}` | 201 `{ aiMessage }` |
| `PUT /api/rooms/:id/auto` | `{ enabled: boolean }` | 200 `RoomAuto`。仅房主可以操作，同时广播 `auto` |
| `POST /api/rooms/:id/auto/undo` | `{ versionId }` | 204。房主可撤回仍处于采用状态的自动版本，恢复上一采用版。当前采用版已变化时返回 409 `conflict` |

主动停止时，`status` 为 `stopped`，已生成的正文和思考都会保留。如果停止时仍处于思考阶段，`text` 为空，`reasoningMs` 为 `null`。模型正常结束但始终没有正文时，`status` 为 `failed`，错误码为 `empty_reply`，思考内容保留。

主动停止计入默认模型额度。失败（包括服务重启中断）时，思考和文本片段都未收到才退还原扣费日期的额度。重试使用操作者的模型设置和额度，新消息沿用原提问人、`replyTo` 和技能。

`skill: "auto"` 时，技能正文总长不超过 6,000 个字符会将所有技能的名称、说明和正文放入同一次模型请求。总长超过上限时，模型可先调用 `load_skill` 读取选中的技能，再生成回复。

群聊房间默认允许 3 条 AI 回复同时进行，部署上限 `COCRAFT_ROOM_AI_CONCURRENCY_MAX` 默认是 8。`aiConcurrency` 返回当前生效的并发数，个人对话的并发数和上限均为 1。房主可在群聊房间设置 1 到部署上限之间的整数，越界返回 400 `invalid_input`。设置发生变化时，服务端发送带修订号的 `room.ai_concurrency_changed` 系统消息。

群聊回复、作品生成和改版、聊天笔记共享房间与全站回复名额。全站上限 `COCRAFT_AI_CONCURRENCY` 默认是 16。房间或全站满额时，新任务分别返回 409 `ai_busy` 或 503 `ai_capacity`。下调房间并发数时，进行中的任务继续运行。每条回复按自己的消息 ID 推送增量、快照和结束状态，停止操作也使用该 ID。个人对话可以在生成期间切换到已完成的回复分支。

### 房间笔记与作品

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/rooms/:id/notes` | — | `RoomNotes`。已确认记录的 `confirmedBy` 为操作者昵称，`confirmedAt` 为 ISO 时间。已采用作品以标题列出 |
| `POST /api/rooms/:id/notes` | `{ clientId }` | 202 `{}`，更新聊天笔记。重复提交返回 200 |
| `POST /api/rooms/:id/confirmations` | `{ messageId }` | 204。确认成员消息，房主和编辑可操作 |
| `POST /api/rooms/:id/confirmations` | `{ messageId, expectedHeadVersionId, clientId, replaceStale? }` | 204。房主采用已完成的作品版本。`expectedHeadVersionId` 是读取作品时看到的 `headId`，无采用版时传 `null`。共同版本已变更返回 409 `head_changed`。候选基于旧版本时，经确认后传 `replaceStale: true`。相同请求可用同一 `clientId` 重试 |
| `DELETE /api/rooms/:id/confirmations/:messageId` | `{}` | 204。房主和编辑可取消消息确认，房主可取消作品采用。记录已不存在时也返回 204 |
| `GET /api/rooms/:id/operations` | — | `{ operations: RoomOperation[] }`，最近 100 条，按创建顺序从新到旧排列 |
| `GET /api/rooms/:id/stage` | — | `StageSnapshot`。采用版提供完整 `text`、采用人昵称和采用时间，作品卡片最多 12 张 |
| `GET /api/rooms/:id/works/:versionId` | — | `RoomWork`，包含全文、版本历史和当前版本的撤回状态 |
| `POST /api/rooms/:id/export` | `{}` | `{ content: string }`，导出当前有效的确认事项和采用版 Markdown。房间成员均可导出，确认列表为空时返回 400 `invalid_input` |

取消确认会广播 `notes.unconfirmed`，其 `purpose` 为 `notes`。取消采用会广播 `work.unadopted`，其 `purpose` 为 `operation`。两个事件均沿用 SSE 的 `message` 帧，`replyTo` 指向被取消确认或采用的消息。取消采用后，作品的所有历史版本保留，作品进入待采用状态。

操作记录中，`work.unadopted`、`work.auto`、`work.auto.undone` 分别对应 `unadopt`、`auto`、`undo`，`resultId` 指向相关版本。AI 总结在操作记录中以 `work.auto` 事件呈现。

舞台先展示采用版，再展示待采用版，两组均按版本创建顺序从新到旧排列。每个作品根展示当前采用版。最新完成版晚于采用版时也展示它，尚未采用的作品展示最新完成版。舞台和作品详情优先使用正文首个一级至三级标题，缺省时用触发消息文字。AI 总结版本的 `origin` 为 `auto`，`author` 为 `CoCraft AI`。

群聊普通消息可触发 AI 总结。总结为采用版写入新版本，首次有可记录的信息时可新建并采用作品。`work.auto` 和 `work.auto.undone` 持久化在聊天时间线。两个事件的 `replyTo` 指向自动版本。自动版本的触发消息带 `data.origin: "auto"`、`sourceMessages`、`summary` 和可选的 `baseId`。 [AI 总结契约](auto-summary.md)

### 图片

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `POST /api/rooms/:id/uploads` | 图片原始字节，`Content-Type` 与图片格式一致 | 201 `{ file: FileRef }`，仅房主和编辑可以上传 |
| `GET /api/files/:id` | 同源会话 cookie，可带 `If-None-Match` | 200 原始图片字节，或 304，响应体为空 |

单张图片默认上限为 10 MiB，宽高各最多 16,384 像素。每人每天最多成功上传 200 张，按服务配置的时区计算。每人在所有房间中同时最多保留 20 张已上传、未发送的图片。超过任一数量上限返回 429 `rate_limited`。未发送的图片超过 24 小时后由后台任务清理。

发消息时，`attachments` 使用上传返回的 `file.id`，可省略或发送空数组。每个文件必须由当前用户上传到本房间，且仍处于未发送状态，否则返回 400 `invalid_input`。有附件时可省略 `text` 或传空字符串。消息和附件绑定同时保存，按同一个 `clientId` 重试时返回原消息及其附件。发送响应、房间详情、分页历史和 SSE 的 `message` 都使用 `FileRef[]`。

AI 上下文用 `[发了 N 张图片]` 标记带图消息。启用视觉后，服务端还会从 AI 上下文最近的 3 条消息中选最多 4 张图片直接发给模型，优先选择较新的消息，保留同一条消息里的附件顺序。

读取时必须是文件所在房间的当前成员。未发送的图片只有上传者可以读取。权限校验先于 ETag 判断。响应包含图片的 `Content-Type`、`Content-Disposition: inline`、`X-Content-Type-Options: nosniff`、带引号的 SHA-256 `ETag` 和 `Cache-Control: private, no-cache`，使浏览器每次复用缓存时都复验成员权限。

### 成员

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `PATCH /api/rooms/:id/members/:userId` | `{ role: "editor" \| "viewer" }` | `{ member }`，只有房主可以操作，不能修改房主自己 |
| `DELETE /api/rooms/:id/members/:userId` | `{}` | 204。房主可以移除别人；非房主传入自己的 id，表示离开房间 |

### 邀请

| 方法和路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/rooms/:id/invites` | — | `{ invites: Invite[] }`，只返回未过期、未撤销的邀请。房主能看到全部；编辑只能看到自己生成的；只读成员返回 403 |
| `POST /api/rooms/:id/invites` | `{ role: "editor" \| "viewer", expiresIn: "1d" \| "7d" \| "30d" }` | 201 `{ invite }` |
| `DELETE /api/rooms/:id/invites/:inviteId` | `{}` | 204，撤销邀请 |
| `GET /api/invites/:token` | — | `{ invite: InvitePreview }`，不需要登录；token 不存在时返回 404 `invite_invalid` |
| `POST /api/invites/:token/accept` | `{}` | `{ roomId }`，需要已登录 |
| `POST /api/invites/:token/register` | `{ nickname, password }` | 201 `{ roomId, me }`，同时设置会话 cookie |

服务器更换加密密钥后，邀请列表略过无法解密的旧链接。已经分享的旧链接仍按原有效期与撤销状态处理。

## 4. 实时事件 `GET /api/rooms/:id/events`（SSE）

- **起点**：优先使用请求头 `Last-Event-ID`（浏览器自动重连时会带上）；没有时使用查询参数 `?after=<rev>`；都没有就从 0 开始。
- **响应头**：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`。
- **鉴权失败或不是成员**：返回普通的 JSON 错误（401/403/404），不会建立事件流。

连接建立后的发送顺序：

1. `retry: 3000`
2. **补发**：rev 大于起点的消息按 rev 顺序逐条发送。每条格式为 `id: <rev>`、`event: message`、`data: <Message JSON>`。如果需要补发的消息超过 500 条，改为只发送一条 `event: reset`，然后断开连接。
3. **快照**：对房间里每条正在生成的 AI 消息发送 `event: snapshot`。`data` 为 `{ id, text, reasoning }`，包含截至当前的正文和思考。事件不带 id 行。
4. **当前总结状态**。群聊房间发送一次 `event: auto`。
5. **实时事件**。

| event | 带 id 行 | data | 含义 |
| --- | --- | --- | --- |
| `message` | 是，值为 rev | Message | 消息新增或变化，客户端按 id 新增或覆盖 |
| `delta` | 否 | `{ id, text }` | 给正在生成的 AI 消息的 `text` **追加**一段正文 |
| `reasoning` | 否 | `{ id, text }` | 给正在生成的 AI 消息的 `reasoning` **追加**一段思考 |
| `snapshot` | 否 | `{ id, text, reasoning }` | **替换**正在生成的 AI 消息当前的正文和思考 |
| `auto` | 否 | `RoomAuto` | AI 总结当前状态。状态、阶段和开关更新时发送，每条普通消息到达时也发送 |
| `auto.preview` | 否 | `{ workId, title, blocks: { id, text, state }[], typingId }` | 补丁预览。块状态为 `same`、`new`、`changed` 或 `removed`，每 150 毫秒最多一帧 |
| `auto.done` | 否 | `{ messageIds, outcome, versionId, title, summary }` | 单轮结果。取值为 `changed`、`no_change`、`failed`、`cancelled`。写入成功时在 `work.auto` 消息之后发送 |
| `revoked` | 否 | `{ reason: "removed" \| "left" }` | 当前用户被移出或已离开房间，服务端随后断开 |
| `reset` | 否 | `{ reason }` | 客户端落后太多，需要重新 GET 房间 |
| 注释 `: ping` | — | — | 每 20 秒发送一次的心跳 |

`delta` 和 `reasoning` 都按 80 毫秒合并推送。生成结束时，`message` 提供完整的正文、思考和 `reasoningMs`。旧版客户端可继续处理已订阅的事件和已使用的字段。

`auto`、`auto.preview` 和 `auto.done` 是即时事件。重连时只发送当前 `auto` 状态。长度预筛跳过的批次直接推进整理位置，随后发送最新 `auto` 状态。

### 客户端处理流程（规范）

1. 调用 `GET /api/rooms/:id`，渲染页面，令 `lastRev = rev`。
2. 建立连接：`new EventSource('/api/rooms/' + id + '/events?after=' + lastRev)`。
3. 收到 `message`：按 id 新增或覆盖消息。如果本地有一条待确认消息的 clientId 与之相同，就用这条消息替换它。然后令 `lastRev = max(lastRev, Number(event.lastEventId))`。
4. 收到 `delta` 或 `reasoning` 时，把 `data.text` 分别追加到生成中消息的 `text` 或 `reasoning`。找不到消息时可忽略增量，重连会发送快照。收到 `snapshot` 时，用 `data.text` 和 `data.reasoning` 覆盖两个字段。
5. 收到 `revoked`：关闭连接，显示"已不在房间"的拦截页。收到 `reset`：关闭连接，回到第 1 步。
6. 断线时：EventSource 会自动重连并带上 Last-Event-ID。如果超过 1.5 秒仍未恢复连接，显示"连接已断开，正在重连…"。如果 `readyState` 变为 CLOSED（服务端返回了非 200），调用 `GET /api/rooms/:id` 判断原因：401 跳转登录页；403 或 404 显示拦截页；其他情况按 1、2、4、8 秒（最长 8 秒）退避，然后带上 `after=lastRev` 重新建立连接。页面从后台切回前台、而连接已经关闭时，立即重连。
7. 离开房间页面时，关闭 EventSource。

## 5. 发送消息（前端规范）

1. 生成 `clientId`。HTTP 下没有 `crypto.randomUUID`，用 `crypto.getRandomValues` 生成 16 个字节，再转成 hex。
2. 先在时间线末尾显示一条"发送中"的本地消息，然后调用 `POST /api/rooms/:id/messages`。
3. 请求成功：用返回的 message 替换本地消息。如果 SSE 已经先送到了同一条消息，就按 clientId 去重。
4. 网络错误：本地消息标记为"发送失败，点按重试"，重试时**使用同一个 clientId**。
5. 前置条件错误（`ai_busy`、`quota_exceeded`、`model_not_configured` 等）：移除本地消息，把文字放回输入框，并在输入区上方显示错误和对应的下一步操作。
