# 公共 Room 的持久接续

## 快照与游标

Hosted 开关为 1 时，现有 `GET /api/rooms/:id` 在同一个 SQLite 读快照里返回最近公共消息、成员、公开活动 Run、`adoptedVersions`、Room 业务 `rev` 和 `roomEventSeq`。活动 Run 沿现有授权 Run 视图读取。采用版本引用直接来自 `room_confirmations`，显示正文仍通过 Room 的作品接口。快照里的业务 rev 用于消息、已读与旧流，独立的 Room 事件水位只用于公开房间接续。

使用 `GET /api/rooms/:id/events?cursor=room&after=N` 从快照水位开始。服务端优先接收浏览器的 `Last-Event-ID`，回放和实时读取共享同一条持久游标链。每个 `room-event` 有连续的 `seq`、房间 ID 和事件类型，变更了消息时会带消息引用。事件 ID 与 Room 序号相等。客户端忽略已消费 ID，遇到序号缺口、游标超前或 `reset` 重新取授权快照。

序号有四个独立作用域。Room 事件按房间排序，业务 rev 用于 Room 行版本，Run seq 只在单个 Run 内有序，`roomContextRevision` 是组装模型上下文时的业务水位。R3 的授权现场今后使用独立游标。

## 事务、保留与投影

SQLite 触发器在同一写事务推进每个公开房间的事件水位，并记录消息变更、已提交的公开 Run 正文和自动总结开关变化。只保存房间、序号、事件类型和公开消息引用。每个房间保留最近 512 个事件。流水的同一批次里同一资源只携带一次当前投影，其余事件仍保留序号与引用。超过窗口或记录缺失时，客户端读取快照恢复。已有历史在上线时从业务表进入快照，从首次启用后的新变更开始产生 Room 事件。[SQLite 触发器](https://www.sqlite.org/lang_createtrigger.html) · [Supabase 的事务广播模式](https://github.com/supabase/supabase/blob/master/apps/docs/content/guides/realtime/broadcast.mdx)

瞬时的界面提示沿既有 SSE 传递。明确共享的直接编辑预览、临时总结预览和运行提示会在重连时重新读取当前状态。公共消息、活动 Run 和作品引用经字段白名单投影。私人工作区、私人分支、原始推理和工具参数不进入公开流。Room 侧压缩窗口只删除索引事件，不触及业务历史或 Run Checkpoint。

## 授权与兼容

Room 快照、两种 SSE 入口、Run 查询、取消与重放各自校验当前身份和成员关系。移除成员后关闭其 Room 与 Run 订阅，降为旁听仍可读取该公共房间。取消公开 Run 要求仍可写且是任务发起者或房主。断开客户端连接不会取消任何任务。在 Hosted 1 下，兼容的旧房间执行在发送增量和保存结果时也检查当前写权限，同进程成员撤权会向旧网关调用发出取消信号，并移除该成员已共享的直接编辑预览。业务已公开的历史贡献保留。本人私人工作区仍受私人 Room 所有权保护，失去父房间权限后无法从父房间入口读取或发布它。

首次 Hosted 1 启用时添加 `room_event_heads`、`room_events` 和事务触发器。宿主数据库版本仍为 10，Harness 执行库版本仍为 2。初始默认/0 不建这两张表。已启用的数据库切回 0 后使用原接口，已安装的触发器继续记录变更，重新启用后可续读。Local 继续走旧路。部署前可按既有流程备份；如果要回到首次启用前的精确数据库结构，应验证并从启用前备份恢复到独立目录，再处理备份之后的业务写入。[备份与回退](../runbooks/m0-backup-and-rollback.md)

## Room 产品接入

R2-08 可直接使用房间快照、独立事件游标和重同步。R2-10 验证公开与私有 scope 隔离，既有版本操作仍从明确传入的固定 `baseId` 组装；Room 产品在引入新的版本引用契约时仍从现有领域服务取版本。R2-12 的成员撤权控制已在真实 HTTP、SSE 和跨用户浏览器中验证。已有候选收藏与版本对比可继续使用。候选分享语义、采用 `expectedHead`/CAS、贡献账本和整个 R2 Gate 留在 Room 产品路线。
