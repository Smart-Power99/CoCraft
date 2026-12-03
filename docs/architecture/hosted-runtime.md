# Hosted Runtime 接入与切换

M1最终补充（2026-12-03）：M1-01～24及G1通过，[验收与边界](../validation/m1-final-gate.md)。Hosted应用组合为本阶段实际Runtime，通用resume/Worker/API尚未实现。新旧生成终态附带白名单data.executionMetrics：path、durationMs、可观测firstTokenMs/firstTextMs与完整已报告outputTokens；失败/取消或缺失用量不填零。总输出口径可能含推理；时间不是浏览器绘制或供应商分词时间。观测复用原业务data，无新服务/表/依赖。下方“后续未验收”保留接入批次时点。

后续状态：M1-16～18已接Hosted个人/工作区前端投影与真实阶段，[契约](chat-projection.md)。用户另授权qwen3.7-plus，M1-20三次真实调用通过，[真实验收](../validation/m1-real-model.md)。下面为M1-13～15交付时点及当前仍适用的执行边界。

2026-12-03，M1-13～15。[验收记录](../validation/m1-hosted-entry.md)。默认开关仍为0；这次实现开发副本中的真实HTTP/SQLite/网关/SSE闭环，没有操作生产部署或真实模型。

## 执行路径

`readConfig`固定本进程的HARNESS_ENABLED，标准Hosted与dev-hosted入口一致。0/缺省走旧链路，1显式调用既有migrateHarness（版本1），不改变Hosted user_version=10。非法值在创建数据目录/假网关之前拒绝。Local继续显式拒绝1，正常Local用0。

| 触发 | Hosted开关1 |
| --- | --- |
| 个人模型聊天、个人工作区普通对话 | Hosted Runtime |
| 公开房间明确`@CoCraft AI` | 同一个Hosted Runtime |
| 公开房间仅askAi按钮、自动参与 | 旧generate |
| notes、作品operation、建议确认后的操作、独立auto-summary | 原路径 |
| Local | 保留旧路径，1拒绝启动 |

`hosted/ai.mjs`继续负责输入校验、当前成员/写权限、模型与技能偏好、容量、业务消息与额度事务。reserveReply在创建AI占位行时固定`data.execution=harness`，start只选择一个消费者。已有clientId命中原用户行后直接返回，不再触发模型；这在1→0→1切换后仍有效。新路径还校验重放的正文及显式私人技能，同号变更拒绝。旧纯聊天的已有幂等行为保留。

`hosted/harness-runtime.mjs`是Hosted应用适配器：复用ContextBuilder、RunManager.submit、createRunExecution、executeSkillLoop、CommittedReader和Hosted Adapter。RunInput来自已保存的真实触发行，clientRequestId绑定AI占位行ID；HTTP clientId仍负责用户消息幂等，不能把这两个编号混为一个可重新执行的请求。主动retry/regenerate创建新AI行和Run，不新增用户行；公开房主代重试归因到实际操作人，原replyTo仍指向原问题。

认证主体来自业务授权后的账号，不接受客户端指定actor。Run scope分别使用私人session，或真实roomId及组装时水位。配置快照固定实际模型、档位、提示词和技能目录，Agent版本1表示当前适配器契约版本，不伪造管理员配置修订号。连接、fetch、密钥和供应商协议只留执行期内存，不进Run/公共事件。核心仍不依赖Hosted DB或HTTP，也没有新Worker或第二个工具循环。

## 权限、额度与上下文

存储策略在实际同步事务内查询当前账号/成员、scope与写权限；模型步骤、技能、图片读取及输出提交前重检。HTTP/SSE继续用原认证/成员服务，第三方私人访问404，公共非成员403/not_member，只读成员可读公共回复、不能发起。撤权后的迟到正文被阻断；故障清理只保存已提交前缀和安全失败状态。

