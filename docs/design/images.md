# CoCraft 房间消息 · 图片

> 设计：Opus 5.5　后端：GPT-6.2 Sol　前端：Gemini 4 Neon（在 UI v2 合并之后做）
> 基于 [h5-rooms.md](h5-rooms.md) 和 [api.md](api.md) 扩展，不改变已有接口的语义。

## 1. 目标

- 成员可以在房间里发送图片。可以只发图片，也可以图文一起发；一条消息最多 9 张。
- 手机上可以从相册选择或直接拍照；电脑上可以选择文件、粘贴或拖放。
- 所有人实时看到图片，可以点开看大图。被移出房间的人立即看不到这个房间的图片。
- 存储支持两种方式：本地磁盘（默认），或者 S3 兼容存储（用户服务器上的 MinIO）。

本期不做：视频、文件、AI 生成图片、作品里的图片块（放到 C 阶段之后）。

## 2. 存储

模块 `hosted/storage.mjs`，接口如下：

```js
put(key, bytes, mediaType) → void
get(key) → { stream, size, mediaType }   // 找不到时抛出 not_found
delete(key) → void
```

两种驱动，用 `WE_FAMILY_STORAGE` 切换：

| 驱动 | 存在哪里 | 说明 |
| --- | --- | --- |
| `local`（默认） | `$WE_FAMILY_DATA_DIR/files/<key 的前两位>/<key>` | 写入时先写临时文件再改名；文件权限 600 |
| `s3` | S3 兼容存储，例如 MinIO | 只需要 PutObject、GetObject、DeleteObject、HeadBucket 四个操作。**用 `node:crypto` 手写 AWS SigV4 签名**（约 150 行，带测试），不引入 aws-sdk |

s3 驱动的配置：

| 环境变量 | 示例 | 说明 |
| --- | --- | --- |
| `WE_FAMILY_S3_ENDPOINT` | `http://127.0.0.1:9000` | 允许 http，因为是服务器内网 |
| `WE_FAMILY_S3_BUCKET` | `cocraft` | |
| `WE_FAMILY_S3_ACCESS_KEY` | | |
| `WE_FAMILY_S3_SECRET_KEY` | | |
| `WE_FAMILY_S3_REGION` | `us-east-1` | 默认值 |

- 使用 path-style 地址（`/<bucket>/<key>`）。
- 启动时调用 HeadBucket 检查连通性和权限；失败就拒绝启动，并给出中文原因。
- **浏览器永远不直接访问存储**：不使用预签名 URL，所有读取都经过 CoCraft 的权限检查后再转发。
- 对象的 key 为 `rooms/<roomId>/<fileId>`。key 是服务端生成的，不能包含用户输入的任何内容。

## 3. 数据

迁移到 user_version 3：

```sql
files(
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
  uploader_id TEXT NOT NULL REFERENCES users(id),
  storage_key TEXT NOT NULL, media_type TEXT NOT NULL,
  size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  message_id TEXT REFERENCES messages(id),   -- 为 null 表示上传了但还没发出去
  created_at TEXT NOT NULL
);
-- messages 表增加一列：
attachments TEXT NOT NULL DEFAULT '[]'       -- JSON：file id 列表，按顺序排列
```

## 4. 上传与发送

**上传**：`POST /api/rooms/:id/uploads`

- 请求体是图片的原始字节，`Content-Type` 是图片类型。只有能发言的成员（房主、编辑）可以上传。
- 允许的类型：`image/jpeg`、`image/png`、`image/webp`、`image/gif`。单张最大 `WE_FAMILY_UPLOAD_MAX_BYTES`，默认 10 MiB。
- 服务端按文件头识别真实类型，必须和声明的类型一致（沿用 local 模式的 detectMediaType 做法）。
- **从文件头解析宽高**：PNG 读 IHDR；JPEG 读 SOF0、SOF2 等帧头；WebP 读 VP8、VP8L 或 VP8X；GIF 读逻辑屏幕描述符。解析失败就拒绝上传。宽高都不超过 16,384。
- **去掉隐私元数据**，防止手机照片带着 GPS 位置被分享出去：
  - JPEG：删除 APP1（Exif、XMP）、APP13 段和注释段（COM）。
  - PNG：删除 eXIf、tEXt、iTXt、zTXt 块。
  - WebP：删除 EXIF、XMP 块，同时修正 VP8X 头里的标志位和 RIFF 长度。
  - GIF：不处理。

  前端也会在上传前重新编码一遍，见第 6 节；服务端这一步是兜底。
