# M0-15～M0-19 验收记录

2026-12-02，Node26.0.0/pnpm11.25.0。分支 `chore/m0-audit-baseline`，基线f3e8c63。开始前fetch成功，HEAD...origin/main为0/0；保留前两批未提交内容，没有pull/reset、提交、推送或操作用户数据库。

## 任务结果

| ID | 状态 | 验收证据 |
| --- | --- | --- |
| M0-15 | 完成 | 8态Run显式转换，终态无后继；64个状态×命令组合，非法直接recover拒绝 |
| M0-16 | 完成 | 审批/输入/外部任务/重试/预算五类原因，checkpoint与证据归属检查；预算无有效授权时明确FAILED；过期/拒绝审批、外部失败终止 |
| M0-17 | **部分完成，不勾选** | 版本前置检查、终态保护、取消优先及两种同版本命令交错通过；真实Repository尚未实现，数据库原子CAS不能在本批宣称通过 |
| M0-18 | 完成 | Step/ToolCall独立7态、version、明确取消确认与UNKNOWN核验规则；两个生命周期共112个状态×命令组合 |
| M0-19 | 完成 | 合法/非法转换、重复完成、两种取消/完成交错、五种等待、过期/跨Run旧审批、预算、checkpoint、已知/未知外部结果等确定性测试 |

详细行为和边界见 [状态机说明](../architecture/harness-state-machine.md)。接口与数据基础仍见 [契约](../architecture/harness-contracts.md)。

## 实际变更与兼容

- 新增 `server/src/harness/core/state-machine.mjs`：纯Run/Step/ToolCall转换，不创建内存生产仓库或假Runtime。
- 新增 `server/src/harness/schemas/transitions.mjs`：严格命令、可信恢复证据和显式时钟。
- 修改 `schemas/contracts.mjs`：Suspension、UserMessage、独立Step/ToolCall状态与version、Run状态/原因/错误不变量；`core/run.mjs`初始化null挂起原因；`core/errors.mjs`增加安全错误；`core/runtime.mjs`复用UserMessage，防止恢复输入伪造审批。
- 修改 `events/contracts.mjs`：挂起原因、失败错误/trace绑定及新增步骤状态事件；未接入实际SSE。
- 新增 `server/test/harness-state-machine.test.mjs`；调整已有契约构造器、核心依赖图、编译期消费者。本批沿用现有测试命令和全部锁定依赖。
- 更新清单、README、ADR及文档，harness项目文档/inbox同步记录。没有更改现有Hosted/Local执行逻辑、数据库schema或无关UI。

第一小步完成状态/schema增量后，原12项契约测试和 `pnpm check:harness`通过；第二小步加入矩阵与恢复/竞态测试，单独191项通过。收尾增强过期审批终态断言（显式采用不回退的时钟），并修正非法Run的trace不能在校验前进入安全错误构造，补充对应边界测试后复验。

## 真实验证结果

| 命令 | 结果 |
| --- | --- |
| `node --test test/harness-state-machine.test.mjs`（server目录） | **191/191通过**，0失败/跳过；包括10个顶层测试和181个子测试，其中64个Run矩阵、112个实体矩阵及5个恢复原因 |
| `pnpm check:harness` | 退出0，检查接口/schema和编译期消费者，5个预期类型错误反例生效；不等于整个核心JS静态类型检查 |
| `pnpm test`（允许本机HTTP监听） | **289/289通过**，0failed/cancelled/skipped；首次约14.81秒，收尾边界修正后最终复验约13.70秒；之前98项与本批191项合计 |
| `pnpm build` | 退出0，server bundle、web类型及Local/Hosted构建通过；保留原 >500kB chunk 提示 |
| `git diff --check` | 退出0 |
| 文档本地链接检查 | 10个文档、36个本地链接，全部存在 |
| harness `make audit` | PASSED，33个Git仓库、582个Markdown本地链接；4条既有范围外警告保留 |

日志：本机 `/private/tmp/cocraft-m0-state-unit.log`、`/private/tmp/cocraft-m0-state-test.log`、最终 `/private/tmp/cocraft-m0-state-final-test.log`、`/private/tmp/cocraft-m0-state-build.log`。完整回归包含原双人、私有隔离、作品、Skill、生图和备份测试，均使用临时库/模拟网关。

## 未完成项、Gate与下一批

不把矩阵子测试计作20组事件回放；本批没有EventStore/Reducer或持久化恢复。G0全部未勾选，Harness不开启。M0-07的新旧执行器切换仍待真实Runtime；M0-17的存储CAS留待下一批补齐。

下一批范围 **M0-20～M0-23，并闭合M0-17**：基于现有Hosted v10做独立增量持久化，建立Run/Step/ToolCall/Event/Checkpoint等价结构、主体/会话隔离幂等键和索引；实现Repository、原子expectedVersion条件更新以及Run+事件事务，验证同一基线并发提交只能成功一次。先在临时新库/旧库副本验证，不接入聊天，不进入M1。

之后仍需M0-24～26的回放/观测/升级恢复及27～31多人共创契约，再评估G0。旧版采用无CAS、自动总结自动采用、已运行任务撤权等产品风险没有在本批改变；本状态机的CAS规则也不能解决房间采用冲突。

未验证：真实数据库跨进程竞争、真实模型/外部工具、生产数据、最低Node24、S3和浏览器UI。证据中的authorizedBy/confirmationId只是可信服务记录引用，实际鉴权与外部结果查询必须由后续领域服务/适配器负责。
