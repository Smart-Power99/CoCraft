# M1-13～15 验收

2026-12-03，worktrees/cocraft-m0、feat/m1-model-executor。HEAD仍为5782d98；本轮fetch发现origin/main新增4ad4c63（作品对比/收藏UI），HEAD...origin/main=0/1。用户明确选择保留现有M1改动，在当前分支继续、暂不合入远端。未pull/merge/reset、暂存、提交、推送或操作其他工作副本/生产。

## 交付范围

| ID | 实际文件 | 结果与兼容边界 |
| --- | --- | --- |
| M1-13 | hosted/harness-runtime、ai、model-observation、config/main；harness/context、models及安全错误枚举 | 新个人/工作区普通聊天经Runtime执行，复用原消息/额度/权限；观测器抽出供新旧复用，原raw字段不进公共事件 |
| M1-14 | hosted/ai、room-routes及旧Hosted Adapter组合 | 明确@AI接同一Runtime，保存真实主体和公共scope；仅askAi、自动参与、操作/总结及Local仍保留，绑定占位行只选一个消费者 |
| M1-15 | hosted-harness-entry.test、m0-safety、harness-recovery、hosted-upstream；env与dev-hosted | 真实HTTP/SQLite/网关/SSE比较0/1，验证1→0→1与强杀/优雅停服，无重执行；Hosted1显式迁移，Local1继续拒绝 |

[完整契约与已知差异](../architecture/hosted-runtime.md)。无UI/采用/auto-summary改动，无新增依赖、Hosted schema/user_version升级或新的Harness表结构版本。

## 验证

Node26.0.0、pnpm11.25.0。锁文件SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73；check:harness仍仅schema/JSDoc消费者，不是完整Hosted JS类型检查。

| 检查 | 结果 |
| --- | --- |
| 新入口定向 | 12/12通过，约5.58秒；随后新增仅操作建议兼容，入口+核心执行24/24通过，约5.77秒 |
| 入口+开关保护+非空副本恢复 | 18/18通过，约5.54秒 |
| SDK真实HTTP超时/错误定向 | 16/16通过，约1.85秒；保持真实HTTP关闭和不同超时分类断言 |
| 最终pnpm test | 441/441通过，0失败/跳过，约15.89秒；前批428+本批13项 |
| pnpm check:harness / build | 均退出0；server/Local/Hosted构建通过，保留既有>500kB chunk提示；无UI修改 |
| 文档/清单链接、diff及make audit | make audit通过：33仓库、625本地链接，4条其他项目既有警告；本仓19份文档146相对链接有效，仅M1-01～15勾选、G1未勾选，git diff --check通过 |

13项新增覆盖：相同个人输入的0/1对照（正文、历史/SSE重连、停止/重试/权限/共享次数/真实Token）；两个公共成员和旁听/外人、建议投影及未迁移按钮互斥；硬杀后1→0→1不重执行、已提交前缀及额度；401/429/空回复/部分失败退款；思考产出不退款且无原始reasoning；个人/全站超额无消息写入；成员撤权拒绝迟到正文；SDK技能两步/实际累计Token/私人工具不广播；个人分支重生成与选择；真实文件授权和图片字节传网关；优雅停服失败且无虚假停止者；房主停止他人及代重试主体和次数归因；有效仅建议成功、非法建议/凭据失败和逐字符marker边界。

更新既有保护测试：启用的Hosted/dev-hosted现在实际建Harness表且版本仍1/10；非法值仍早拒绝，Local1仍拒绝。非空备份副本启用不会自动消费已有悬挂Run，随后0可读取旧作品/图片。不能把历史M0报告的“1拒绝”当当前行为。

## 开发中发现与修正

新增图片测试首次失败来自fakeUpstream只会JSON.parse纯文本content；真实视觉请求的content为数组。夹具改为只解析其中text part、保留图片检查，产品未降级，定向重测通过。

完整回归曾441/441通过；随后最终轮440/441，失败为旧真实HTTP超时测试80ms在请求到达模拟网关前已合法超时，夹具却继续等上游请求。测试改500ms/5000ms区分单步与Run截止，保留真实HTTP关闭、错误分类和失败终态断言；产品超时未修改。定向16/16通过后重新完整回归，结果以上表最终轮为准。

检查中补齐：共享产出标记只写一次；房主代重试采用真实操作人；正常停服通过interrupted失败而非伪造用户cancel；已知活动密钥在业务消息入库/广播前阻断；终态投影故障清理尊重已提交Run终态，不伪造另一种执行结局；组装水位包含真实触发消息；有效仅操作建议沿用旧成功语义，非法/凭据建议不能通过空结果校验。

## 未完成

没有真实模型调用或生产部署。M1-16～24、M1-20真实联调、全部G1仍未勾选；M1-15为G1-4提供当前源码/mock网关证据，不替代整体Gate及客户端验收。尚未合入远端作品UI提交，集成前仍需处理清单合并与回归。

当前Run硬崩溃/撤权后可能未终态；业务清理只保留已提交内容，不自动续跑。原始公开reasoning停止广播、过滤失败及错误分类/输出上限差异已明示。未做Node24、S3、生产量或真机验证；事件Reader逐次重建的生产负载尚未测量。既有采用/auto-summary/旧在途撤权/Room行回放风险保留。不提交、不推送。
