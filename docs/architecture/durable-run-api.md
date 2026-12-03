# M2 Run API 与持久队列（首批）

后续 M2-04～06 已接入 Worker，独立提交无需等到首次领取。调度、取消及恢复边界以[续批契约](run-worker-and-loop.md)为准。下文保留首批交付时点。

2026-12-03，M2-01～03，基于 main `8b3c52a`，本地分支 `feat/m2-durable-runs`。默认 `HARNESS_ENABLED=0`；仅 Hosted 显式 1 提供下列 API，Local 仍拒绝 1。本批复用 M1 Hosted Runtime、唯一 SDK 技能循环、业务消息/额度/权限服务，不新建会话、Room、执行器或作品数据源。

## HTTP 契约

| 接口 | 契约 |
| --- | --- |
| `POST /api/agent/runs` | `{sessionId, clientId, text, attachments?, skill?, reasoningEffort?, parentId?}`；只接普通个人/工作区和明确 `@CoCraft AI`。完成持久接纳及首次领取后返回 202 `{runId,messageId,aiMessageId,duplicate:false}`，无需等模型结果；同号相同输入 200 返回同一 Run。 |
| `GET /api/agent/runs/:runId` | 白名单 Run 快照：身份/业务引用、状态/version/lastEventSeq、时间、已提交正文及安全错误；不返回 definition、输入、Checkpoint、工具参数或连接。 |
| `GET /api/agent/runs?sessionId=…&limit=…&before=runId` | 当前授权会话列表，默认50、最多100，按 `(created_at,id)` 倒序；nextBefore 是 Run ID，不能跨会话使用。 |
| `POST /api/agent/runs/:runId/cancel` | 严格空对象，当前发起人或公共房主且有写权限。CAS 写入取消事件后 202；终态/已取消请求幂等。RUNNING → CANCELLING 仅表示接受意图，执行者确认后才 CANCELLED。 |
| `GET /api/agent/runs/:runId/events?after=seq` | SSE；Last-Event-ID 优先。每帧有单 Run seq 和稳定事件 ID，最多每批100条，历史与实时共用同一持久游标查询，每50ms检查增量及权限。终态追平后关闭，断线只释放订阅。 |

Run API 是现有业务入口的适配器；clientId 仍用于业务提交幂等，RunInput.clientRequestId 仍绑定 AI 占位行，不互换。公开无点名的 askAi、自动回复、作品操作、auto-summary 沿原路径，不由此路由触发第二次执行。

客户端不允许自报 actor、scope、definition、priority 或模型连接；严格 schema 拒绝额外字段。真实主体来自认证账号。每次读取及异步组装之后重新检查账号/成员/私人所有权与真实 AI 行绑定；查询、列表、取消、订阅均沿当前资源归属。公共房主可取消他人的公共 Run，普通编辑只能取消自己的 Run，viewer 只能读。私人工作区与其公共父 Room 的权限保持原业务边界。

SSE 不直接发送内部 envelope：仅允许状态/取消主体、安全错误、messageId 与正文。其他内部事件变成保留 seq/id 的 cursor 帧，防止丢序且不泄露提示词、trace、raw reasoning、工具参数或私人草稿。此流是已授权 Run 的投影，不是 Room 广播，也不是 R3 创作现场。每账号最多6个新 Run 订阅，慢客户端缓冲超过256KiB关闭并允许重连；序列损坏显式发 resync-required，撤权/会话失效关闭订阅。

## 队列与租约

Harness 独立迁移版本由1升为2，Hosted `user_version` 仍10。新增 `agent_run_queue`，run_id 关联唯一 Run，存 queued_at、priority、attempt、lease_owner、lease_until 和单调 fencing_token。新 Run 的 QUEUED 更新、run.queued 事件与队列 INSERT 在同一个已有 BEGIN IMMEDIATE 事务提交，失败全部回滚。初始 priority=0；优先级分配/公平性归 M2-04，客户端不能提高优先级。

`createSQLiteQueue.claim({owner,runId?,leaseMs?})` 在短写事务中按 priority DESC / queued_at / run_id 选择、验证授权并原子领取，首次 attempt/token=1。默认15秒租期，运行时每5秒续约。renew 必须匹配 owner、token、未过期租期和活动状态，过期不能复活。模型工作在写事务外执行。

已领取 Run 的后续状态、正文、实体、Checkpoint、终态写入都在原 CAS 事务内校验租约。授权取消意图可以越过 Worker 归属；在途取消的确认仍必须持有效租约，过期 Worker 不能伪造确认。未开始执行的 QUEUED 失约可再次领取并递增 attempt/token；RUNNING/CANCELLING 失约不能由 claim 直接重跑模型，要等恢复 dispatcher 判断安全边界。

## 迁移、回退及待验收依赖

v1 非空库增量升级仅加表/索引/版本行，旧 Run/事件/Checkpoint 不变；不回填、自动领取或重跑 M1 的旧未终态 Run。独立迁移幂等、失败回滚，未来版本拒绝；同一 SQLite 必须位于本机受 SQLite 锁保护的文件系统。

沿用既有备份 Runbook，先备份数据库/WAL 与文件，再在副本启用1。本次只使用临时数据库。当前源码切回0仍读已有已提交输出、沿旧入口接新任务、不自动执行旧 Run；任意旧二进制可能拒绝版本2，不能把 flag 回退当作数据库降级。回退到 M1 二进制应恢复完整备份，而非删除租约表/版本行。

本批 Runtime 仍由接纳进程持有实际执行对象，没有 Worker 公平调度或启动恢复消费者。M2-04 补并发/公平/背压，M2-05 补 Worker 唤醒与取消收敛，M2-06 决定可恢复单步 Loop Owner，M2-07～14 处理安全恢复。强杀后原业务行依旧按 M1 显式中断，Run 可能保留 RUNNING/CANCELLING；API 的持久取消不会假报已停止。本批证明连接独立、数据/授权/租约原语，并不关闭 G2-3/5 或承诺跨进程续跑。

Run seq、业务 Room rev、roomContextRevision 及未来现场游标不互用。Room R1 可复用提交/取消/列表/快照/订阅，但 UI 刷新恢复和真正后台恢复未接入；R2-08 仍依赖 M2-23～26 的 Room 快照/游标/双客户端；R2-10/12 沿现有私有 scope、业务 baseVersionId 及成员授权，Harness 不采用作品。保留主干版本对比、候选收藏及原聊天兼容入口。

## 复用依据

先检查了项目已有 node:sqlite、RunRepository 原子事务和 M1 Runtime。检索了 [walq](https://github.com/unsady/walq)（Apache-2.0，独立队列 API）等 SQLite 开源方案；本任务需要队列与既有 Run/事件/Checkpoint 处在同一受控事务，直接扩展项目已有存储无需新包或第二套任务状态。事务/领取规则核对了 [SQLite BEGIN IMMEDIATE](https://www.sqlite.org/lang_transaction.html) 与 [RETURNING](https://www.sqlite.org/lang_returning.html)，没有复制外部代码或引入新依赖。
