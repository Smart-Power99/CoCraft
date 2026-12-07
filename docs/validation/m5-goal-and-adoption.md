# M5-45/46/56 共同目标与采用 CAS

2026-12-07 在 `worktrees/cocraft-m0` 验证，分支 `feat/m5-co-building` 基于 `origin/main`（`a86fc0a`，M4 已合入），开工前已 fetch，无上游新提交。只在 Harness 开启态（`HARNESS_ENABLED=1`）生效，旧入口行为不变。

| 编号 | 实现及验收 |
| --- | --- |
| M5-45 | 房间舞台顶部展示共同目标、当前采用作品和进行中的公开 AI 请求（排队、回复、等待继续、停止中），成员数沿用顶栏。新建房间可选填目标，不填即自由探索。 |
| M5-46 | 目标以 `room.goal_changed` 系统事件追加到房间消息，事件 seq 即 revision，记录编辑人与时间；读取可按 `before` 分页翻历史。只有房主可改，保存须携带 `expectedRevision`，过期返回 `goal_changed` 和当前目标，编辑框保留草稿并要求显式“看过了，保留我的修改”。进展摘要和 Room 上下文携带目标 revision；运行中的工作区 Run 仍使用接纳时的目标，只报告 `contextNotice.goalChanged`。 |
| M5-56 | Harness 模式采用作品必须携带 `expectedHeadVersionId`（无共同版本时为 `null`）。事务内校验角色和 head：head 已变返回 `head_changed`，附最新 head 与仍保留的候选；候选基线不是当前 head 返回 `stale_base`，须显式 `replaceStale` 才能替换。采用旧版本写新的 `work.adopted` 记录并带 `previousAdoptedId`，历史版本不改写。重复采用当前 head 幂等。 |

后续与 Room R2-06 集成后，作品采用在 Hosted 新旧入口均校验共同版本和提交编号，权限与重试规则见[当前采用契约](r2-adoption.md)。

## 证据

- `node --test server/test/hosted-m5-room-goal.test.mjs server/test/hosted-m5-adoption.test.mjs`：真实 HTTP/SSE、隔离 SQLite、模拟网关。覆盖可选目标、只读成员越权、私聊 404、并发保存只成功一个、SSE 事件不泄露目标正文、重启后历史与分页、清空目标、Run 固定原目标；双人并发采用同一 head 只成功一个、失败方候选完整、只读成员拒绝、基线落后须显式替换、采用旧版的记录链。
- 既有 M2～M4 测试的采用调用改为先读 head 再携带 CAS（`hosted-helpers.mjs` 的 `adopt`），未放宽断言。
- `pnpm test` 532/532；`pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 通过。
- Chrome 开启态 42 项（M4 的 38 项 + M5 4 项），命令 `COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m5-browser`。M5 场景：页面建房填目标、并发改目标的冲突提示与显式保留、长目标在舞台截断、并发采用后弹窗提示并经“替换为这个版本→确认替换”采用、320px 无横向溢出、只读成员只能看目标记录、公开 AI 请求进出舞台活动区。

## 边界

- 无 SQL 迁移，Hosted `user_version` 仍为 10；回退代码后目标事件作为普通系统消息留在时间线。
- 旧入口（`HARNESS_ENABLED=0`）建房不接受目标，采用不要求 CAS。
- AI 自动总结仍按 ADR-004 第 2 条直接更新采用版，未改变；改行为前需要产品决定。
- G5-9 的“私有草稿从未被隐式共享”沿用 M2/M4 隔离测试，M5 Gate 时统一复验。
