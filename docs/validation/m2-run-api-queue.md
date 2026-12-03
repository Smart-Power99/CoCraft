# M2-01～03 首批验收

2026-12-03。交接副本 `worktrees/cocraft-m0`，开始时 main 干净；执行 `git fetch origin --prune`、`git pull --ff-only`，远端/本地仍为 `8b3c52af7f146f127b26ee057279c54952f198c6`。建立 `feat/m2-durable-runs`；其他副本未操作，无提交/推送/部署，无真实模型费用。

契约与接口见[Run API/持久队列](../architecture/durable-run-api.md)。

## 按任务验收

- [x] M2-01：真实 Hosted HTTP 提交在网关尚未输出时返回202/runId；关闭独立 SSE 后后台完成，查询取得完整提交结果；同号请求返回同一 Run 且模型恰好调用一次。新旧入口共用同一 Runtime。
- [x] M2-02：真实查询、会话列表/keyset分页、SSE回放/Last-Event-ID、授权持久取消；私人跨主体不可访问、公共 viewer 只读、普通编辑不能取消他人、房主可代取消；撤权关闭已连接流并拒绝查询；额外 actor 字段拒绝；每账号6条连接限额。强杀重启后取消意图仍能查询，不伪造执行确认。
- [x] M2-03：新 QUEUED/事件/队列同事务，插入失败整体回滚；优先级选择、owner/token/有效期续租、QUEUED失约重领与 attempt/token 递增、陈旧 Worker 写入/取消确认拒绝；真实两个进程竞争同一SQLite任务仅一人获租，重开连接保留归属；v1 非空库模拟升级不回填旧未知任务，外键检查通过。

完整恢复/调度不包含在以上勾选中：Run API 的取消202是持久请求，RUNNING失约及强杀后没有执行者时可保持 CANCELLING。M2-04～06/07～14 才能验收 Worker 唤醒、恢复消费、取消最终收敛和模型/工具安全恢复；G2全部未勾选。M2-15/16已有首批API与游标原语，但完整竞态/故障矩阵待该批验收。Room R1 UI 尚未消费新API；R2-08/R2-10/12、公共Room快照/独立游标/双客户端完整Gate仍依赖后续任务，本批只验证真实房间里的Run授权和公共投影。

## 命令与结果

Node26.0.0 / pnpm11.25.0；所有数据均在自动清理的临时 SQLite，网关为本机HTTP模拟器。

- `node --test server/test/harness-queue.test.mjs server/test/hosted-run-api.test.mjs`：9/9。
- `node --test server/test/harness-run-execution.test.mjs server/test/harness-persistence.test.mjs`：25/25。旧“其他执行实例必须拒绝取消”断言更新为“持久意图由真实执行者确认”；未放宽无权/旧版本/终态保护。
- `pnpm test`：456/456，0失败/跳过，较M1新增9项。包含M1入口、旧协议、Local、作品、候选/版本和开关1→0→1兼容回归。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 通过。构建保留原有>500kB提示；check:harness不是全服务端类型检查。

第一次受限测试因本机 `listen EPERM` 失败，获准本机监听后通过；迁移版本/表清单的旧断言已更新。类型检查曾指出核心轮询timer按DOM数字推断，去掉不必要的unref后通过。没有把失败命令列为通过。未修改前端界面，本批不做视觉验收；浏览器UI刷新/跨设备、最低Node24、Safari/真机/S3、生产负载/长期租约仍未验收。

外层 `make audit` 已执行但未通过：实际出现 `repos/CoCraft`、`repos/we-family` 不存在，而项目文档仍是 `docs/projects/we-family.md`，导致2条目录映射错误；另有4条既有警告。本批没有重命名/修改这两个仓库目录，没有为消除检查结果覆盖其他副本。开发副本自身的456项测试及类型/构建验证不受此文档映射影响。（2026-12-03 已解决：改名系用户指示，项目文档已同步更新，复跑 make audit 仅剩 4 条既有警告。）

## 数据库升级与回退

Harness schema2新增agent_run_queue，Hosted版本保持10；非空v1状态迁移、幂等/失败回滚、完整性/外键由测试覆盖，不改变旧数据。旧未终态 Run 不自动入队。当前源码flag0回退沿M1真实重启回归；旧二进制回退必须恢复备份，不能删除新表来宣称无损降级。未对生产或用户真实库执行迁移。

## 后续顺序

接下来 M2-04 Worker 并发/用户房间额度/公平排队/背压/私会话串行；然后 M2-05 断线与取消唤醒；再做 M2-06 单步 Loop Owner 决策及真实流程集成。M1 SDK技能循环在此之前保持唯一，不另套循环或提前实现工具审批/现场UI。
