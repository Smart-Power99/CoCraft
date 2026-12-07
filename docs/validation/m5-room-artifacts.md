# M5-08～18 Room Artifact 与版本系统

工作树 `feat/m5-co-building`，基线 `a86fc0a`。本批交付 Hosted Markdown 文件。Room 继续通过既有作品树、候选版本和采用指针管理作品。一个共享版本关联至多一个实际 Artifact，沿用该版本 ID。采用只改指针，每个候选和历史版本都可独立访问。

## 数据与接口

- `server/src/hosted/room-artifacts.mjs` 在 Hosted 启动时幂等创建附加表 `room_artifacts`，记录 Room 作用域、所有者、Run、MIME、存储键、UTF-8 字节数、SHA-256、创建时间、来源及变更摘要。宿主 `user_version` 仍为 10，Harness schema 无需升级。复用本地文件/S3 对象存储和现有依赖。
- 开启 `HARNESS_ENABLED=1` 和 `COCRAFT_HARNESS_ROOM_OPERATIONS=1` 后，Room 创作 Run、直接提交、显式发布工作区草稿、实时编辑发布和经批准的 Room 工具可生成文件。自动总结和旧创作路径延续现有文本版本行为。私人草稿正文在明确发布后才生成 Room 文件，私人 Run 的标识只写入内部元数据。
- `GET /api/rooms/:roomId/works/:versionId` 为有文件的版本附加 `artifact`、`parentVersionId`、`baseVersionId` 和行数 `changeSummary`。当前单父版本的 parent 和 base 都来自既有的基线关系。作者继续由版本记录提供，`artifact.ownerId` 是提交主体。旧版本继续以原接口访问。
- `GET /api/rooms/:roomId/works/:versionId/download` 在访问存储前和发出附件前检查 Room 成员身份。存储键通过服务端查找。客户端下载带 `Content-Disposition: attachment` 和 `Cache-Control: no-store`，服务端核对长度和 SHA-256。对象损坏、丢失或存储故障返回 `503 artifact_unavailable`。旧版本详情继续返回原 Markdown，独立下载请求返回 `404`。
- AI 文件先写存储，再提交 Run 终态。Room 标记版本完成和插入 Artifact 引用使用同一 SQLite 事务。Run 完成后若进程中断，重启从同一 Run 的持久化正文恢复元数据和版本。人工发布先写存储，在事务里重验权限、幂等键和适用的采用目标，再同时写版本和 Artifact。AI 写入失败为 `storage_busy`，人工写入失败为 `artifact_unavailable`。
- 存储键包含服务端计算出的请求标识和校验和。重复写只有相同字节可以落到同一键。SQLite 仍保有有界 Markdown 正文供既有详情、预览和上下文读取。Room 事件沿用现有消息引用，独立文件字节和存储键留在存储层。

## 升级与回退

升级前一起备份 `hosted.sqlite` 和文件目录或 S3 对象。数据库启动时附加 `room_artifacts`，历史版本无需搬运。关闭 `COCRAFT_HARNESS_ROOM_OPERATIONS` 会停止新文件写入，已发布文件继续经过成员鉴权读取。也已验证同时关闭 `HARNESS_ENABLED` 后保留文件、历史正文与采用状态。

对象先写、数据库后提交。存储成功后如事务冲突、撤权或 Run 取消，可能留下无引用对象，无法通过下载接口访问。本批未启用对象回收。旧版本、共享版本引用、运行中的提交和其备份不应由同一通用过期策略删除。

## M5-11～18 实现

- M5-11 的 `read_artifact`、`create_artifact_draft` 与 `revise_artifact` 复用既有固定授权范围、持久审批和 Room 作品领域服务。工具创建候选时绑定版本基线与采用 head，审批恢复保留版本白名单，重复请求由工具调用和发布幂等键共同防重。
- M5-12 将 Artifact 关联消息写为 `artifact.created` 或 `artifact.updated`，引用版本、作品根、来源消息和适用 Run。事件经现有房间事件总线推送。操作列表过滤 Artifact 通知，数据库继续只接受既有 `operation` 和 `notes` purpose。
- M5-13 作品面板提供安全预览、受控下载、复制 Markdown、继续改版、切换版本及重命名。重命名是追加的 `work.renamed` Room 事件，保存作品根的标题元数据，影响该作品所有版本的展示，不覆盖任何历史正文或文件。成员写权限和幂等 `clientId` 由服务端校验。
- M5-14 每次修改仍固定提交时的 `baseId`，并行改版形成各自候选。M5-56 采用 CAS 校验当前 head 和陈旧基线，冲突不会丢弃候选。
- M5-15 回退采用版会追加新的 `work.adopted` 指针事件并记录前一采用版本。Run Checkpoint 恢复仍只恢复 Run 执行状态，不反向撤销已提交的 Room 业务事件。
- M5-16 Markdown 由 ReactMarkdown 跳过原始 HTML 并禁用图片直出。HTML 预览清除脚本、导航和嵌入标签，在无权限 iframe 与限制网络的 CSP 中显示。下载只通过鉴权资源路由发附件。
- M5-17 分享只存随机 token 哈希，每个版本保持一个有效链接。重复创建轮换链接，写成员可撤销。匿名路由读取前后重新验证 token，下载对象仍核对长度与摘要。
- M5-18 延用文本差异、图片/HTML 并排预览、版本历史和按账号及 Room 隔离的浏览器收藏。

## 验收证据

- `node --test server/test/hosted-m5-artifacts.test.mjs server/test/hosted-m5-creation-runtime.test.mjs server/test/hosted-m3-reads.test.mjs server/test/hosted-m3-room-tools.test.mjs`：12/12 通过。使用临时 SQLite、本机 Hosted HTTP、模拟网关和存储。覆盖旧库附加表、Unicode 字节与校验、固定基线、候选与采用、匿名下载及分享轮换撤销、跨房间拒绝、成员撤权、工具审批与 Artifact 事件、存储失败和两个崩溃恢复点。
- `pnpm test`：542/542 通过。`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 与外层 `make audit` 均通过。构建保留已有分包体积提示，外层审计有 4 条既有警告。
- `COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-artifact-ui`：52 项、46 张截图通过。浏览器检查 320px 的改名表单、复制内容（Clipboard API 由测试替身接收并核对原文）、匿名公开下载与即时撤销、HTML 脚本和外链过滤、iframe sandbox/CSP、文本 diff、收藏、HTML 与图片并排版本预览，以及既有 M2～M5 房间工作流。
- 作品分享和下载的 HTTP 权限与撤权另由 `hosted-m5-artifacts.test.mjs` 使用无 Cookie 请求覆盖。浏览器公开链接读取使用 `credentials: omit`。

Room R2/R3 独立验收。M5-19～25 的真实图片生成与编辑仍未完成，本轮图片并排对比使用受控的 HTTPS 图片引用，不代表模型生图验收。

## 主干集成复验（2026-12-07）

- 在包含 Room R1 私人工作区与独立设置路由的 `51715e5` 上复跑。`pnpm test` 通过 543/543，Web 与 Harness 类型检查、`pnpm build` 和 `node --test scripts/test-room-lab.mjs` 通过。
- 使用上文相同的 Chrome 开启态命令通过 53 项、47 张截图。新增 320px 的交叉验收，从采用版带入私人草稿，保存并刷新恢复，再贡献为沿用原基线的候选，原采用版仍在舞台。用 `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs` 复验旧入口 14 项通过。