共享次数仍由原models.sharedUsage/reserve/markOutput/settle及ai_pending_usage、usage_daily作为事实源。用户行、AI占位行、次数预占同一个原事务；个人/全站超额在入库前拒绝；无产出失败退次数，文本/思考/技能参数产出后不退款。onOutput只通知“有产出”，不传原始内容，markOutput只写一次。每Run预算限制不能替代该每日次数账本，也没有把次数称为Token费用；Token只保存供应商实际回报，缺失字段保持未知。

继续复用个人分支/工作区时间线、公开讨论、24k字符预算和最近3条最多4张图。新图片上下文先组装授权文件ID，模型适配器再读取实际本地/S3存储并校验大小、关闭流，图片字节不持久化到Run/Checkpoint。当前S3真实联调仍未做。

新路径在业务入库/广播前阻断当前活动网关及服务/存储密钥值，公共投影继续白名单裁剪。未知自由文本密钥不能通用识别；不得将其描述为自动秘密识别。私人原始reasoning只用于临时状态观察，个人界面保留reasoningStarted，公共新链路不把原始reasoning伪装为批准摘要。工具参数/正文、私人历史、原始网关错误不广播。

## 消息、停止与故障

已提交Run事件经旧Hosted Adapter输出message/delta/reasoning描述，再由原events发送；真实DTO终态、reasoningStarted及SSE message id仍取业务rev。Run seq只用于内部回放。HTTP历史、分支快照及SSE重连读取实际已提交Checkpoint，未flush模型内存不会提前显示。

公开回复复用操作marker/严格建议schema及当前works基线校验，建议元数据只作为待确认操作；Run不采用作品。marker可能跨token，完整建议才解析并检查已知秘密。建议正文不写成公开工具事件。Room仍是当前行回放，不变成不可变Run日志。

用户停止桥接到实际Run.cancel，房主停止他人回复保留实际cancelledBy；最终保留部分正文。正常停服通过AbortSignal中断，Run/业务消息均失败为interrupted，不伪造用户停止者。模型认证、限流等返回安全code/message，正常停止、失败和成功各有唯一业务终态。

与旧路径明确不同的保护：新路径无原始公开reasoning；认证/限流细分安全错误；content-filter以失败呈现，保留此前已提交前缀，不把过滤当成功空回复；默认输出Token上限4096，房间配置可指定既有范围。拒绝文本仍可显示为正文并标记refused。没有测量或宣称性能提升。

Run事件与业务终态投影是两个短事务。第二段失败不会重调用模型；启动恢复或故障清理按已提交终态补投影。硬崩溃时没有终态的Run仍可能留在CREATED/QUEUED/RUNNING，业务行标为interrupted并保留已提交正文；撤权时也可能留下未终态Run。这是显式待M2收敛的状态，不能自动续跑/重放旧执行。终态前仅在内存的建议元数据可能在硬崩溃窗口丢失，正文/终态已提交部分可恢复。

## 回退与后续

先按[备份回退Runbook](../runbooks/m0-backup-and-rollback.md)备份SQLite、files或对象集合及原服务密钥。显式启用会给目标库增加Harness表，必须先在副本验证；本批只操作临时测试库。设回0并重启使用旧链路，不删表、不改user_version、不自动执行旧Run；重放同号请求不新建用户行/Run。旧版本二进制若不支持新字段或输出恢复，仍需另做版本兼容检查，不能把本批源码flag回退等同任意历史版本回退。

M1-16～24及全部G1保持未验收；本批为后续多人UI验证提供实际@AI基础。真实模型M1-20、Node24、S3、生产规模、真机与跨进程恢复未完成。保留旧作品采用无CAS、auto-summary自动采用、旧未迁移在途执行撤权和贡献分类缺口。

继续采用现有[vercel/ai](https://github.com/vercel/ai)与锁定7.0.163，不增依赖。复核[streamText源码](https://github.com/vercel/ai/blob/main/packages/ai/src/generate-text/stream-text.ts)及[官方生成文档](https://ai-sdk.dev/docs/ai-sdk-core/generating-text)；具体调用仍以本地锁定实现为准，沿用maxRetries=0、AbortSignal和唯一SDK工具循环。
