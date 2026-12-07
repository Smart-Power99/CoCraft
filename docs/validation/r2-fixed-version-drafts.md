# R2-02 从固定版本接续创作

2026-12-07，Hosted 房间的成员可以在「查看版本」中选中历史版本，点「私下修改此版」，再编辑、保存或分享候选。工作区里的「对照版本」只切换预览。保存、分享和私人 Run 继续使用草稿的 `baseId`。「从空白开始」在成员确认后清空编辑区及基线，下一次保存仍按当前草稿修订号写入。新分享的作品拥有独立的版本历史。

`RoomContent.tsx` 增加历史版本入口，`RoomStudio.tsx` 打开工作区，`RoomWorkbench.tsx` 分开管理来源和对照。沿用已有 API、SQLite 表与每人每房间一个已保存草稿的约定。回退前端即可恢复原界面。

## 本地验证

在 `web/` 执行 `./node_modules/.bin/tsc --noEmit` 和 `./node_modules/.bin/vite build -c vite.hosted.config.ts`，再从仓库根目录执行 `node scripts/validate-m1-chat-ui.mjs`。Chrome 通过真实 Hosted 服务与临时 SQLite 完成以下操作。

1. 房主发布 v1、v2。另一登录成员从历史中的 v1 创建草稿，选 v2 对照。浏览器显示 v2 正文，服务端保存的草稿含 v1 正文及 v1 的固定 ID。
2. 成员分享候选。房主读取实际发布版本，核对其正文和来源 v1。
3. 在 320px 视口重进工作区，确认从空白开始，输入新正文并分享。房主读到新正文及 `baseId: null`。草稿操作栏在视口内。

本次浏览器回归共 17 项。服务端从 `server/` 执行 `node --test test/hosted-private-draft.test.mjs test/hosted-m3-room-tools.test.mjs`，3 项通过，覆盖并发草稿修订、重启、撤权及采用冲突。浏览器使用测试模型网关，本次固定版本用例使用成员输入的正文。R1 通用文件授权和独立预览域、R2 候选分享确认及完整多人发布验收继续按路线图跟踪。
