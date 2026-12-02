# M0 最终验收与 G0 复核

2026-12-02。M0-01～31与G0按本阶段原清单范围完成；本页为最终状态，前批报告保留各批次当时的结果。**没有实现、启用或宣称验证真实Harness Runtime，没有进入M1。**

隔离副本worktrees/cocraft-m0，分支chore/m0-audit-baseline，基线f3e8c63。已fetch origin --prune，HEAD...origin/main为0/0。保留前批未提交成果，未执行pull/reset/隐式merge，未提交或推送。所有数据库/会话/模型端点均由测试创建，未操作生产数据或其他工作副本。

## 本批任务

| ID | 最终结果 | 实际证据与限制 |
| --- | --- | --- |
| M0-07 | 完成M0开发/回退准备 | 独立分支、原生只读备份、0旧链路、1明确拒绝且早于建库、非法值拒绝；拒绝后改0可用同数据运行旧业务。真实新旧执行比较归M1-15/G1-4，未验收 |
| M0-26 | 完成M0迁移/恢复/禁用回退验收 | 新库、非空v10副本增量迁移、幂等及失败回滚；WAL备份、files/作品/会话/Run/事件/Checkpoint恢复；事务中途SIGKILL仅保留已提交前缀；升级库在0旧入口可读且Harness审计记录不变。未做真实新执行器运行后切回 |
| M0-27 | 完成 | [领域事实源/权限矩阵/双人调用链](../architecture/co-creation-domain.md)，源于实际rooms/messages/confirmations/workbenches与HTTP/SSE |
| M0-28 | 完成 | 复用RunInput/Scope/Run.actorId已有字段，明确身份、session、room、watermark、task、作品根/基线映射；补房间引用与水位成对校验；真实业务引用持久化读回，不改变采用事实 |
| M0-29 | 完成 | rooms主题/确认事项、operation请求、版本根、采用、贡献的事实源明确；结构化Goal/Task/贡献账本当前缺失，记录为后续缺口，不制造空表或虚假任务 |
| M0-30 | 完成基线，不宣称缺口已修复 | 双人模型候选、同基线独立版本、两人采用冲突现状、私人隔离、移除/主动离开、SSE断线重连及重新加入、在途撤权、历史贡献保留 |
| M0-31 | 完成定义 | 公共历史、候选追加、授权采用、贡献追踪、公私隔离及撤权收敛不变量，每项标注已验证事实/已知差距；不把MVP目标误报为已实现 |

前期M0-01～06、08～25证据分别见[初始审计](m0-baseline.md)、[契约](m0-contracts.md)、[状态机](m0-state-machine.md)、[持久化](m0-persistence.md)、[回放与恢复](m0-replay-recovery.md)。

## M0-07/26 验收范围纠正

前批额外要求“真实新旧Runtime完整切换”才勾选M0-07/26，比原文的开发保护/旧链路回退、数据库升级/恢复更严格，但导致循环依赖：M1依赖G0，而真实执行器、入口迁移和开关同输入比较明确列在M1-01～15。

