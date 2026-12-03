# Harness 技术决策记录

2026-12-02，基线 `f3e8c63`。从M0-01～07开始按批次追加，历史决策保留；最终状态见[最终验收](../validation/m0-final-gate.md)及ADR-011/012。M0已完成，没有实现或启用M1 Runtime。

## ADR-001：保留技术栈、双入口和业务领域服务

采纳清单 ADR-001/003/006/009：React/Vite、assistant-ui、Node ESM、SQLite、AI SDK、LiteLLM、Zod 的真实锁定版本见 [现状](current-flow.md)。保留 `index.mjs`、Hosted Room SSE、Local UIMessage Stream。没有引入框架或升级依赖。

先抽取模型适配和 Context，再接入 Runtime。Room/workbench/作品采用仍由 Hosted 领域服务授权与提交，核心通过注入能力访问。Local 与 Hosted 的数据、身份、停止和恢复语义不同，不合并数据库或强制拉平行为。

## ADR-002：三个图和公共事件分离

个人 `reply_to/model_head_id` 消息树、作品 `trigger.data.baseId` 版本树、未来 Run checkpoint 分开。`rooms.seq/messages.rev` 是当前业务水位，不是 append-only Run 日志；不能把现有 SSE 改个名字当 EventStore。公共房间投影必须单独授权，禁止带入私人工作区正文、模型密钥或私有运行事件。

作品版本、请求的 author_id、基线、采用者是贡献投影的现有事实源。人工发布同样写 kind=ai，当前 manual/auto 不足以精确表达贡献，后续只能增量补语义，不据此伪造人工或 AI 归因。

## ADR-003：单一执行循环，明确恢复边界

保留 SDK 现有最多两步 Skill 循环；未来内核不得同时再套一个多步 loop。当前 Hosted 硬崩溃后将 streaming 标失败，Local 取消不保存部分 assistant；两者都没有 checkpoint 续跑。先建立状态机、持久化、确定性测试及 G0，再讨论恢复，不提前实现 M1。

## ADR-004：不把多人契约缺口隐藏在重构里

源码已证实且需后续验证/决策的边界：

1. 授权采用在事务里替换同 root 记录，但没有 expected-head/CAS；现有「一次采用后再一次采用」不等于并发冲突保护。
2. AI 自动总结默认可运行，经 `auto-summary.commit` 自动更新采用版，提交时检查 auto_seq 并对人工版重应用补丁。它是既有产品功能，却不符合「所有 AI 结果先作为候选再由授权人采用」的目标语义。**保留现状，M0-27～31 明确契约，M5 改变行为前补回归与产品决定。**
3. 入站请求会二次检查成员权限，但已开始的模型任务不会持续检查成员离开/降权；新 Runtime 必须定义后续副作用的授权重检。
4. Hosted 没有生图 API；Local 生图已有并保留。不得以升级 Harness 为由先删除 Local 路径。

以上只记录事实与未来要求，不在本轮扩大到产品改版、数据库 schema 或权限行为修复。

## ADR-005：在迁移前备份，隔离验证后才勾选

使用独立分支和隔离 checkout，保留原副本未提交内容；未经要求不提交、不推送。备份读取不得调用会升级库的 `openDatabase`。优先复用 Node 内置 SQLite 能力，不引入备份包；Hosted SQLite 与本地/S3 图片必须同批次备份，密钥另行受控保管。恢复到空目录，保留原数据目录，禁止覆盖运行中数据库或只复制 WAL 主库。

