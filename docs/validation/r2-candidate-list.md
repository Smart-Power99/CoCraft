# R2-05 房间候选列表

2026-12-07，Hosted 房间的「作品 → 候选列表」展示已分享的固定版本。按分享时间倒序排列，每页最多 40 个。点标题查看该版作品。

| 候选状态 | 规则 |
| --- | --- |
| 待采用 | 分享后进入待审。另一条并行候选被采用时，本条仍可审阅。 |
| 已采用 | 当前共同版本和曾经被采用、后来被新版本替代的候选均保留采用记录。显式取消当前版本的采用后，该候选回到待审。 |
| 未采用 | 房主结束该候选的审阅。成员仍能使用固定版本和聊天引用。 |
| 已撤回 | 有写权限的提交者结束自己的待审候选。已分享的内容仍对房间成员可见。 |

`server/src/hosted/room-content.mjs` 从历史分享通知、采用事件与当前采用记录读取状态。撤回和未采用写入分享通知的 `data`，沿用已有事务、消息修订号和 SSE。历史数据直接可读。读取入口为 `GET /api/rooms/:roomId/candidates`，上一页返回的 `nextBefore` 可作为下一页的 `before`。写入入口为 `PATCH /api/rooms/:roomId/candidates/:versionId`，接受 `withdrawn` 或 `declined`。相同决定可重试，竞争决定或采用已结束审阅的候选返回 409。

`web/hosted/src/components/CandidateList.tsx` 使用已有房间对话框，`RoomStudio` 提供入口，`RoomContent` 和 `WorkFavorites` 使用对应状态。旧前端可读取作品。若回退旧服务端，旧版本缺少结束审阅后的采用校验。

## 本地验收

- `server/` 下运行 `node --test --test-concurrency=3 test/*.test.mjs`，533 项通过。`test/hosted-room-content.test.mjs` 覆盖空列表、历史采用、并行候选、成员与房主权限、跨房间请求、重复操作、采用与撤回竞争、重启及历史正文读取。
- `web/` 下完成 TypeScript 检查及 Hosted 生产构建。从仓库根执行 `node scripts/validate-m1-chat-ui.mjs`，19 项 Chrome 回归通过。已检查 1440px 桌面和 320px 手机。房主在另一会话作出的决定经 SSE 显示在成员已打开的列表中。
