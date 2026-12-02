# M0 SQLite 持久化与原子提交

2026-12-02，M0-20～23，并闭合M0-17。实现位置：`server/src/harness/persistence/migrations.mjs`、`sqlite.mjs`，端口增量在`contracts.mjs`。[实际验收](../validation/m0-persistence.md)

后续M0领域批次与G0已完成，当前状态见[最终验收](../validation/m0-final-gate.md)。真实Runtime/Worker仍未接入；本页各批次的“G0未通过”等为历史进度，非最新状态。

## 显式增量迁移

`migrateHarness(db)` 接收调用方提供的SQLite连接，要求启用foreign_keys、且当前不在事务内。只加表和索引，不改变已有表/行或宿主`PRAGMA user_version`。独立`harness_migrations`记录版本1；重复执行无变更，未来版本拒绝；同名未知表导致整批回滚，不覆盖或猜测其结构。

选择独立迁移记录是因为现有Hosted v10明确拒绝更高宿主版本，且Harness尚未接入启动。它同时避免让通用持久化层依赖Hosted或Local初始化器。当前`openDatabase`仍仅管理Hosted v1～10，**不会自动调用Harness迁移**。本轮仅对临时库和非空v10备份副本调用，未操作真实用户库。

| 表 | 主要约束与用途 |
| --- | --- |
| agent_runs | UUID主键；唯一(actor_id,session_id,client_request_id)；status/version/last_event_seq/schema_version；actor/session/room/visibility、根父引用；完整Run JSON |
| agent_steps | 主键id，唯一(run_id,step_index)和(run_id,id)，独立version/status；完整Step JSON |
| agent_tool_calls | 主键id，唯一(run_id,call_id)，复合外键(run_id,step_id)禁止串Run；完整ToolCall JSON |
| agent_events | 唯一id、主键(run_id,seq)，seq正整数，类型/schema_version/时间；完整严格事件JSON |
| agent_checkpoints | 主键(run_id,version)，外键(run_id,last_event_seq)引用已提交事件；完整Checkpoint JSON |

所有执行表使用STRICT、schema_version=1、合法JSON及JSON与索引列一致性CHECK。索引覆盖主体/会话、房间/可见性、根父Run及工具所属Step。内部根父/Run/Step/事件/检查点外键均为RESTRICT，不级联抹除贡献或历史。

不重复创建users、rooms、成员、作品表。actorId/sessionId/roomId是现有领域对象的逻辑引用，其存在性、权限和保留策略由应用适配器负责；不通过把通用存储硬绑定Hosted业务表来宣称已完成权限。根/父Run用同actor/session的复合外键，create再核对root和私人范围不扩大。

## Repository 与查询

```js
// db由宿主在维护/测试边界打开；本轮没有新的自动启动入口。
migrateHarness(db);
const { runs, events, checkpoints } = createSQLiteRepositories(db, {
  authorize: access => policyForTrustedPrincipal(access), // 每次核实实际成员/范围
  secrets: activeConnectionSecrets, // 仅供写入阻断，不持久化
});
const created = await runs.create(initialRun);
const next = transitionRun(created.run, command, trustedContext);
const committed = await runs.commit(next, created.run.version, event, checkpoint);
// 只有此处得到成功返回后，未来协议适配器才可以发布通知。
```

