# M1 开发交接

最新（2026-12-03）：M1-01～24及G1-1～5已完成，权威结果见[最终G1验收](../validation/m1-final-gate.md)。447/447回归、类型/构建通过；新旧Chrome分别16/14项、合计31张截图；新增14次可控新旧延迟/用量基线，真实模型沿用已通过的3次Qwen请求，本批未追加收费调用。默认开关0、Local保留旧链路；M2尚未开始，硬崩溃/撤权后的Run收敛、Worker/租约与恢复留给M2。未提交/推送/部署，远端7548e1a（比HEAD多2提交）按用户约定暂不合入。此前各批记录保留时点状态，以此最终报告为准。

最新（2026-12-03）：M1-16～18通过445项回归、类型/构建和开关0/1各11项真实Chrome检查，Hosted个人/工作区采用assistant-ui投影，服务端仍为事实源，[本批验收](../validation/m1-chat-ui.md)。随后用户提供并明确授权真实网关，3次qwen3.7-plus实际Hosted调用通过，M1-20可勾选，[真实验收](../validation/m1-real-model.md)。凭据未写文件/环境/仓库，临时数据库/服务已清理。下一步M1-19与21，再按22～24完成多人界面/G1；不要重复收费验证已通过场景，不把停止未知用量当0。未经指令不提交/推送/部署。以下为各批历史交接。

最新（2026-12-03）：M1-13～15接通Hosted个人普通聊天与明确@AI的真实HTTP/SQLite/SDK/原SSE链路，[契约](../architecture/hosted-runtime.md) · [验收](../validation/m1-hosted-entry.md)。默认0、Hosted1显式迁移/启用、Local1拒绝。后续M1-16～18接现有前端投影并验收普通用户交互/状态；不重复迁移本批已接通路径，也不因此关闭M1-20、22～24或G1。HEAD仍5782d98，远端4ad4c63作品UI提交按用户指令暂不合入；此前全部未提交改动保留，不自动提交/推送。以下为历史交接。

M0已按v2清单原阶段范围完成，G0证据在[最终验收](../validation/m0-final-gate.md)。本文件在M0提交/合并时交付；实际提交与合并SHA以远端main和PR记录为准。这里没有宣称已经实施M1。

后续进度：M1-01～03已在feat/m1-model-executor实现并通过360项回归、check:harness和build，[本批验收](../validation/m1-model-adapter.md)与[模型协议](../architecture/model-adapter.md)为最新依据。尚未提交/推送、接入Runtime或关闭G1；下文保留M0交接时点的范围与风险。

2026-12-03续批完成M1-04～06，385项回归/类型/构建通过：[submit、技能循环与ContextBuilder验收](../validation/m1-admission-loop.md)。仍未提交/推送；下一批M1-07～09限制/取消/错误分类，之后补事件与协议桥再迁移入口。当前仅submit入队和内部SDK消费，未实现生产Worker/完整Runtime；不得将组合测试当作M1-22～24或G1通过。

同日再续批完成M1-07～09，412项回归/类型/构建通过：[受控执行与取消验收](../validation/m1-controls.md)。当前已有内部executeRun/cancel及终态正文Checkpoint，SDK唯一LoopOwner不变；无生产HTTP/SSE迁移、全局额度接入或连续增量恢复。下一批M1-10～12输出事件/旧协议桥/增量持久化；G1与真实模型仍未验收，未经指令不提交/推送。

同日M1-10～12完成，428项回归/类型/构建通过：[输出事件与协议验收](../validation/m1-output-events.md)。已提交增量可回放/刷新恢复，成功message/Run事件同事务；Hosted Adapter必须绑定真实业务行及幂等projectMessage，Local SDK需通过writeUIMessageBatch显式setOutcome。下批M1-13～15接入口/额度/历史查询与切换对比；生产入口、真实模型、G1仍未验收，streaming Checkpoint不能自动续跑，不自动提交/推送。

## 项目与目标

CoCraft是受《我的世界》创造模式和Git启发的多人AI共创沙盒。共享建造、权限、公共状态、版本和贡献始终是约束，不能退化为个人聊天加分享，也不以堆叠Agent框架代替双人纵向验证。

实际开发副本位于harness的`worktrees/cocraft-m0`，远端Smart-Power99/CoCraft；harness根不是Git仓库。原`repos/CoCraft`及`worktrees/cocraft-main`有其他未提交内容，不覆盖、不重置、不从中混入功能。（2026-12-03 注：repos/CoCraft 时名 repos/we-family，其未提交 rooms 改动当日已按用户指示丢弃，main 干净=8b3c52a；cocraft-main 仍有未提交内容。）M1先核对实际状态、fetch最新main，再从最新main建立专用分支；不要把原M0基线f3e8c63误作合并后的起点。

## 必须先读

1. harness根AGENTS.md、docs/start-here.md、docs/projects/we-family.md、gotchas/open-questions；目标目录若有更具体指令也要读取。
2. 仓库根`CoCraft_多人AI共创沙盒_开发清单_v2.md`、README、package.json、pnpm-lock.yaml与实际数据库schema。
3. [最终验收](../validation/m0-final-gate.md)、[现状调用链](../architecture/current-flow.md)、[函数迁移表](../architecture/function-migration.md)、[ADR](../architecture/harness-adr.md)。
4. [数据与端口](../architecture/harness-contracts.md)、[状态机](../architecture/harness-state-machine.md)、[持久化](../architecture/harness-persistence.md)、[回放/隐私](../architecture/harness-replay-privacy.md)、[双人领域契约](../architecture/co-creation-domain.md)、[备份回退](m0-backup-and-rollback.md)。