- 限流：每人每天最多 200 张；每人同时最多 20 张"已上传、还没发出"的图片。
- 成功时返回 201 `{ file: FileRef }`。

**发送**：`POST /api/rooms/:id/messages` 增加参数 `attachments: string[]`。

- 最多 9 个 file id；这些文件必须是**本人在本房间上传、并且还没发出去**的。
- 有附件时，正文可以为空。
- 在事务里把这些文件的 `message_id` 设为这条消息。
- 幂等规则不变：重复提交同一个 clientId，返回原来那条消息。

**清理**：每小时执行一次，删除上传超过 24 小时仍然没有发出的文件，包括存储里的对象和数据库里的记录。

## 5. 读取与权限

**读取**：`GET /api/files/:id`

1. 必须是这个文件所在房间的**当前**成员。另外，文件必须已经发出去，或者上传者是自己。不满足时返回 403 或 404。
2. 响应头：
   - `Content-Type`：取数据库里记录的类型。
   - `Cache-Control: private, max-age=31536000, immutable`：文件内容永远不会变。
   - `ETag`：取 sha256。
   - `X-Content-Type-Options: nosniff`。
   - `Content-Disposition: inline`。
3. 支持 `If-None-Match`，命中时返回 304。
4. 用流式转发，不要把整个文件读进内存。

**DTO 变化**：

- `Message` 增加字段 `attachments: FileRef[]`，没有附件时为空数组。
- `FileRef` 的结构：

```ts
type FileRef = {
  id: string; mediaType: string; size: number; width: number; height: number;
  url: string;   // "/api/files/<id>"
};
```

- 房间列表的摘要：只有图片、没有文字时，显示「[图片]」或「[3 张图片]」。

## 6. 前端要点（Gemini 在 UI v2 合并后实现）

- **选图**：输入区加一个「图片」按钮，背后是 `<input type="file" accept="image/*" multiple>`，iOS 和安卓都会提供"拍照"和"相册"两个选项。电脑上还支持粘贴和拖放。
- **压缩**：上传前用 canvas 重新编码。长边最多 2048px；输出 JPEG，质量 0.85；PNG 和带透明的 WebP 保持原格式；GIF 原样上传，不压缩。重新编码会自动去掉元数据，并按浏览器的方向信息把图片转正。
- **待发送区**：选中的图片以缩略图显示在输入框上方，每张可以删除，并显示上传进度。全部上传成功后才能发送；某一张失败，可以单独重试。
- **展示**：
  - 只有 1 张时，按原始比例显示，最大宽度 240px、最大高度 320px。
  - 多张时，用 3 列网格，每张都是正方形，按中心裁切。
  - 加载前用宽高比占位，避免图片加载后页面跳动。
  - 图片用 `loading="lazy"`。
- **大图**：点开后全屏显示，可以左右切换，点空白处关闭。微信里提示「长按图片保存」。
- 视觉风格沿用 v2：图片像照片一样贴在纸上（白边，四角有胶带，略微倾斜）。

## 7. AI 与图片

- 用户的默认模型不一定能看图（deepseek-v4.1-flash 不能）。
- 增加配置 `WE_FAMILY_DEFAULT_VISION`，默认 `0`。
  - 为 0 时：组装 AI 上下文时，用文字占位代替图片，例如"小林：[发了 2 张图片] 这是场地"。
  - 为 1 时：把最近 3 条消息里的图片（最多 4 张）从存储读出来，以 image part 的形式发给模型。

  用户自己的网关也有同样的开关：在 `/api/me/model` 里增加 `vision: boolean`。

## 8. 测试

- 存储：local 驱动的读写和删除；s3 驱动的签名用 AWS 官方文档的测试向量验证，再用一个假的 S3 服务（node http 实现）跑通读写。
- 上传：类型不一致被拒绝；超过大小限制；宽高解析（四种格式的样例）；JPEG 里的 Exif、PNG 里的 tEXt 确实被删掉了（重新解析确认）。
- 发送：用别人上传的文件、别的房间的文件、已经发出去的文件，都被拒绝；只有图片没有文字可以发送；幂等。
- 读取：成员可以看；非成员返回 403；**被移出后立即返回 403**；未发出的文件只有上传者能看；ETag 和 304。
- 清理任务；房间列表摘要；AI 上下文里的文字占位。
- 之前的测试全部继续通过，Mac 版的 foundation 测试不能改。