工厂不打开文件、不自动迁移或发布通知。M0-25续批要求显式同步授权策略，按操作检查，并阻断结构化凭据/已注册密钥；策略由可信应用提供，不从请求接收。需要已迁移、启用外键且不在事务内的连接；写入体为同步短事务，不在其中await模型、HTTP或其他异步任务。沿用项目原有BEGIN IMMEDIATE逻辑，抽到`shared/sqlite-transaction.mjs`，`hosted/db.mjs`原名重导出，原调用方不改。详见[授权与限制](harness-replay-privacy.md#授权与持久化)。

- `runs.create`：只接受CREATED/version0/seq0，事务内创建Run和seq1的run.created事件；Run返回lastEventSeq=1、version仍0。按主体/会话/请求号去重，同一业务输入、定义、触发和父引用返回首次Run及当前状态，其他内容变化报conflict；不覆盖首次配置快照。不同主体或会话不会碰撞。
- `runs.get({runId})`：通过read策略后读取严格Run或null。它是内部查询端口，不替代Runtime的身份/内容来源核实。
- `events.read({runId,afterSeq,limit})`：只读同Run、严格大于afterSeq、按seq升序，limit1～500。不存在返回空数组，没有跨Run混合游标。
- `checkpoints.get({runId,version?})`：按版本读，省略读最新已提交检查点。没有独立写方法绕过原子提交。

## 原子 CAS 与事件

`runs.commit(candidate, expectedVersion, event, checkpoint?, entities?)`：

1. 校验严格数据，进入BEGIN IMMEDIATE，读取最新已提交Run，比较expectedVersion。
2. 保持身份、Scope、请求、定义版本、触发、根父和createdAt不可变；候选version必须旧值+1，时间不能回退，候选lastEventSeq仍是旧水位。
3. 复用状态机转换图，拒绝终态改写、非法状态跳跃，以及CANCELLING后的普通失败或迟到成功。事件名称、状态、主体、scope、trace和时间必须匹配。FAILED错误只接受安全错误表投影。
4. SQL用`WHERE id=? AND version=?`条件更新，`last_event_seq=last_event_seq+1 RETURNING last_event_seq`分配水位；调用方事件的候选seq必须恰为下一位，不能自选跳号。
5. 写可选Step/ToolCall变更，追加事件，并保存可选Checkpoint。任何约束或写入失败均ROLLBACK，包括已做的Run更新、事件追加与检查点写入。
6. COMMIT后才返回。不在事务中发SSE或调用事件总线，没有可能提前发布的通知钩子。后续实时适配只能消费成功返回或读取已提交事件。

同一旧快照在两个进程里都能计算候选，但只有一个能提交；另一个拿到conflict，不会产生第二条事件或破坏水位。SQLite写锁报安全、可重试storage_busy，不吞错或假成功。SQL约束冲突报conflict，其他存储故障报安全internal_error；原始异常只保留内部cause。

这闭合M0-17的存储CAS，但**不等于作品采用CAS**，后者仍是独立领域缺口。

## 检查点与子执行记录

挂起提交必须同时提供匹配版本、phase=suspended的Checkpoint；Run的suspension和事件载荷必须一致。检查点属于当前Run，输入水位必须等于提交前水位，保存时替换成该次已提交事件水位。版本严格递增，不覆盖旧检查点；pendingToolCallIds必须实际属于该Run。外键确保不会引用没有落地的事件。

从SUSPENDED离开时，Repository还验证对应检查点已存在。它仍不自行验证审批人角色、预算事实源或外部任务结果；可信应用先用状态机和经过授权的证据形成候选，再提交。这里没有宣称已有恢复Worker或模型续跑。

可选entities每次最多一项step或toolCall：`{record, expectedVersion}`，初次插入用null，仅允许PENDING/version0；更新用实体自己的CAS并保留身份与输入。必须与该事件类型、实体ID和状态匹配。步骤增加step.created事件，工具与Step的复合外键防跨Run；所有实体写入均与Run水位和事件同事务。没有独立写接口绕开事件。

Run终态不再接受普通写入或重复完成。唯一后续追加是原有UNKNOWN实体的显式核验结算到COMPLETED/FAILED：保存真实外部结果，同时保持Run的终态、原请求和错误不变，只推进审计水位/version。再次结算会拒绝；不能借此重启Run、重执行工具或产生另一次run.completed。

## 验证与技术来源

真实测试覆盖：新库/非空v10备份副本、幂等迁移与失败回滚、跨Run外键与唯一索引、独立连接在事务中只看到旧值、注入事件/检查点失败的完整回滚、检查点查询、双进程创建和同旧快照CAS、两种取消/完成顺序、锁冲突，以及终态后的单次未知结果核验。[命令和结果](../validation/m0-persistence.md)

复用现有node:sqlite，无ORM或新依赖。已核对 [Node官方GitHub](https://github.com/nodejs/node/blob/main/doc/api/sqlite.md)、[项目最低Node24.11文档](https://nodejs.org/download/release/v24.11.0/docs/api/sqlite.html)、[SQLite事务](https://www.sqlite.org/lang_transaction.html)、[外键](https://www.sqlite.org/foreignkeys.html) 和 [RETURNING](https://www.sqlite.org/lang_returning.html)。实际测试运行Node26.0.0，最低Node24尚未执行。

后续M0-24/25已完成Reducer、24组持久事件回放、授权及元数据观测；升级/恢复和事务崩溃已演练。真实新旧Runtime切换仍无实现，M0-07/26继续未完成；公共房间事件投影、Runtime/Worker/真实模型执行未接入。[最新验收](../validation/m0-replay-recovery.md)，G0整体未通过，当前启动路径和产品行为不变。
