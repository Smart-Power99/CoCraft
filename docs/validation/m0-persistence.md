# M0-20～M0-23 持久化验收

2026-12-02，Node26.0.0/pnpm11.25.0，`chore/m0-audit-baseline`，基线f3e8c63。fetch成功，HEAD...origin/main为0/0；保留前三批未提交内容，没有pull/reset、提交、推送或操作真实用户数据库。

## 任务结果

| ID | 状态 | 验收证据 |
| --- | --- | --- |
| M0-20 | 完成 | 显式事务化加表迁移，五类执行表、独立版本1，不改宿主v10；新库/非空v10备份副本/幂等/同名表失败回滚均通过 |
| M0-21 | 完成 | 主体/会话/请求号唯一键、Run/Step/Tool/Event/Checkpoint外键与唯一约束、索引、schemaVersion、时间戳；双进程重复创建只生成一次 |
| M0-22 | 完成 | 条件UPDATE+递增seq、事件和可选检查点/实体同事务；独立读连接只见提交前快照；事件/检查点故障均整批回滚 |
| M0-23 | 完成 | 实际RunRepository/EventStore/CheckpointStore；单Run afterSeq升序分页、跨连接读取及安全错误 |
| M0-17 | **闭合，现可勾选** | 两个子进程先读同一旧快照再并发提交，仅一个成功；取消先提交阻挡完成、完成先提交保留终态；第二个无额外事件 |

说明：[持久化设计](../architecture/harness-persistence.md)。这些是内部存储能力，未挂入聊天或启动，不等于已完成Runtime或权限验证。

## 实际文件与兼容

- 新增`server/src/harness/persistence/migrations.mjs`、`sqlite.mjs`；扩展`persistence/contracts.mjs`，允许原子提交单个Step或ToolCall状态。
- 抽取`server/src/shared/sqlite-transaction.mjs`，`hosted/db.mjs`保留transaction导出，原事务逻辑未改，Hosted user_version仍10且没有自动Harness迁移。
- `core/state-machine.mjs`导出原图校验供存储复用；错误/schema增加storage_busy；事件/schema增加step.created。没有复制第二套状态图。
- 新增`server/test/harness-persistence.test.mjs`、`harness-storage-fixtures.mjs`、`harness-cas-worker.mjs`，更新编译期消费者。所有数据库由测试创建/销毁，子进程有超时和清理。
- 新增设计/本报告，更新清单、ADR、README及harness知识记录。锁文件、依赖、UI、模型调用和旧聊天协议未改。

## 测试真实结果

| 检查 | 结果 |
| --- | --- |
| 第一轮迁移测试 | 2/3通过；一个fixture错误假定Node连接默认关闭外键，实际Node26已开启；显式设置OFF验证拒绝路径后3/3通过，没有改代码绕过检查 |
| 完整持久化定向 `node --test test/harness-persistence.test.mjs` | **14/14通过**，0失败/跳过；含实际文件SQLite和不同PID的子进程 |
| `pnpm check:harness` | 退出0，既有接口/schema及新增实体提交参数类型通过 |
| `pnpm test`（允许本机HTTP监听） | **303/303通过**，0failed/cancelled/skipped，约15.08秒；原289项+本批14项 |
| `pnpm build` | 退出0，server bundle、web类型、Local/Hosted构建通过；保留原 >500kB chunk 提示 |
| `git diff --check` | 退出0 |
| 本地文档链接 | 12个文档、46个本地链接，全部存在 |
| harness `make audit` | PASSED，33个Git仓库、587个Markdown本地链接；4条范围外既有警告保留 |

日志位于本机`/private/tmp/cocraft-m0-storage-unit.log`、`/private/tmp/cocraft-m0-storage-test.log`、`/private/tmp/cocraft-m0-storage-build.log`。完整回归包含原双人私有隔离、作品、Skill、生图、备份与状态机测试。

具体原子性证据：

1. SQLite触发器在事件插入后调用测试观察函数，另一只读连接仍看到旧Run/version和旧事件数量；方法返回后同时看到新值。
2. 在事件插入或Checkpoint插入时注入ABORT，Run/version/seq/事件/Checkpoint全部回滚；去除测试故障后使用同一基线重试，seq无缺口。
3. 两个子进程均准备好旧版本候选后同时收到go：一个提交，另一个conflict；胜者仅产生一个新seq。
4. 单独控制两种先后提交顺序验证取消/完成语义；双进程重复create按唯一键收敛为一条Run和一条created事件。
5. 另一连接持写锁、测试连接busy_timeout=0时返回storage_busy且retryable=true；释放后同版本提交成功，没有假成功或自动重放外部操作。

## Gate与下一批

M0-17本批闭合。M0-07和G0仍未勾选；没有用有序查询或状态矩阵替代G0-2的20组事件回放，也没有以检查点落库宣称崩溃续跑已完成。

下一批仅 **M0-24～M0-26**：基础EventReducer及重复/缺口/乱序回放、trace/parent/usage观测和敏感数据限制、实际新旧库升级/备份恢复与禁用态回退演练。新执行器尚不存在，真实新旧Runtime切换不能伪造验收。之后仍需M0-27～31共创领域与双人契约，再评估G0，未进入M1。

风险与未验证：内部Repository不鉴权，actor/session/room事实源与外部授权由未来应用适配器核实；严格配置字段校验不等于任意文本脱敏。真实生产负载/模型/S3、最低Node24、真实崩溃恢复或UI未验证。Run CAS不替代作品采用CAS，现有自动总结采用与运行期撤权风险仍保留。
