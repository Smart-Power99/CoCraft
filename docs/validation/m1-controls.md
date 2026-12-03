# M1-07～09 验收

2026-12-03。延续worktrees/cocraft-m0、feat/m1-model-executor内本会话前两批未提交成果。重新git fetch origin --prune后，HEAD/origin-main仍为5782d98、左右提交数0/0；未pull、覆盖、暂存、提交、推送或操作生产。

## 交付范围

| ID | 文件与结果 | 边界 |
| --- | --- | --- |
| M1-07 | core/execution-policy.mjs、models/ai-sdk-adapter.mjs：单步/总期限、步数、正文/推理/工具参数上限、token请求上限与显式每Run额度 | 额度是可信授权硬上限，不伪造实际usage/费用，不新增每日额度账本 |
| M1-08 | core/run-execution.mjs：QUEUED CAS领取、控制器桥接取消命令、Step状态、最终Checkpoint与Run终态原子提交、未确认UNKNOWN | 只支持文本/现有只读技能；无外部写工具、跨进程取消或Worker/崩溃恢复 |
| M1-09 | models/errors.mjs、core/errors.mjs、schemas/contracts.mjs统一安全错误；适配器使用结构化证据分类 | 原Hosted/Local HTTP/SSE错误未改；未知供应商code不猜测、不透传 |

RunManager.submit保持原行为。既有hosted-m1-admission双人组合由手工状态转换改为调用真实createRunExecution，使用同一SQLite和实际SDK/本机网关完成领取/执行/结算。仍是内部组件组合，不是新HTTP入口或公共SSE迁移。[契约与限制](../architecture/run-controls.md)

## 测试与环境

Node26.0.0、pnpm11.25.0；pnpm-lock.yaml SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73。无依赖/数据库schema/生产数据/UI变化。

新增27项：harness-run-execution 11项、harness-execution-model 16项；原HTTP500模型端口断言按M1-09新语义从model_error改为model_provider，仍验证安全文案与零自动重试。类型消费者纳入实际执行服务并核对cancel签名；核心依赖图纳入执行服务，禁止引入Hosted/Local、SQLite或模型SDK。

| 检查 | 结果 |
| --- | --- |
| 真实SQLite控制与取消定向 | 11/11通过 |
| 真实SDK/本机HTTP限制与分类定向 | 16/16通过 |
| pnpm test，允许本机HTTP/SSE | 412/412通过，0失败/跳过，约15.97秒；前批385+本批27项 |
| pnpm check:harness | 退出0，实际模型、RunManager和执行服务类型消费者及cancel签名通过；不代表全部服务端JS类型检查 |
| pnpm build | 退出0，server与Local/Hosted构建通过；既有>500kB提示保留 |
| git diff --check | 退出0，无空白错误 |
| 文档相对链接/清单 | 14份文档102个相对链接无缺失；仅M1-01～09勾选，M1-10起及G1未勾选 |
| harness make audit | PASSED，33个Git仓库615个本地链接；4条其他项目既有警告 |

验证覆盖：领取/完成/queued取消、完成与取消优先、无权与旧版本取消不Abort、另一实例不能假称控制运行、未确认Step UNKNOWN和迟到结果不写库、领取与Step启动之间取消、Run期限、输出有限前缀、length/过滤失败、空回复/绕过beforeModel失败、额度重查与上调不扩大、终态事务故障不假成功。

实际SDK链覆盖单步与Run超时关闭HTTP、第二步独立计时、80/20 token请求钳制、只授权一步无第二请求、零额度无请求、正文/隐藏推理/工具参数输出上限、真实取消及部分正文终态保存、401/403/429/502/上下文/过滤/未知code/网络cause分类、安全错误及不自动重试。双人组合继续验证成员归属、同号分别入队、私人上下文隔离、旁听拒绝与移除后拒绝，采用记录不变。

## 开发验证记录

- 扩展SDK onAbort时TypeScript将reason识别为unknown，直接取name的初次check失败；改为DOMException类型收窄后通过，并用真实step超时验证model_timeout。
- 首轮完整410项通过后，复核补上领取后/Step启动前取消的守卫及测试，避免取消后读取额度；再补工具参数delta上限，避免仅限制正文/推理。最终以收尾412项为准，不把前轮通过冒充最终代码结果。
- 真实正文取消采用迭代器消费后的显式屏障，不依赖sleep或额外模型请求制造时序。

## 尚未完成

M1-10～24、M1-15/G1-4、M1-20真实模型与全部G1保持未完成。新受控服务尚无生产HTTP/SSE入口；最终正文仅在终态Checkpoint持久化，不代表连续增量恢复或完整消息投影。存储终态事务失败会显式报错，未提交正文没有崩溃恢复保证。只有当前实例能桥接自己的控制器；Step UNKNOWN保留，不宣称外部写操作撤销。

每Run额度授权尚未接入旧Hosted每日额度事实源，不是新增全局计费系统；应用迁移时必须绑定可信授权/预算及同步存储策略，不能复制测试放行策略。最低Node24、真实模型、S3、生产规模、真机未验；构建既有>500kB提示保留。采用无CAS、自动总结自动采用、旧在途撤权与Room SSE当前行回放等既有产品风险保持，不进入M2。
