# Room R0 房间原型

2026-12-07，基于 `a86fc0a`。在仓库根目录运行 `pnpm --filter @cocraft/web dev:hosted`，打开 Vite 输出地址的 `/room-lab/`。空房间入口为 `/room-lab/?empty`。原型使用独立开发入口，常规 Hosted 构建继续使用原来的 `index.html`。

## 设计与复用

中心展示作品本身。桌面两侧分别放自己的草稿和全房间消息。手机底部保留世界、创作、聊天三个入口。`unslop` 用于收敛文案、层级和动作。`modern-web-guidance` 的 `dialog` 指引用于版本抽屉，交给浏览器处理模态焦点、Esc 和焦点返回。

| 原有实现 | 本轮使用与后续接点 |
| --- | --- |
| `RoomStudio.tsx`、`RoomWorkbench.tsx`、`pages/RoomPage.tsx` | 正式房间舞台与私人工作区的入口。R0 在单独入口模拟成员切换，房间 API 和数据库没有迁移。 |
| `components/PanelResizeHandle.tsx`、`styles/tokens.css` | 直接复用分隔线、键盘调整、纸色与墨色。 |
| `components/WorkPreview.tsx` | 直接复用 HTML 沙箱、CSP 和 Markdown 展示。图片样本随页面加载。 |
| `server/src/hosted/rooms.mjs`、`messages.mjs`、`room-content.mjs` | R1/R2 的房间成员身份、真实消息、作品及采用记录来源。原型固定版本的数据仅存在当前浏览器。 |
| `server/src/hosted/room-routes.mjs`、`events.mjs`、`room-journal.mjs` | 正式快照、房间订阅及事件游标。R0 在同一页面切换身份并共享内存状态。 |
| `server/src/hosted/run-routes.mjs`、`run-worker.mjs` | R1 私人生成任务的接点。当前以输入生成手记，或向已有作品追加修改说明。 |

## 视图与状态

- **世界**列出有共同版本的作品。**作品焦点**打开具体快照，选择不会改变另一位成员的视图。**私人焦点**显示当前成员草稿。**候选**由显式分享产生，聊天卡片始终指向分享时的快照。**现场**展示无人共享的空状态，真实现场流留到 R3。
- 每位成员独立保存草稿、未发文字、模式及当前面板。房主林舟可以采用候选。来源版本 `source` 记录从哪里接续，预期共同版本 `base` 用于采用检查。共同版本前移时保留旧候选，可从当前共同版本另起草稿。
- `#world`、`#live` 与 `#版本ID` 可前进、后退和刷新。公共快照及聊天保存在当前标签页的 `sessionStorage`。初始示例版本可在新标签页打开，自建版本在缺少对应数据时会提示。`#private` 不含私稿内容或 ID，刷新后私稿清空。
- 入口在 `web/hosted/room-lab/index.html`。交互、模拟数据、渲染与样式在 `web/hosted/src/room-lab/`。原型无生产数据、模型调用或服务端授权能力。

## 验收

- `pnpm --filter @cocraft/web build` 验证 TypeScript、现有 Web 和 Hosted 构建。`node --test scripts/test-room-lab.mjs` 验证并行候选、权限、重试与版本冲突。
- 本机 Chrome 实测 1440、1024、768、390 和 320 像素。检查侧栏折叠与键盘调宽、模态 Esc、三个手机入口、长消息、空房首件作品、三种格式和现场空状态。两位成员从 V1 修改，房主采用其中一份得到 V2，另一份仍能查看和分享，但不能覆盖 V2。检查了返回、刷新与缺失版本提示。
- R0-10 尚待 3–5 位目标用户观察。让参与者从共同作品加一个停靠点，交给同伴，再找出大家当前采用的版本。观察者先不给按钮提示，记录首次误点、何时求助，以及参与者在分享后认为其他人会看到什么。初版渲染与状态契约见[私人工作区验收](r1-private-workspace.md)，后续根据观察结果修订。