本次依原清单的阶段划分纠正：M0验收安全准备、数据副本演练、禁用新路径及旧链路可用；**不把HARNESS_ENABLED=1的拒绝启动描述成新Runtime可用**。已有真实测试支持这些M0要求，故勾选M0-07/26；真正新路径运行、同输入比较及切回后无重复执行仍是未完成的M1-15/G1-4，清单保持未勾选。此项决策记录在[ADR-012](../architecture/harness-adr.md#adr-012m0回退准备与m1真实路径切换分阶段验收)。未新增假Runtime，也未绕过原G0条目。

## G0逐项证据

| Gate | 结论 | 可重复证据 |
| --- | --- | --- |
| G0-1 | 通过，M0基础模拟范围 | harness-state-machine.test.mjs验证Run/Step/Tool转换矩阵、取消/挂起/恢复证据；harness-replay.test.mjs用模拟的执行事件驱动真实状态机+SQLite，明确成功/失败/取消终态。既有Hosted模拟网关另验证真实HTTP模型路径。不宣称已有M1 Runtime |
| G0-2 | 通过 | 24组实际SQLite事件序列的顺序/重复/逆序批次投影终态一致，正文/usage/水位匹配预期，重复消息不重复生成 |
| G0-3 | 通过，本机模拟基线 | 完整340项回归覆盖原聊天、房间、工作区、作品、Skill、停止/重试、Local图片生成/编辑与Hosted上传/视觉；模型均为本机模拟端点，无需真实凭据 |
| G0-4 | 已交付 | [ADR](../architecture/harness-adr.md)、[现状调用链](../architecture/current-flow.md)、[真实函数迁移表](../architecture/function-migration.md)均已落盘并检查链接；“提交交付物”不表示已有Git commit，未获单独指令不自动提交/推送 |
| G0-5 | 通过M0领域契约/基线范围 | [共创领域契约](../architecture/co-creation-domain.md)+hosted-m0-domain/hosted-m0/harness-privacy测试，真实两人会话、工作区与公开Run引用、权限矩阵、私人404、公共模型无私人标记、成员撤权与贡献留存 |

G0通过只表示可进入后续开发评审；不表示MVP已发布、权限全部产品缺口已修复、真实模型和新Runtime均可用。本轮止于M0。

## 实际文件与兼容

- `server/src/harness/schemas/contracts.mjs`：Scope.roomId与roomContextRevision成对；对已有独立个人Scope不变，仅收紧尚未投产的Harness歧义输入，无HTTP DTO/schema版本变化。
- `server/test/hosted-m0-domain.test.mjs`：新增5项，真实HTTP/SSE/SQLite/模拟模型；Run引用测试仅为M0契约消费者，没有生产适配器或假执行入口。
- `docs/architecture/co-creation-domain.md`、本报告；更新ADR、调用链、函数迁移表、契约/备份说明、README、v2清单及harness知识记录。
- 没有升级依赖/锁文件、修改UI、作品采用逻辑、旧在途授权行为、自动总结或生产迁移入口；没有删除业务数据、降库版本或重置工作区。

## 实际验证

环境Node26.0.0、pnpm11.25.0；pnpm-lock.yaml SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73。

| 命令/检查 | 实际结果 |
| --- | --- |
| server内`node --test test/hosted-m0-domain.test.mjs test/harness-contracts.test.mjs` | 首轮11/11通过 |
| server内`node --test test/hosted-m0-domain.test.mjs test/hosted-m0.test.mjs` | 补充私人生成/父房间移除后保留私人副本断言后6/6通过 |
| 根目录`pnpm test`，允许本机监听 | 340/340通过，0失败/跳过，约14.68秒；前批335+本批5项 |
| `pnpm check:harness` | 退出0，schema/JSDoc类型消费者通过；不声称覆盖全部JS实现 |
| `pnpm build` | 退出0，server bundle、web类型检查与Local/Hosted构建通过；保留既有>500kB chunk提示 |
| `git diff --check` | 退出0，无空白错误 |
| harness根`make audit` | PASSED：33个Git仓库、598个本地链接；4条既有警告（animal-island-ui核验日期，PixelFluxUsbGrant的3个构建目录） |
| 仓库文档相对链接与清单检查 | 17份README/清单/architecture/validation/runbook文档，94个相对链接无缺失；31个M0和5个G0已勾选，M1/G1无勾选 |

本批测试没有失败；采用无CAS和在途撤权测试是明确断言现状的基线，不是把目标行为失败隐藏为通过。临时日志位于`/private/tmp/cocraft-m0-gate-test.log`、`cocraft-m0-gate-build.log`、`cocraft-m0-gate-types.log`、`cocraft-m0-domain-unit.log`；系统可能清理，长期依据为测试源码和报告。

## 风险与后续边界

现有产品仍缺采用CAS；自动总结会自动采用；已开始的旧生成在移除成员后仍可提交公共候选；Room SSE是当前行回放；贡献归因不完整。私人工作区副本在父房间撤权后仍归本人，不能将其误作父房间访问权。[不变量与差距表](../architecture/co-creation-domain.md#mvp核心不变量与当前差距)持续约束后续实现。

Harness仍未启用。未知自由文本密钥不能通用识别；未来适配器必须注册活动凭据、核实输入来源并裁剪公共事件。没有最低Node24、真实模型、真实S3整站恢复、生产数据量、桌面包或真机/UI验收；本批无UI改动。

下一阶段范围建议从M1-01～03模型适配开始，再按清单实现RunManager、循环与旧协议迁移；进入真实开关切换前完成M1-15/G1-4。后续另行实施，本轮没有推进M1。
