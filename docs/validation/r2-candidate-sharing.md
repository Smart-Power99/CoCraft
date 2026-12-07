# R2-03 分享候选正文与配图

2026-12-07，Hosted 私人工作区在「分享为候选」后展示将要提交的正文。勾选配图并点「确认分享」，房间成员即可在该版本的详情中查看图片。「返回编辑」保留草稿。支持每次最多 9 张已发送到本工作区的图片，初始选择为空。历史图片来自已载入的私人消息，较早的记录可先在私人对话中加载。正文中的链接和网页源码也会出现在确认页。

## 存储与权限

`POST /api/rooms/:roomId/works` 接收可选 `imageIds`。在创建版本的同一事务中，服务端校验图片的上传者、工作区和已发送状态，给每张选中的图片建立带有新 ID 的房间文件记录，绑定到新版本。新记录指向同一份已持久化的图片字节。读取时沿用 `/api/files/:id` 的房间成员校验。相同请求可重试，同一个 `clientId` 更换配图会被拒绝。已发布正文与之后的草稿编辑独立。

沿用既有 `files`、`messages.attachments` 和作品版本，无需迁移。旧客户端可继续提交纯文本。当前支持 Hosted 已接入的 JPEG、PNG、WebP、GIF；私人图片上传沿用 Hosted 的 Harness 开关。外部链接按原方式展示。通用文件授权下载继续按 R1 跟踪。

## 实现与验证

- `server/src/hosted/room-content.mjs` 验证资源、在事务内授权并返回版本配图。`server/test/hosted-images.test.mjs` 验证拒绝未发送图片和其他房间图片、事务回滚、幂等、后续草稿编辑、服务重启、字节一致性以及撤权后的条件请求。
- `web/hosted/src/components/RoomWorkbench.tsx`、`Composer.tsx` 和 `RoomDialog.tsx` 负责私人上传与分享确认。`RoomContent.tsx` 展示候选版本的已授权图片，相关接口类型在 `api/client.ts` 和 `api/types.ts`，样式在 `styles/room-content.css`。
- 从 `server/` 执行 `node --test --test-concurrency=3 test/*.test.mjs`，531 项通过。初次新增权限用例误用了关闭私人上传的配置，改为和浏览器相同的 Harness 开启配置后通过。
- 从 `web/` 执行 `./node_modules/.bin/tsc --noEmit` 和 `./node_modules/.bin/vite build -c vite.hosted.config.ts`，再从仓库根执行 `node scripts/validate-m1-chat-ui.mjs`。Chrome 连接临时 Hosted、SQLite 和测试网关，两账号实际完成上传、取消、勾选分享与读取。1440px 和 320px 的确认页已检查，17 项浏览器回归通过。
