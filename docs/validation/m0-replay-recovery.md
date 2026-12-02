# M0-24～M0-26 回放、隐私与恢复验收

本页保留该批次的335项测试和未完成状态；后续M0-27～31与G0已复核完成，M0-07/26按原阶段范围验收，真实新旧执行比较继续归M1-15/G1-4。当前状态见[最终验收](m0-final-gate.md)。

2026-12-02，Node26.0.0/pnpm11.25.0；同一隔离分支chore/m0-audit-baseline，基线f3e8c63。fetch成功，HEAD...origin/main为0/0，保留前批未提交修改，没有pull/reset、提交或推送。只使用测试创建的数据库和本机模拟端点，没有真实模型或生产库操作。

## 验收结果

| ID | 结论 | 实际证据 |
| --- | --- | --- |
| M0-24 | 完成 | 纯Reducer复用状态图；24组真实SQLite提交序列，顺序/重复/逆序批次终态、水位、usage、消息一致；缺口、在线乱序、冲突重复、跨Run/actor/scope/trace明确失败 |
| M0-25 | 完成，限本批内部存储/观测边界 | 强制同步授权、真实成员撤权及私有隔离；结构化凭据/已注册密钥阻断；trace/root/parent/usage元数据白名单，不输出内容；任意未知自由文本密钥不属于通用识别能力 |
| M0-26 | 部分完成，继续不勾选 | 新库/幂等/非空v10副本迁移已验；完整临时Hosted库+files恢复、WAL、业务和Harness数据一致、事务强杀回滚、禁用态回退通过；无新Runtime，不能验真实新旧执行切换 |
| G0-2 | 通过 | 24组实际持久序列≥20；重复事件不产生重复消息，补尾、过滤、错误、取消与挂起恢复均核对预期 |

[设计与边界](../architecture/harness-replay-privacy.md)。其他G0条目保持现状，G0整体未通过，未进入M1。没有用基础Reducer冒充公共房间事件总线或Worker恢复。

## 文件与兼容策略

| 文件 | 变更与兼容 |
| --- | --- |
| server/src/harness/events/reducer.mjs | 新增三个纯投影函数；不替换旧SSE或UI消息处理 |
| server/src/harness/schemas/observation.mjs | 严格存储访问/观测schema和JSDoc授权类型 |
| server/src/harness/core/persistence-policy.mjs | 显式同步授权、结构化凭据/已知值阻断、仅元数据观测 |
| server/src/harness/persistence/sqlite.mjs | 所有读写强制策略；该内部工厂尚无产品调用方，前批测试调用方均显式补策略，不增默认允许兼容层 |
| server/src/harness/core/errors.mjs、schemas/contracts.mjs | 增加event_gap/event_conflict/sensitive_data安全错误 |
| server/test/harness-replay.test.mjs | 24个子场景+3个父测试，共27项；均使用实际SQLite事件，另测实体、审批、context、作品引用和检查点 |
| server/test/harness-privacy.test.mjs | 3项授权/隐私/凭据测试，真实Hosted成员表，无生产路由变更 |
| server/test/harness-recovery.test.mjs、harness-crash-worker.mjs | 2项恢复测试：事务内独立进程强杀、非空Hosted副本恢复/回退 |
| server/test/harness-persistence.test.mjs、harness-cas-worker.mjs | 既有存储夹具显式提供授权策略 |
| server/test/types/harness.ts | 观测和授权类型消费者，拒绝异步策略、观测内容字段；全部7个预期类型错误检查生效 |

没有修改依赖/锁文件、数据库迁移版本、生产入口、UI、聊天协议或原Hosted/Local行为。既有调用链和迁移建议仍见[调用链](../architecture/current-flow.md)、[函数表](../architecture/function-migration.md)。

## 实际测试结果

| 检查 | 结果 |
| --- | --- |
| server内`node --test test/harness-replay.test.mjs test/harness-privacy.test.mjs test/harness-persistence.test.mjs` | 44/44通过，包含新增跨Run/trace和JSON键顺序断言 |
| server内`node --test test/harness-recovery.test.mjs` | 最终2/2通过；首轮1通过/1失败，原因见下方 |
| 根目录`pnpm test`，允许本机监听 | 退出0，335/335通过，0失败/跳过，约14.23秒；前批303项+本批32项 |
| `pnpm check:harness` | 退出0；检查schema/JSDoc端口消费者，不宣称覆盖全部JS实现 |
| `pnpm build` | 退出0；server bundle、web类型检查、Local/Hosted构建通过，仍有既有>500kB chunk提示 |
| `git diff --check` | 退出0，无空白错误 |
| harness根`make audit` | PASSED：33个Git仓库、592个本地链接，4条既有警告（animal-island-ui核验日期、PixelFluxUsbGrant的3个构建目录） |
| 本批仓库文档相对链接检查 | 15份README/清单/architecture/validation/runbook文档，61个相对链接，无缺失 |

首轮强杀恢复测试失败：测试触发器引用仅存在于已被杀子进程的SQLite函数，重开连接预编译写语句报no such function。修正为重开后先删除该测试触发器，再检查业务前缀、完整性和重试；没有放宽断言或改生产数据库恢复行为。最终两项及完整回归均通过。

24组场景为：普通正文、多段、Unicode、最终补尾、过滤清空、公开摘要、文件/来源/结构化内容、两条消息；创建/排队/运行取消、启动前/部分失败、取消异常；延迟/补充信息/外部任务恢复及外部失败；预算授权/拒绝、审批通过/拒绝。每组断言独立预期终态/正文、DB Run水位和usage，并比较完整投影。没有使用真实模型。

临时日志：`/private/tmp/cocraft-m0-replay-test.log`、`cocraft-m0-replay-build.log`、`cocraft-m0-replay-privacy-unit.log`、`cocraft-m0-recovery-unit.log`。文件可能被系统清理，长期依据为测试源码和本记录。

## 未完成与风险

- M0-07/M0-26：真实新旧Runtime切换尚无可执行实现，禁用态和快照恢复通过不等于该验收完成。
- 授权回调仅为可信应用边界；后续接入必须核实principal/session/成员角色和输入来源，并注册实际密钥。无法可靠检测未知自由文本凭据；没有清理旧数据或改变Local旧配置存储。
- 没有公共Room事件投影、Worker接管、模型续跑、外部副作用去重、长历史压测、真实S3整站恢复或最低Node24运行结果。
- 作品采用无CAS、自动总结自动采用、旧在途任务撤权等既有产品缺口保持可见，不因内部存储授权测试通过而宣称修复。

下一批仅M0-27～31：梳理双人领域关系/权限，定义业务引用与事实源，建立候选冲突、私人隔离、离开/重连基线及共创不变量；仍在M0，不绕过Gate。
