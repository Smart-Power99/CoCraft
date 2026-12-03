# M1-04～06 验收

2026-12-03。沿用worktrees/cocraft-m0、feat/m1-model-executor及上一批未提交成果。已重新fetch origin --prune，HEAD与origin/main仍为5782d98，左右提交数0/0；当前分支没有上游且包含本会话已知改动，未pull、覆盖、暂存、提交或推送。未操作其他工作副本或生产库。

## 实际交付

| ID | 文件与结果 | 兼容边界 |
| --- | --- | --- |
| M1-04 | core/run-manager.mjs实现submit：可信主体授权、真实配置读取/快照、父归属、SQLite幂等与QUEUED CAS | 只实现入队，不伪造完整AgentRuntime；无内存队列/Worker或业务消息写入 |
| M1-05 | skills/options.mjs抽取原技能配置，ai-sdk-adapter复用SDK技能循环、授权守卫与统一输出 | SDK唯一LoopOwner；单步端口不变；只读load_skill最多两步，第二步禁工具 |
| M1-06 | context/hosted-context.mjs抽取原prompt/history/image并接回hosted/ai.mjs | 保留四类场景、分支/预算/图片上限和旧协议，无记忆重写或UI改动 |

core/run.mjs仅将UUID生成换为已有globalThis.crypto，以纳入现有无Node类型依赖的check:harness；语义不变。类型消费者检查实际RunManager，依赖图测试同时确认RunManager没有导入Hosted/Local、SQLite或SDK。[详细契约](../architecture/run-admission-loop.md)

## 验证

Node26.0.0、pnpm11.25.0；pnpm-lock.yaml SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73，无依赖变化。

- 新增25项：RunManager 7项、SDK技能循环11项、ContextBuilder 6项、真实双人组合1项。
- 初次抽取兼容回归46/46通过，含原Hosted聊天/技能和视觉场景；RunManager+ports 13/13、SDK循环11/11及ContextBuilder/双人组合最终分别通过。
- 最终守卫补充后再次执行完整回归与构建，结果如下。

| 检查 | 结果 |
| --- | --- |
| pnpm test（允许本机HTTP/SSE监听） | 385/385通过，0失败/跳过，约15.66秒；前批360+本批25项 |
| pnpm check:harness | 通过，覆盖实际适配器与RunManager消费者，不等于全服务端类型检查 |
| pnpm build | 退出0，server及Local/Hosted Web构建通过；保留既有>500kB chunk提示 |
| git diff --check | 退出0，无空白错误 |
| 原函数抽取比对 | 与HEAD原skill/history/prompt逐段一致，仅导出名称及读取器注入变化 |
| 文档相对链接 / 清单 | 13份文档90个相对链接无缺失；仅M1-01～06勾选，G1均未勾选 |
| harness make audit | PASSED，33个Git仓库、610个本地链接；4条既有警告，均为其他项目 |

双人组合创建两个真实登录成员及旁听者，使用真实Hosted SQLite、私人工作区、公共历史、成员服务与仓库技能。两成员同请求号分别入队不同Run，同主体重放只返回原Run；旁听者拒绝、私人标记未进入公共上下文/模型输入、成员移除后再次submit拒绝、采用记录不变。内部测试消费者显式CAS取得Run后组装Context并调用真实SDK/本机模拟网关，再提交终态；**不是生产Worker、HTTP入口迁移、公共SSE输出或G1证据**。

重点用例：queue故障/撤权保留CREATED而不假报入队，恢复授权重放补queue；并发去重/终态不再排队；6000 Unicode码点边界、多个load_skill、第二步无工具、未知slug/非法工具无第三步；每个模型/技能前撤权、取消授权等待、活动密钥技能结果阻断；逐步缺失用量保持未知；指定作品基线、笔记裁剪、分支历史、24k预算、图片上限及错误关闭流。

## 开发失败与修正

- 新循环工具变量最初被TypeScript推断为无execute字段，补ToolSet注解后类型检查通过。
- 子Run负例的测试配置读取器误限定整个scope，导致测试断言错误；改为核对真实session后，父可见性守卫按预期拒绝，7项通过。
- 上下文@身份测试遗漏trigger.askAi，按真实触发契约补齐；没有为迎合测试改变产品逻辑。
- 双人测试初次误用GET创建工作区（实际需POST），以及向loadSkills传URL（实际需路径字符串）；按真实入口和fileURLToPath修正后通过。

## 未完成与风险

M1-07～24、真实模型M1-20、M1-15/G1-4和全部G1未完成，HARNESS_ENABLED=1继续拒绝。尚无新Runtime的生产Run领取/执行、工具Step持久化、输出落库/旧协议桥、完整取消命令或崩溃恢复。ContextBuilder已在旧入口使用，新循环及RunManager只在明确的内部组合测试使用；不能据此声称新房间链路已上线。

最低Node24、真实模型、S3、生产规模、真机未验；本批无UI改动。既有采用无CAS、auto-summary自动采用、旧在途撤权仍可能写公共候选、Room SSE当前行回放与贡献语义差距保留，不进入M2。
