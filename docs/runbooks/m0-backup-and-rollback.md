# M0 开发隔离、备份与回退

适用：M0-07/26。没有生产操作授权时只在临时目录演练。本轮所有数据库验证均使用测试自建库，没有读取或迁移真实用户数据库。[M0最终验收](../validation/m0-final-gate.md)

## 开发隔离

先 `git status --short`，有未提交修改时不 pull、不 reset、不覆盖。为本轮从 `origin/main` 独立 clone 到 `worktrees/cocraft-m0` 并新建 `chore/m0-audit-baseline`，基线 `f3e8c63`。没有提交或推送。以后每批先检查自己的分支是否干净，再 fetch/pull --ff-only；不要把其他工作副本中的本地功能当成 main 已有功能。

## 迁移前备份

Hosted 继续支持原管理命令（使用与部署一致的环境）：

```sh
node --env-file=.env server/dist/index.mjs admin backup /absolute/path/backups/hosted-before-m0.sqlite
```

源码副本也可使用 `server/src/index.mjs`。容器维持 `node index.mjs admin backup /data/<新文件名>`。备份子命令绕开 `openDatabase`，用只读连接读取，**不会为了备份先迁移旧 schema**；即使 `HARNESS_ENABLED=1` 也可执行。reset-password 命令仍沿用原逻辑。

通用脚本支持 Hosted/Local，且不依赖应用模式和配置：

```sh
node scripts/backup-database.mjs /absolute/path/data/hosted.sqlite /absolute/path/backups/hosted-before-m0.sqlite
node scripts/backup-database.mjs /absolute/path/local/workspace.sqlite /absolute/path/backups/local-before-m0.sqlite
```

先创建自己有权访问的备份目录，权限设为 `700`。脚本使用 `node:sqlite.backup`，不只复制主库，因此包含已提交的 WAL 内容并保留 rowid。目标文件按 `0600` 独占创建，已存在则失败，不覆盖；源不存在不会创建空库；失败删除本次未完成目标。不将未经校验的错误对象/密钥写日志。

Local 的实际路径由桌面环境传入；直接源码运行时默认检查 `~/Library/Application Support/cocraft/`，未迁移旧安装可能仍在 `we-family/`。先确认实际使用路径，不能只按名字猜测。

数据库备份验证：用只读 `DatabaseSync` 检查 `PRAGMA integrity_check` 为 `ok`、`PRAGMA foreign_key_check` 无结果；检查 user_version、业务行数和关键版本。不要在源库上调用 `openDatabase` 来验证备份。本轮测试也覆盖了这些检查。

Hosted 的 `files/` 或 S3 对象不在 SQLite 文件内。需要可恢复的整站快照时，先停止应用写入（当前部署用 `docker compose stop app`），再备份 SQLite 和同批次 `files/` 或 S3 `rooms/` 对象。对象备份完成且校验后才能恢复服务。`COCRAFT_SECRET` 及存储凭据另行受控保管，不写入仓库、测试报告或 Run 快照。在线数据库快照本身不等于整站文件一致性备份；本轮未做真实 S3 整桶备份演练。

## 恢复演练

1. 保留原目录与备份，不覆盖运行中的数据库。本地验证使用一个新的空目录。
2. 将备份复制为新目录内的 `hosted.sqlite` 或 `workspace.sqlite`；目录权限 `700`、库文件 `600`。新目录不能混入旧 `-wal/-shm`。
3. Hosted 恢复同批次对象，并使用与备份匹配的 SECRET。Local 的图片是库内 BLOB，不需要 Hosted `files/`。
4. 先只读检查完整性、外键、版本和关键业务记录；然后仅在**恢复副本**上用对应代码启动并做升级验证。
5. 验证登录会话、成员权限、私人隔离、作品基线、候选与采用、附件读取和关键行数。只有演练通过才安排真实切换；真实切换前停止旧进程并保留旧目录。

`server/test/m0-safety.test.mjs` 已覆盖临时 WAL 库、旧 schema 原样备份、Local 消息顺序恢复、Hosted 会话/成员/采用版本恢复。续批`harness-recovery.test.mjs`验证非空Hosted v10备份副本上的显式Harness迁移、WAL中已提交的Run/事件/Checkpoint备份，复制同批files后用原会话读取采用作品和图片，并核对执行数据/完整性/外键；迁移前快照在另一目录恢复旧业务。该范围不包含所有历史业务版本或真实S3整站演练。[本批证据](../validation/m0-replay-recovery.md)

## 执行开关

本节表格是M0验收时点。**当前M1-13～15**：Hosted标准/开发入口的1会显式迁移并运行个人普通聊天/明确@AI新路径，Local1仍拒绝。0不迁移但能恢复本版新路径已提交正文；开关重启生效，不能删表或自动重执行Run。已用真实HTTP/网关/SSE验证1→0→1与强杀回退，无重复用户消息/Run。[接入与边界](../architecture/hosted-runtime.md) · [验收](../validation/m1-hosted-entry.md)。本批未操作生产，启用前仍需先备份并在副本检查；旧版本二进制另核兼容性。

| `HARNESS_ENABLED` | 当前版本行为 |
| --- | --- |
| 不设置或 `0` | 使用原 Hosted/Local 执行链路，现有协议不变 |
| `1` | 显式拒绝启动；本版本还没有新 Runtime，不能静默当作已启用 |
| 其他值（含空字符串） | 拒绝，要求填写 `0` 或 `1`，不回显原始值 |

开关作用于标准 Hosted/Local 入口及直接 `startHosted` 调用，开发启动脚本在创建假网关/开发密钥之前检查。修改后重启进程生效。标准 Hosted 入口会显示可操作的失败原因；开发入口沿用自己的安全通用报错。

当前可执行的回退操作是把开关恢复为 `0`，以相同数据目录重启旧链路；测试已验证 `1` 拒绝后改 `0` 能启动。**没有新 Harness 路径可切入，所以未验收「新链路运行后切回旧链路」**。M0-07/26按原阶段范围完成开发隔离、备份、副本升级/恢复和禁用态回退；真实新旧输入比较及运行后切回明确归M1-15/G1-4，不再额外作为M0前置条件，详见最终验收中的范围纠正。

M0-20续批新增显式Harness表及独立harness_migrations版本1，宿主user_version仍10，不在旧启动中自动迁移。M0-26测试表明升级副本可用0运行旧业务，也可把迁移前快照+files恢复到新目录；生产回退仍需按实际版本兼容检查，不能直接删除表或在原库降级。开关不能替代数据库恢复；旧代码不支持更高版本时必须停服后恢复到匹配快照与对象集合，不能修改user_version假装降级。
