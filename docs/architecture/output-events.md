# M1 输出事件、协议与增量持久化

后续M1-13～15已将这些组件接入Hosted个人普通聊天及明确@AI；当前开关、额度/历史/停止和保留接口以[实际应用契约](hosted-runtime.md)为准。以下保留M1-10～12交付时点。

2026-12-03，M1-10～12。[验收](../validation/m1-output-events.md)。新服务已形成真实SQLite事件→回放→旧协议组件闭环；生产Hosted/Local入口仍沿用原链路，未关闭G1或真实模型联调。

## 最小事件与原子终态

复用已有HarnessEvent严格schema及纯Reducer，不另建平行事件系统。createRunExecution开始输出前写message.started，内部messageId单独生成；正文/已批准公开摘要写message.delta，实际用量写usage.updated，Run/Step状态继续沿用原事件。

成功结算使用Repository.commit的受限双事件形式 `[message.completed, run.completed]`：同一次版本CAS、同一SQLite事务，追加两个连续Run seq，并保存最终Checkpoint。失败/取消不写成功message.completed，Reducer据Run终态将仍在生成的消息标为failed/stopped，保留已提交正文。

原单事件commit签名仍可使用；数组只允许上述有序二元组，要求Checkpoint正文一致，不允许夹带实体变更。逐事件校验归属、timestamp、seq和Step/Tool引用。第二个事件或Checkpoint写入失败会一起回滚，不暴露“消息已完成而Run未完成”的中间状态。Run.version每次事务增加1，lastEventSeq按实际事件数增加，二者不再假定一一对应；均不是Room游标。

取消事件新增可选cancelledBy，值来自认证Principal，仅允许run.cancelling/run.cancelled；旧事件缺省仍兼容。envelope.actorId继续表示Run主体，Reducer另保留实际停止者，避免把房主停止他人的操作归因成原发起人。

## 合并写入与恢复

events/output-buffer.mjs默认80ms或4096 UTF-8字节触发，策略校验由现有Zod实现。微小token只更新受限内存，阈值达到或定时器到期才写库，不按token提交事务；即使模型暂时没有新token，时间阈值仍可flush。

每个message.delta与对应正文/公开摘要Checkpoint在同一事务提交，成功后才推进缓冲区已提交偏移。Checkpoint新增phase=streaming，明确表示中途输出，**不是可自动续跑的模型边界**。正文和摘要分别保留单调前缀；终态前停止定时器并强制flush尾部，最后Checkpoint与Run终态仍同事务保存。正文、摘要、Checkpoint与事件都受原存储凭据检查，不保存私人工具参数、原始reasoning或供应商协议。

时间flush与取消/结算使用同一Run串行队列，防止旧版本覆盖。增量写入失败会中止模型并显式抛错；不得把未提交片段作为已提交快照发布。存储故障可能使Run留在RUNNING/CANCELLING并需要后续恢复处理，已提交前缀仍可读取，不伪造已完成或自动重试。

events/committed-reader.mjs从Run.lastEventSeq固定读取水位，分页读取已提交事件并复用Reducer重建正文/状态；每页前与返回前检查当前权限，遇缺口/冲突明确失败，不返回半份结果。读取过程中更晚提交的事件留给下次读取。新连接/刷新可以读回全部已提交前缀；未flush内存、硬崩溃后的自动执行恢复仍不保证，M2处理。

## Hosted 旧SSE适配

events/legacy-adapters.mjs:createHostedRunAdapter读取上述授权快照，输出原客户端认识的frame描述：message、snapshot、delta、reasoning。每连接串行读取，同一Run seq重读不重复追加；新连接先拿完整已提交snapshot，后续只发送新增后缀。operation/notes等有purpose的消息沿用旧规则，不发送中途正文delta/snapshot，只在终态交付结果。

messageId是可信应用绑定的真实Hosted AI占位行，不能把Run ID当业务消息ID。projectMessage必须验证领域权限，幂等持久化终态并返回真实DTO；Adapter核对roomId=sessionId、kind、status、正文/摘要、安全错误和停止者。测试使用真实createMessages/SQLite完成终态投影，多个成员/重连只更新一次业务终态。

message帧的id只能取真实业务DTO.rev；delta/snapshot不创造Room rev。返回的afterSeq只供内部消费Run事件，**不得塞进Room SSE id或Last-Event-ID**。非终态绑定行仍可保持旧streaming状态，已提交Run快照补足正文；未来HTTP历史入口需按M1-13接入此投影，不能宣称当前线上刷新已经迁移。

公共输出只含白名单正文与明确允许公开的摘要。工具参数、提示词、Run输入、trace、模型连接和私有协议均不复制到frame。projectMessage是可信领域能力，不是客户端回调；每次读取、领域投影结束后都重查权限，跨主体复用一个连接或跨Room绑定会失败。

## Local / assistant-ui 协议

createUIMessageRunAdapter输出当前AI SDK 7认可的start、text-start、text-delta、text-end及终态finish/error/abort。新连接从start和完整已提交正文开始，不能从孤立text-delta继续；停止/失败保留部分正文，绝不发成功finish。沿用Local的sendReasoning=false，不输出内部技能参数或原始推理。

锁定ai 7.0.163的createUIMessageStream需要显式operation outcome，单独写finish/error chunk仍可能在onEnd得到unknown。因此Adapter同时返回由持久Run终态决定的outcome，writeUIMessageBatch调用writer.write和writer.setOutcome；成功、失败、停止分别为completed、failed、aborted。已终态后的UNKNOWN核验事件只推进内部游标，不重新打开UI消息流。

已用实际锁定SDK的createUIMessageStream/readUIMessageStream验证正文、重连和三类outcome。[官方stream protocol](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol)、[createUIMessageStream](https://ai-sdk.dev/docs/reference/ai-sdk-ui/create-ui-message-stream)及[官方仓库](https://github.com/vercel/ai)作交叉依据，具体以本地7.0.163的writer/chunk/stream实现为准。无新依赖或协议库。

## 当前边界

Adapter是可执行组件，已组合真实Hosted DTO与原Room SSE回放、SDK parser验证；没有更改生产routes、消息入口或开关，没有新增推送调度/Worker。M1-13/14负责接入现有业务鉴权、额度、历史查询、取消和流发送，确保新旧只执行一次；M1-15/G1-4负责真实切换与回退。原业务采用CAS、自动总结采用、旧在途撤权及Room行回放等差距不在本批悄悄重写。