历史报告中的未完成/G0状态反映当时批次，最新状态以m0-final-gate为准。current-flow描述原main产品调用链，后续新增的Harness没有自动接入产品，不要把“文件存在”当作真实Runtime已运行。

## 已实现与兼容边界

- 沿用Node ESM、SQLite、Zod/JSDoc、AI SDK、LiteLLM、React/Vite、assistant-ui；M0没有引入依赖或改变锁文件。SDK实际方法必须核对锁定版本和官方来源，不照抄其他版本示例。
- Harness schemas、Run初始化、安全错误、Run/Step/Tool状态机、五类挂起/恢复守卫、实体UNKNOWN核验、SQLite原子CAS/幂等、事件/Checkpoint存储、纯Reducer、强制同步存储授权、仅元数据观测都已实现并测试。
- AgentRuntime与ModelExecutor仍是契约；没有执行器、RunManager、Worker或自动模型续跑。旧Hosted/Local及独立auto-summary模型链继续运行。
- migrateHarness显式调用、独立harness_migrations版本1；Hosted user_version仍10，启动不会自动新增Harness表。通用存储不导入Hosted业务表。不得在未经副本验证时改变真实库。
- createSQLiteRepositories必须显式同步authorize；create在拿写锁后复核，commit读取当前Run后授权，事件/Checkpoint读取也检查。测试允许策略不能复制成生产默认放行。
- RunInput的scope包含session/room/visibility/roomContextRevision，room与水位成对；actor来自可信上下文。taskId无当前Task事实源；artifactId映射作品根，baseVersionId映射具体版本。schema只验形状，真实存在性/权限/根归属仍须应用核实。
- Run只产候选或执行审计，不直接拥有作品采用权。私人消息树、作品版本树、Run根父树和Checkpoint分开；公共Room游标与Run seq分开。
- HARNESS_ENABLED=0/缺省保留旧链路；1明确拒绝且不建/改库，不能静默fallback或谎称已启用。M0-07/26验收开发保护/副本迁移恢复/旧入口回退；真实新旧运行比较仍在M1-15/G1-4，不能因M0勾选而跳过。

## 已知产品差距

采用没有expected-head/CAS，两个旧快照采用均可能成功，最终以最后提交为准；自动总结会自动采用；旧在途生成在成员移除后仍可能写公共候选；SSE是当前消息行回放，非完整不可变业务日志；贡献manual/auto分类粗糙。M0基线明确记录这些行为，没有假报修复。

成员移除会断流并阻止新公共请求，历史贡献保留；其既有私人工作区副本仍归本人，不能因此重新访问父房间。房间水位不是权限版本、采用head或可完全重建的历史快照。

结构化凭据与注册密钥值会被阻断；任意未知自由文本密钥不能通用识别。生产适配器必须核实输入来源、注册活动凭据、裁剪公共事件，禁止广播私人工具参数/提示词/原始推理。Local旧凭据存储未迁移。

## M1 首批范围

先完成M1-01～03：优先抽取现有模型创建/请求转换逻辑，适配LiteLLM和当前锁定AI SDK，实现满足现有ModelExecutor端口的单步调用；用测试接通实际输入、模型适配、统一增量/工具请求/公开摘要/结束原因/usage/安全错误输出。复用项目现有模拟网关与测试工具，不引入无明确必要的框架、通用配置层或另一套循环。

读清Hosted个人/公共群聊使用不同模型创建路径，Local图片生成/编辑与Hosted上传/视觉路径不同；保留原导出与调用方，先抽取再逐步接入。保留供应商必须回传的协议字段并限制可见性，不将原始思考直接当公开摘要。缺失usage保持未知，不伪造0或费用结果。超时/取消/认证和上游失败必须明确可观测，不吞错或假成功。

首批先交付可验证的适配器闭环，再按清单进入RunManager、循环、协议/入口迁移及明确@AI的双人切片。不要为完成首批提前改聊天UI、采用行为或创建未接入的运行框架。新旧执行切换必须用真实已接入路径验收，单开关或模拟类不够。

每次小变更先说明ID、实际文件、兼容策略；执行相关定向测试并维护完整基线/ADR。真实通过才勾选，失败/未知/未完成如实记录。M1-20要求真实模型联调，M0只用了本机模拟模型，不能据此关闭该项或整个G1。未通过G1不进入M2。

## 验证与提交约束

当前可复用基线：Node26.0.0、pnpm11.25.0，完整340/340测试、check:harness和build通过；最低Node24、真实模型/S3/生产量、真机/桌面包未验。完整测试需要允许本机HTTP/SSE监听；listen EPERM应区分权限故障和产品回归。

```sh
pnpm test
pnpm check:harness
pnpm build
```

测试在server/test，双人hosted-m0/hosted-m0-domain、隐私harness-privacy、强杀恢复harness-recovery及24组harness-replay均保留。check:harness只覆盖schema/JSDoc消费者，不等于整个服务端JS类型检查。构建有既有>500kB chunk提示。修改harness项目文档/链接后在harness根make audit；当前4条警告均为其他项目既有项。

用户已授权M0分支提交、推送、合并及新会话启动M1；该授权不自动延伸为M1每批提交、推送、合并或部署。M1先实施、验证并提供可审阅交付；未经新指令不自动提交或推送，不操作生产数据库，不覆盖用户修改，不暴露密钥。涉及UI样式才执行项目taste→impeccable流程，纯适配器不做无关UI改版。
