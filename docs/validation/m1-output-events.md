# M1-10～12 验收

2026-12-03，worktrees/cocraft-m0、feat/m1-model-executor。保留本会话前几批全部已知改动；fetch origin --prune后HEAD/origin-main仍为5782d98、左右0/0。未pull/reset、暂存、提交、推送、操作生产或其他工作副本。

## 交付

| ID | 实际文件与结果 | 兼容边界 |
| --- | --- | --- |
| M1-10 | core/run-execution、events/contracts/reducer、persistence契约/SQLite：生成真实message事件，成功终态双事件+Checkpoint原子提交，取消人真实审计 | 复用原schema/Reducer；单事件commit兼容，不把Run seq当Room rev |
| M1-11 | events/committed-reader、legacy-adapters：授权快照、Hosted旧frame/真实DTO业务rev、Local UIMessage chunks/outcome | 领域终态投影必须幂等；未切换生产HTTP/SSE入口 |
| M1-12 | events/output-buffer、streaming Checkpoint：80ms/4096字节合并、定时/尾部flush、强杀后已提交前缀恢复 | 不声明未flush内存、自动模型续跑或M2恢复已实现 |

[详细契约](../architecture/output-events.md)。现有hosted-m1-admission双人组合增加实际业务AI行终态投影、原Room SSE HTTP回放、旁听读取和真实无权账号拒绝；未增加新的生产route或改UI。

## 验证

Node26.0.0、pnpm11.25.0。锁文件SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73，无新依赖、表/schema迁移；Hosted user_version及harness_migrations不变。Checkpoint枚举新增streaming，旧数据和单事件调用兼容。

新增16项：输出持久化9项、协议Adapter7项；补充现有双人组合及旧终态故障断言。原来终态失败时Checkpoint=null的断言改为已有streaming正文，仍要求Run非终态和无虚假完成。UIMessage Adapter与writer/outcome已纳入实际类型消费者，非全部服务端JS类型检查。

| 检查 | 结果 |
| --- | --- |
| 输出/旧协议/双人定向 | 17/17通过 |
| 最终pnpm test，允许本机HTTP/SSE | 428/428通过，0失败/跳过，约17.03秒；前批412+本批16项 |
| pnpm check:harness | 退出0，实际执行服务、buffer及UIMessage Adapter/writer/outcome消费者通过；不代表全部服务端JS类型检查 |
| pnpm build | 退出0，server及Local/Hosted构建通过；既有>500kB chunk提示保留 |
| 文档/清单与harness审计 | make audit通过：33仓库、620本地链接，保留4条其他项目既有警告；本仓15份文档113相对链接有效，清单仅M1-01～12勾选、G1未勾选，git diff --check通过 |

新增验证：UTF-8阈值、无新token定时flush、终态尾部、取消/失败部分内容、公开摘要/实际usage、私人工具参数不入事件、delta事务失败回滚、终态pair第二事件失败完整回滚、错序/多事件/Checkpoint不一致/跨Step引用拒绝、500+事件分页与中途撤权、真实子进程SIGKILL后新连接完整性及已提交前缀恢复。

协议验证：初次snapshot与后续delta、并发重读去重、SDK真实parser的完成/失败/停止outcome、重连不重复前缀、operation中途不暴露正文、Local隐藏推理/工具参数、投影后撤权、换主体/跨Room拒绝、UNKNOWN终态审计不重复消息。双人组合还以真实Hosted SQLite持久化业务DTO，成员/旁听与重连不重复终态写，原Room SSE通过HTTP按真实业务rev回放，无权实际账号403/not_member，私人工作区标记不广播。

## 开发中失败与修正

- 旧终态故障测试原本期待无Checkpoint，增量持久化后正确存在streaming快照；改为验证已提交正文保留且不伪造终态。
- 协议初测发现锁定SDK只写finish/error chunk时onEnd.outcome仍是unknown；核对发布包writer.setOutcome后补真实适配，完成/失败/停止三类均通过parser，未把unknown当成功。
- 首轮完整回归的新增无权账号负例误期待公共Room返回404；真实旧契约为403/not_member。修正测试预期，不改产品权限或吞掉失败，再执行最终回归。

## 未完成与风险

M1-13～24、真实模型M1-20、M1-15/G1-4和全部G1未完成；HARNESS_ENABLED=1仍拒绝，不进入M2。当前原子Run事件与业务消息投影是两个事实源的显式适配，生产接入时仍需将真实业务鉴权/额度/placeholder映射/停止者/HTTP历史与发送连接起来，避免重复执行。projectMessage不能复制测试放行策略或重复分配业务rev。

崩溃仅保证已提交前缀可读，streaming快照不是安全续跑点。写库故障或撤权可导致Run留在RUNNING/CANCELLING并明确报错，未提交文本不发布；无跨进程控制器、恢复调度或自动重跑。最低Node24、真实模型、S3、生产规模和真机未验，本批无UI改动。既有采用/自动总结/旧在途撤权/Room行回放风险保持。