已检索 Node 官方 GitHub 实现及最低 Node 版本文档：[nodejs/node SQLite](https://github.com/nodejs/node/blob/main/doc/api/sqlite.md)、[Node 24.11 SQLite](https://nodejs.org/download/release/v24.11.0/docs/api/sqlite.html)、[SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html)。项目已有 VACUUM INTO；Local 消息依赖 rowid 顺序，抽取时选内置 backup API 保留数据库页及 rowid，并以 WAL 活库、旧 schema、完整性和恢复演练验证。没有新增第三方依赖、许可证或打包负担。

## ADR-006：开关只控制已实现能力

M0-07 提供 `HARNESS_ENABLED` 迁移保护：默认/`0` 保留现有链路；`1` 在尚无 Runtime 的本轮显式拒绝启动，非法值亦拒绝，不静默降级、不伪装新执行器。管理备份不受开关阻挡。真正新旧链路切换与启用后回退，要到 M1 有真实新执行器后验收；本轮不能提前宣称完成该部分。

下一批仅为 M0-08～M0-14 的非空 schemas/接口/错误契约。再按顺序完成 M0-15～26 状态机与存储、M0-27～31 多人契约和所有 Gate；未通过 G0 不进入 M1。详见 [本轮基线及下一批范围](../validation/m0-baseline.md)。

## ADR-007：M0-08～14 的可验证契约边界

2026-12-02续批：已实现 [schemas与端口契约](harness-contracts.md)，不提前实现或启用Runtime。使用现有Zod和JSDoc，通过类型消费者和独立测试验证。核心仅依赖配置schema，原推理档位从LiteLLM抽到shared/model-options，原名重导出保留兼容；依赖图测试禁止核心加载Hosted/Local、SQLite或模型SDK。

定义快照只存connectionId/modelId等白名单配置；凭据通过模型端口在运行期注入。身份/触发/父Run属于可信应用上下文，客户端输入不包含这些字段。Run根/父执行树、个人消息树、作品基线继续分开。内部事件复用嵌套Scope及ISO时间，未来外部投影单独映射。

AgentRuntime和各Repository是接口定义，本轮没有空方法或假的执行/事务/恢复实现。存储commit契约统一Run+事件+可选Checkpoint，EventStore不暴露独立append；实现及原子性必须在M0-20～26验证。ModelExecutor当前限定单次文本/视觉，不预装工具loop或生图执行器，现有产品路径不变。[本批结果与下一批](../validation/m0-contracts.md)

## ADR-008：状态转换与持久化线性化分开

2026-12-02续批：按 [状态机说明](harness-state-machine.md) 实现小型显式转换表和纯守卫，复用Zod；调研XState后未增加框架依赖。挂起原因与checkpoint版本、唯一等待id持久字段对齐，恢复只接受可信服务提供的匹配证据，用户输入不能自行批准或增额。预算授权缺失/不足明确失败，审批过期或拒绝、外部任务失败同样明确终止。

取消接受后CANCELLING不可被成功/一般模型失败覆盖；完成先进入终态则取消不能改写历史。Step/ToolCall的UNKNOWN只通过显式核验结算，取消请求不等于副作用已取消。它们不自动改变父Run。

纯函数只验证最新快照的expectedVersion，实际CAS线性化必须在Repository事务提交处。本批不创建生产内存仓库代替数据库验收，M0-17因此保留未勾选；下批M0-20～23用真实SQLite竞争验证。状态/schema已扩展，但现有产品链路未接入，M0-07和G0仍未完成。[续批验收](../validation/m0-state-machine.md)

## ADR-009：独立迁移版本与单一原子写入口

2026-12-02持久化续批完成：[设计](harness-persistence.md)与[验收](../validation/m0-persistence.md)。保留Hosted v10和旧启动路径，Harness加表只通过显式migrateHarness，使用独立迁移记录；不将通用存储绑定Hosted用户/房间表，也不复制业务表。内部根父、Step、Tool、事件、检查点用外键RESTRICT保留历史，外部领域引用由适配器验证。

Run的创建与created事件、后续版本CAS与事件/检查点/实体变更，分别在短同步BEGIN IMMEDIATE事务中提交。无独立append或通知钩子，方法只在COMMIT后返回。状态图从核心复用，配置快照/身份保持不可变；终态只允许原UNKNOWN实体的核验审计追加，不允许改Run结论或重复完成。

真实不同进程、同旧快照的竞争和两种取消/完成顺序均验证通过，M0-17闭合。实际SQLite锁、外键及故障回滚有测试，不以模拟内存仓库替代。下一批仍在M0，处理Reducer/观测/恢复，Harness未启用，G0尚未通过。

## ADR-010：连续事件投影、显式授权与恢复证据

2026-12-02续批：[回放与隐私设计](harness-replay-privacy.md)、[验收](../validation/m0-replay-recovery.md)。Reducer是纯转换函数，复用既有状态图；在线输入必须连续，缺口显式失败，完整批次排序，已见seq/id/规范内容摘要一致才去重。不引入Redux；不将Run投影当作公共房间历史或审批授权。最终消息替换快照，错误/取消保留部分内容及真实状态。

内部SQLite工厂强制显式同步授权，create获取事务锁后重验、commit读取当前Run后检查，每次读事件/检查点同样检查。真实身份和内容来源仍由应用负责；结构化凭据与实际注册密钥在写前阻断，未知自由文本凭据不冒称可通用识别。观测只输出经授权元数据，不含提示词、消息或连接。

副本迁移、WAL备份、files与业务/Harness恢复、SIGKILL事务回滚均有实测；保留迁移前快照可运行旧业务。HARNESS_ENABLED=1仍拒绝，0恢复旧入口，没有新的假Runtime来完成开关验收。故M0-24/25、G0-2通过，M0-07/26真实切换和G0整体保持未完成，下一批只做M0-27～31领域契约。

## ADR-011：领域事实源复用与目标不变量分开记录

M0-27～31完成[领域契约](co-creation-domain.md)。复用rooms/members、room_workbenches、messages版本根及room_confirmations；不为M0建立空Task/Artifact/贡献表。Run只引用业务，不能声明采用权；actor/AI执行者/采用者语义分开。房间引用与上下文水位成对，私有工作区可关联父房间但不扩大可见性；schema只验形状，适配器仍须验证当前权限、会话归属及作品根。

共享目标目前只有房间主题与人工确认事项，无结构化Goal；任务事实源缺失，taskId正常省略。当前rooms.seq是组装水位，不能当权限版本、采用head或完整可重建快照。保留旧协议，不引入新框架/依赖。

真实双人测试确认候选保留、私人隔离、断线补读、重新加入和贡献留存，同时明确暴露采用无CAS、旧在途撤权不重验等差距。M0只建立事实与基线；MVP不变量仍要求后续领域阶段修复差距，不能因基线测试通过而声称已满足目标行为。

## ADR-012：M0回退准备与M1真实路径切换分阶段验收

纠正前批额外附加的验收条件：原M0-07要求开发分支、备份和可控开关支持旧链路回退；M0-26要求新/旧库、恢复和开关回退。真实RunManager/循环/入口迁移在M1-01～14，真实新旧输入比较在M1-15、切回不重执行在G1-4，且M1依赖G0。不能为关闭M0提前创建假Runtime或让阶段依赖循环。

M0实际已验证：0保留原入口；1拒绝且不建/改库；改0可恢复旧业务；副本增量迁移、WAL/files备份恢复、事务崩溃回滚、升级库旧入口读取及已提交Harness数据保留。因此M0-07/26按原阶段范围关闭，G0逐项证据完整；这不宣称真实新路径启用或运行后切回已通过。

M1-15/G1-4继续未勾选，真实执行器可用前HARNESS_ENABLED=1继续拒绝。旧产品采用/自动总结/在途撤权行为不在本批重写；没有进入M1。[最终验收与风险](../validation/m0-final-gate.md)

## ADR-013：M1单步适配复用SDK，私有协议与输出分通道

M1-01～03复用已锁定AI SDK两个工厂，旧导出保留同一函数，零新增依赖。executeStep明确isStepCount(1)/maxRetries=0、不提供工具execute；后续Loop拥有工具执行与后续步，不能把本接口再包成另一套自动循环。按锁定源码与官方文档核对instructions、file part、finish-step usage.raw及response.messages。

SDK对部分usage缺失字段会补0，故仅投影原始网关计数，不伪造费用。私有工具参数与原始reasoning/providerOptions不得进入公共事件；协议只由可信server-only回调接收、用于显式后续调用，默认无公开推理，只有可信摘要发布器可输出公开摘要。OpenAI-compatible已验证reasoning_content/thought signature回传，需要这些字段的模型必须选兼容接口，不声称SDK未知字段都可透传。后续接入必须验证同Run输入来源、当前成员权限与工具参数。

本批360项测试、实际适配器类型检查和构建通过；未实现RunManager/入口迁移，开关1仍拒绝，M1-20/G1与真实新旧切换均未关闭。[验收](../validation/m1-model-adapter.md) · [详细边界](model-adapter.md)

## ADR-014：持久入队和SDK循环分责，先复用上下文再迁移入口

2026-12-03，M1-04～06。RunManager只实现submit子集，QUEUED是现有Repository中的真实入队事实，不引入内存队列或空通知钩子。读可信配置再固定快照，创建/queue使用既有SQLite幂等/CAS和事务授权；两事务间失败保留CREATED并显式报错，授权恢复后同请求补queue，不宣称后台恢复。

原Skill配置及ContextBuilder原样抽取并接回旧Hosted。新executeSkillLoop共用模型解析器，SDK为唯一LoopOwner，只支持既有load_skill、最多两步且第二步禁工具；每步/读取前显式授权，未知用量不伪造合计。ModelExecutor.execute仍只调用executeStep。没有通用工具Registry、Run消费者、输出桥或新协议入口；本批内部双人组合测试不能关闭房间迁移和G1。

完整385项回归、实际RunManager/适配器类型及构建通过；无依赖/迁移/生产/UI变更，原采用和自动总结行为保留。[详细边界](run-admission-loop.md) · [验收](../validation/m1-admission-loop.md)

## ADR-015：受控Run结算与消息协议分阶段，取消未确认保留UNKNOWN

2026-12-03，M1-07～09。复用已有Run/Step图和SQLite CAS，新增内部执行消费者，SDK仍唯一拥有模型/工具循环。截止、输出、步数及显式每Run额度在实际调用前/流中检查，未知usage不转换为0或费用。每Run授权不冒充旧Hosted全局扣次账本，后续入口迁移必须连接真实事实源。

取消提交CANCELLING后才Abort，本实例按Run串行结算；未确认迭代器停止则Step UNKNOWN、Run失败，迟到结果不得改写。仅支持当前文本/只读技能，不把中断网络称为有副作用工具撤销或供应商退款。最终正文Checkpoint与Run终态同事务保存，避免引入尚未完成的公共message协议；连续增量写入/旧协议桥仍归M1-10～12。

412项回归、类型及构建通过，双人内部组合已使用实际服务领取/结算。开关/生产入口未迁移，真实模型与G1未通过，不能据此进入M2。[契约](run-controls.md) · [验收](../validation/m1-controls.md)

## ADR-016：已提交输出为协议事实源，终态消息与Run事件原子提交

2026-12-03，M1-10～12。沿用已有事件schema/Reducer，80ms或4096 UTF-8字节合并正文，每次delta与streaming Checkpoint同事务，提交后推进偏移；刷新回放不读取模型内存。streaming明确不是自动续跑点。

Repository.commit保留单事件能力，新增唯一受限message.completed/run.completed二元组及终态Checkpoint，避免暴露半完成状态；版本按CAS事务增加，seq按事件数增加。取消人另外记录，不改变Run.actorId。旧协议组件只输出白名单正文/公开摘要，Hosted业务rev通过幂等领域投影取得，不由Run seq伪造；Local UIMessage明确调用锁定SDK的writer.setOutcome，未知结果不能冒充成功。

428项回归、类型/构建通过，真实Hosted业务行/原SSE HTTP回放与SDK parser、强杀恢复均有证据；生产入口仍未切换，后续M1-13起接入真实额度/鉴权/历史和取消。G1及真实模型未完成。[契约](output-events.md) · [验收](../validation/m1-output-events.md)

## ADR-017：按业务占位行固定执行路径，复用原额度及Room协议

2026-12-03，M1-13～15。Hosted开关1显式迁移独立Harness表，个人普通聊天/明确@AI接入同一Runtime；0及其他触发保留旧路径。启动配置固定，创建占位行时记录执行路径，已存在用户clientId不再次提交；主动retry创建新AI行/Run。HTTP clientId、内部AI绑定请求ID、Run seq和业务rev分别承担不同职责。

复用原成员/私人分支/模型选择、消息与次数预占事务、每日/全站账本及原SSE。每次持久提交再经旧Adapter投影；历史与重连从已提交Checkpoint取正文。原始公开reasoning不当摘要，技能参数与凭据不广播；结构化操作建议须严格验证，默认空文本仍失败。真实停止者和重试操作人分别归因；服务器停服为interrupted失败。

已执行真实入口新旧同输入、切回/重启、无权及撤权、技能/图像等mock网关回归。硬崩溃/撤权后的未终态Run不自动重跑，业务仅收敛已提交前缀；通用恢复、真实模型及G1仍未完成。无新依赖/执行框架，无生产部署。[接入](hosted-runtime.md) · [验证](../validation/m1-hosted-entry.md)

## ADR-018：Hosted前端以外部状态Runtime投影旧协议

2026-12-03，M1-16～18。沿用Room HTTP/SSE、业务rev和原Composer/pending/分支服务；ExternalStoreRuntime与ThreadPrimitive.Messages只呈现服务端DTO，不创建第二条模型/消息执行链。无服务端绑定的SDK助手占位不显示。状态来自真实Run提交，业务终态优先于待恢复Run，计时不猜进度；更高rev的状态帧不抹正文，终态以持久值为准。

按现有对话与工作区设计局部完善错误恢复/停止反馈；SDK按需加载，未新增依赖或配置层。445项回归、类型/构建和0/1各11项实际Chrome检查通过。用户随后授权的3次真实Qwen调用满足M1-20，不将mock视觉检查当作真实模型浏览器联调或G1通过。[投影契约](chat-projection.md) · [UI验收](../validation/m1-chat-ui.md) · [真实模型](../validation/m1-real-model.md)

## ADR-019：M1观测与多人验收保留原消息边界

2026-12-03，M1-19、21～24/G1。复用原Hosted消息data，而非增加观测服务/表；新旧生成仅保存数值与路径组成的executionMetrics，不传正文、工具、凭据或原始错误。首模型产出与首正文分开，只有完整且各步真实报告的outputTokens才提供合计，失败/取消保持未知。错误率按业务终态由基线脚本计算，主动注入不能称线上故障率；同输入实测不预设性能提升。

前端保留Timeline/Composer/visualViewport，内容ResizeObserver配合已有滚动意图，续流不抢阅读位置；发送锁处理同轮连续操作。公共发起者与状态沿用服务端actor/room/水位；以两个独立登录上下文实际UI并发、第三账号拒绝和真实SQLite归因验收。Run不拥有作品采用权，不新增执行循环；通用Run API/Worker/租约/resume留M2。[最终结果](../validation/m1-final-gate.md)
