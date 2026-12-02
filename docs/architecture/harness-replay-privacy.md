# M0 事件回放、授权与恢复边界

2026-12-02，M0-24～26续批。[实际验收](../validation/m0-replay-recovery.md)。延续既有SQLite、Zod、纯状态图；未接入聊天、模型执行或Room SSE，没有新增依赖。

本页末尾阶段状态为该批历史；后续M0-27～31及G0已复核完成，M0-07/26按原阶段的开发保护/旧链路回退要求验收，真实新旧执行器比较仍归M1-15/G1-4。以[最终验收](../validation/m0-final-gate.md)为准，1拒绝/0旧链路行为不变。

## EventReducer

实际文件：`server/src/harness/events/reducer.mjs`，提供`createProjection(run)`、`reduceEvent(state,event)`、`replayEvents(state,events)`。Run仅绑定身份、scope、trace、根父引用，投影从seq0开始，不从最新Run快照预填执行结果。调用方必须先授权获取Run和事件；Reducer本身不鉴权用户，也不作为公共房间时间线。

单事件输入必须连续：只接受afterSeq+1；缺口或在线乱序报可重试event_gap，状态不推进。调用方应从已提交水位补读，当前没有缓存或自动重连。完整批次按seq排序再回放，缺失仍失败。相同seq/id/内容的重复返回原对象；同seq不同内容、不同id或同id复用均报event_conflict。内容按排序后的对象键做SHA-256摘要，避免JSON属性顺序造成假冲突。runId/actorId/scope/trace必须匹配，时间不能倒退。

投影包含Run状态、消息、Step/Tool状态、usage、审批状态、作品版本引用、context计数及checkpoint水位。状态跳转复用原状态机；终态仅允许UNKNOWN实体核验到COMPLETED/FAILED，Run结论不变。审批投影只表达请求/处理状态，不构成批准执行的凭据；作品引用不代表已采用或赋予采用权。

消息delta追加正文或公开推理摘要，最终message.completed是完整快照并替换正文，避免重复尾段或保留已过滤内容。只有started且尚在流式中的消息可追加/完成；失败和取消分别标为failed/stopped，已有完整消息保留。Run不能在消息仍streaming时宣称COMPLETED。无时钟、随机、网络或存储副作用，不修改传入状态。当前为基础全量投影，保存去重摘要且每次克隆；长历史的内存和重放成本尚未做压测或快照压缩。

## 授权与持久化

`createSQLiteRepositories(db,{authorize,secrets})`必须显式传同步策略；缺失即拒绝创建Repository，非true拒绝操作，Promise策略显式报invalid_input。调用方从可信身份建立闭包，不能让HTTP请求自行提交策略或actor。策略只收到action/runId/actorId/scope元数据，没有内容或凭据。

每次create/read/commit/events/checkpoint都会检查策略，不缓存授权。create在获得写事务后再检查一次，commit基于事务内实际Run检查，避免等待写锁后继续用旧授权。幂等命中也必须能读取已有Run。当前真实Hosted成员表测试证明私人Run不可被另一成员读取或冒名创建，公开Run离开房间后读、事件、检查点和写入全部拒绝。测试中的允许全部策略仅用于受控存储夹具，没有生产默认允许实现。

授权策略仍由应用适配器定义：可信principal、session归属、room成员/角色、私有范围、输入来源都必须由它核实。当前没有生产Harness适配器，不能宣称旧在途任务已经具备撤权检查，不能把room可读等同于所有房间成员有权读取完整模型输入。后续公共事件投影必须单独裁剪。存储边界不判断一段授权输入是否复制自另一份未经授权的资料。

写入前递归检查Run、事件、Checkpoint、Step/ToolCall：结构化字段中的apiKey、Authorization、Cookie、password、accessToken等凭据字段直接拒绝；调用方注册到secrets的实际密钥值即使出现在正文中也拒绝。失败不产生Run、事件或部分检查点，公开错误只返回安全错误码/文案。密钥不放入AgentDefinition/Observation，模型连接仍仅运行期注入。

**能力限制：这不是通用DLP。** 任意自由文本中的未知密钥不能可靠识别；未来Runtime必须注册其实际活动凭据，并通过内容来源授权和白名单适配器控制输入。既有Hosted/Local配置和旧密钥存储不在本次迁移范围内。没有声称清理历史库，备份仍可能包含敏感业务数据，需受控保管。

## 观测

实际文件：`schemas/observation.mjs`、`core/persistence-policy.mjs`。`observeRun(run,authorize)`检查独立observe授权，仅返回严格白名单：Run/trace/root/parent/actor/scope/agent标识、状态、version、水位、usage、时间。不包含input、systemPrompt、消息、工具参数、Definition或Connection。此处提供安全观测记录，没有新增遥测上传、日志平台或将数据输出到外部服务。

## 恢复与兼容

迁移仍显式调用，Harness namespace版本1，Hosted user_version仍10。备份复用现有node:sqlite.backup；测试在非空Hosted业务库的备份副本上迁移，WAL开启且有Run/消息/usage/挂起Checkpoint后再备份。恢复到新的目录并复制同批次files，验证原会话、已采用作品、图片字节及Run/事件/Checkpoint；原始备份字节未改变。另将迁移前快照恢复到第三目录，验证旧业务可用且无agent_runs表。

强杀测试在独立子进程的Repository事务中，于事件插入后、COMMIT前SIGKILL。重开仅保留此前已提交前缀，integrity_check和foreign_key_check通过，再提交同次queue成功且水位连续。测试触发器仅存在于临时夹具，重开时删除；生产代码没有崩溃钩子。这证明SQLite事务回滚和已提交事件可回放，**不证明Worker自动接管、外部副作用只执行一次或模型自动续跑**。

HARNESS_ENABLED=1仍明确拒绝且不改库，设0可在升级副本运行旧业务；当前没有真实新Runtime，M0-07/M0-26的新旧执行切换仍未验收，不能整体勾选。详见[备份与回退](../runbooks/m0-backup-and-rollback.md)。

## 技术取舍与下一步

已核对[Redux官方GitHub的Reducer说明](https://github.com/reduxjs/redux/blob/master/docs/tutorials/fundamentals/part-3-state-actions-reducers.md)和[纯Reducer原则](https://redux.js.org/understanding/thinking-in-redux/three-principles)。只采用纯状态转换模式，复用已有状态图，没有引入Redux。存储、备份继续使用[已有官方来源](harness-persistence.md#验证与技术来源)。

下一批限定M0-27～31：实际双人调用链与权限矩阵，共享目标/任务/版本/贡献的事实源，Run业务引用、私人隔离、采用冲突与成员离开/重连基线。采用CAS、旧在途撤权、公共事件和真实Runtime仍按清单后续范围处理；G0整体未通过，不进入M1。
