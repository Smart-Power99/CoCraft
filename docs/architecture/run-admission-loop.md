# M1 入队、技能循环与上下文

2026-12-03，M1-04～06。[本批验收](../validation/m1-admission-loop.md)。这批交付RunManager的submit实现、独立SDK技能循环及已接回旧Hosted调用方的ContextBuilder；没有实现完整AgentRuntime或切换聊天入口。

后续M1-07～09已新增[内部受控消费者、限制与取消](run-controls.md)，双人组合改用实际服务领取/结算；仍未迁移生产HTTP/SSE。下文保留M1-04～06时点的边界。

## RunManager.submit

`core/run-manager.mjs:createRunManager({runs, authorize, readDefinition})` 实现已有AgentRuntime接口的submit子集。

1. 严格解析服务端构造的Submission和认证Principal，先检查当前scope授权。
2. 根据definition.id/version调用可信readDefinition，解析真实配置并核对版本；使用读取结果创建快照，不采用传入对象的提示词/工具配置。
3. 若有父Run，读取真实记录并沿用createRun的主体、会话、房间与可见性守卫。
4. 再检查授权，通过已有RunRepository.create按 `(actorId, sessionId, clientRequestId)` 写created；实际SQLite负责幂等和原子created事件。
5. 再检查授权，通过状态机和Repository CAS提交QUEUED及run.queued事件；写入成功后才返回。

**入队事实就是agent_runs的QUEUED状态。** 没有另造内存队列、空enqueue钩子、消息代理或Worker；submit不执行模型、不写业务用户消息。后续消费者必须经CAS从QUEUED取得执行权，M2调度/崩溃恢复尚未实现。

同号并发只有一个持久Run和queued事件；CAS败方重读已推进的同一Run并再次授权后返回，不重复入队。已运行/终态请求重放返回原状态；输入、触发、父引用或实际配置快照变化由原Repository判冲突。配置版本必须稳定，当前没有新Agent配置表，readDefinition由可信应用事实源提供，不能让客户端自行授权模型或技能。

create与queue是两个短事务：中间撤权或queue写入失败时明确抛错，保留CREATED前缀；重新取得授权后重放同请求可以补完queue。失败不返回“已入队”，没有后台自动恢复声明。Repository仍必须注入同步事务内授权，不能只凭异步预检查保护提交。

authorize沿用RuntimeDependencies的Promise<void>契约，允许返回undefined，拒绝必须抛HarnessError；意外返回false/true均拒绝。身份是否真实、session是否归属、成员权限、作品/附件引用是否有效仍由应用与存储策略验证；schema不是认证系统。入口还未迁移，submit不会改变作品采用权。

## SDK 是唯一 Loop Owner

`models/ai-sdk-adapter.mjs:executeSkillLoop(request, options, policy)` 与executeStep共用请求转换、白名单输出、安全错误、取消和私有协议处理。executeStep依旧严格只执行一步，ModelExecutor端口没有暗中变为多步。

新循环复用从Hosted原样抽出的 `skills/options.mjs:skillInstructions`：

- 自动技能正文合计不超过6000个Unicode码点时内联，或手选/关闭技能时，最多一次模型调用。
- 超过6000时只注册现有只读load_skill，参数使用原Zod目录枚举校验；SDK的isStepCount(2)最多两次模型调用，第二步activeTools为空。
- 不接受ModelRequest里的其他工具，不增加文件写入、业务工具、审批或第二个手写循环。正常无工具结束/过滤/长度结束后终止；非法工具、失败、取消和异常结束均显式失败。
- 首步工具前叙述沿用原Hosted的80字符/换行缓冲与丢弃规则；模型不调用工具时保留正文。第二步沿用原prepareStep去掉reasoning，tool-call中的thought signature保留。

policy.skills应由可信调用者按固定Agent技能清单和账号偏好裁剪；迭代开始时复制Map条目作为本次快照。policy.authorize必填，在每个模型步骤前和每次技能读取前检查当前权限，Promise<void>语义与submit一致。技能结果在交回SDK前检查活动凭据，授权拒绝或结果含凭据会立即中止内部SDK续步。prepareStep还检查前一步非法/失败工具，避免输出消费者暂停时SDK自行把失败送进另一次请求。

用量按每一步usage.raw累加；某字段只要任一步未知，总量中的该字段也保持未知。全部未知不发usage，不用SDK补的0或部分合计冒充完整总量。onProtocol返回完整步骤顺序的responseMessages，只走已有可信私有通道，不进公共事件/Checkpoint；原始reasoning不当作公开摘要。

这是现有只读技能循环，未实现通用ToolRegistry、工具状态持久化、Run截止/预算、完整取消命令或恢复。默认180秒作用于这次SDK调用（含其最多两步），后续M1-07需明确单步与整Run期限，不能将此处当作所有限制已完成。

## ContextBuilder

`context/hosted-context.mjs:createHostedContextBuilder` 从hosted/ai.mjs原样抽取prompt、contextHistory、imagePart和操作marker。旧createAi已调用此builder，注入现有messages、成员读取、recentWorks查询、storage与角色文案；模型循环与HTTP/SSE协议保持旧行为。

四类场景保留：个人分支/工作区时间线、公开房间讨论、笔记、指定作品基线操作。24/40条记录、24000字符预算、最近3条中最多4张图、成员署名、当前触发@剥离、已完成笔记、明确baseId/source、图片大小检查及finally关闭流均沿用。私人模型分支的LIMIT24仍在messages.modelHistory的SQL内，未另换历史来源。公开works列表与roomContextRevision仍是当前组装水位，不是历史快照或采用head。

Builder只组装已授权数据，不自行授予room访问权。保留旧SDK request形状以兼容调用方；后续入口适配再接RunInput/ModelRequest，不能把本次函数抽取宣称为生产Runtime已迁移。Local和auto-summary独立上下文保持原实现，未重写记忆或压缩。

## 复用依据与后续

继续复用已锁定的[vercel/ai](https://github.com/vercel/ai)和[官方工具循环文档](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)，核对本地ai 7.0.163的stream-text.ts、step-result.ts及stream-text-result.ts：prepareStep在每次调用前执行，isStepCount控制SDK续步，responseMessages按步骤聚合。无新增依赖、锁文件或框架。

M1-07～12将补完整限制、取消/错误分类与持久输出/旧协议桥；M1-13/14再迁移真实入口，M1-15/G1-4比较新旧。内部双人组合测试不等于房间已接入Runtime，也不关闭M1-20真实模型或G1。
