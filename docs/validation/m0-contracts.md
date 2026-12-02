# M0-08～M0-14 验收记录

2026-12-02。继续使用独立副本 `worktrees/cocraft-m0`、分支 `chore/m0-audit-baseline`，基线 `f3e8c63`。开始前 `git fetch origin --prune` 成功，`HEAD...origin/main` 为0/0；未提交内容是上批交付，原位继续，无 pull/reset/自动merge，也未触碰其他副本。未提交或推送。

## 实施范围与验收

| ID | 状态 | 实际证据 |
| --- | --- | --- |
| M0-08 | 完成 | harness 的 core/schemas/models/events/persistence 都有被测试使用的契约，核心依赖图排除 Hosted/Local、SQLite、模型 SDK |
| M0-09 | 完成 | 九类数据的 Zod/JSDoc 定义，含严格事件封装、可序列化校验和状态域；未实现状态转换 |
| M0-10 | 完成 | AgentRuntime 五方法及命令/查询分类，输入验证、JSDoc编译期消费者与反例；没有伪造运行时实现 |
| M0-11 | 完成 | 四个依赖端口和 RuntimeDependencies；存储查询、模型请求/输出校验，明确事务和凭据注入责任 |
| M0-12 | 完成 | createRun 绑定可信actor、触发、Agent版本/独立快照及执行树引用；拒绝客户端伪造身份和额外配置密钥；父子不扩大可见性 |
| M0-13 | 完成 | 八类MessagePart，旧text转换和parts一致性；原始reasoning拒绝、客户端审批/工具结果拒绝 |
| M0-14 | 完成 | allowlist安全错误、retryable、内部trace及cause、公开投影测试；旧错误协议不改 |

契约说明与逐文件职责见 [Harness契约](../architecture/harness-contracts.md)。上批审计和函数迁移表继续作为事实基线，不改写上批测试数量。

实际文件：

- 新增 `server/src/harness/schemas/contracts.mjs`；`core/run.mjs`、`core/runtime.mjs`、`core/errors.mjs`；`events/contracts.mjs`、`persistence/contracts.mjs`、`models/executor.mjs`。
- 新增 `server/src/shared/model-options.mjs`，从 `shared/litellm.mjs` 抽取原推理档位，并保留重导出。没有复制第二份枚举。
- 新增 `server/test/harness-contracts.test.mjs`、`harness-ports.test.mjs`、`types/harness.ts`；根 `package.json` 增加 `check:harness`，复用现有TypeScript。
- 新增本报告和契约文档，更新ADR、README及v2清单。harness项目文档和inbox更新本批发现。

## 测试与兼容结果

| 命令 / 检查 | 真实结果 |
| --- | --- |
| 第一小步 `node --test test/harness-contracts.test.mjs` | 6/6通过 |
| 新契约 `node --test test/harness-*.test.mjs` | 12/12通过，0跳过；包括依赖图、私有范围、身份、密钥白名单、事件与模型边界 |
| 首次 `pnpm check:harness` | 退出1，两个TS2339：事件联合载荷未在类型层收窄；已添加字段守卫修正 |
| 修正后 `pnpm check:harness` | 退出0；JSDoc端口及编译期消费者通过，3个 `@ts-expect-error` 反例均生效 |
| `pnpm test`（允许本机HTTP监听） | 退出0，**98/98通过**，0failed/cancelled/skipped，约14.67秒；原86项+本批12项 |
| `pnpm build` | 退出0，server bundle、web typecheck、Local/Hosted构建通过；沿用 >500kB chunk 提示 |
| `git diff --check` | 退出0 |
| CoCraft文档本地链接检查 | 8个文档、27个本地链接，全部存在 |
| harness `make audit` | PASSED，33个Git仓库、577个本地Markdown链接；4条既有范围外警告保持不动 |

测试日志在本机 `/private/tmp/cocraft-m0-contracts-test.log`、构建日志 `/private/tmp/cocraft-m0-contracts-build.log`。原依赖版本和锁文件未变。未修改Hosted/Local路由、数据库schema、消息协议、UI或现有生成行为。新契约只由初始化函数、运行时边界校验及测试消费，不宣称接入线上链路。

调研复用：核对了已安装Zod及官方 [GitHub仓库](https://github.com/colinhacks/zod)、[API文档](https://zod.dev/api)，沿用项目已有 strictObject、discriminatedUnion 和 JSDoc推导；未引入第三方Agent框架或新依赖。一个探测Node类型依赖的shell glob因无匹配退出1，后续使用不依赖Node声明包的接口编译检查，没有为此新增包。

## Gate与下一批

M0-07继续部分完成：禁用态开关及备份已验收，新执行器切换不存在。G0全部保持未勾选；schema状态枚举不等于状态机，checkpoint结构不等于崩溃恢复，事件结构不等于已提交事件日志，端口注释不等于权限/事务已落实。

下一批仅 **M0-15～M0-19**：纯状态机、挂起原因、版本与终态/CAS规则、取消优先、Step/ToolCall生命周期，以及合法/非法转换和竞态的确定性测试。先复用本批Run/事件/错误契约，不接入聊天、不做生产migration或UI；M0-20～26的实际持久化以及27～31共创契约仍需依序完成，G0通过前不进入M1。

风险与未验证：配置快照拒绝未知凭据字段，不保证任意用户文字没有秘密；核心schema不替代鉴权；真实模型、最低Node24、生产库、S3、浏览器UI未验证。本轮没有新增数据库操作，采用无CAS/自动总结自动采用/运行中撤权等既有风险仍按上批ADR保留。
