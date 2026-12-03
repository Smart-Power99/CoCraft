# M1-01～03 验收

2026-12-02。三项按单步模型适配范围完成；没有进入后续RunManager/Loop、入口迁移或M2。M1-20真实模型联调、M1-15/G1-4真实新旧切换和全部G1保持未勾选。

## 基线与文件

开发副本 `worktrees/cocraft-m0`：确认main干净并跟踪origin/main后，执行 `git fetch origin --prune`、`git pull --ff-only`，结果Already up to date；起点为已合并M0的 `5782d98bc321c7ae906a8bac14868c858b5fc7d6`。创建独立 `feat/m1-model-executor`，没有修改其他工作副本、提交、推送或部署。

| ID | 实际交付 | 兼容策略 |
| --- | --- | --- |
| M1-01 | harness/models/ai-sdk-adapter.mjs抽取两个真实模型工厂并转换单步请求 | shared/litellm与hosted/gateway保留原导出、原函数身份；原调用方与图片特殊处理保持 |
| M1-02 | executor.mjs增量schema、统一输出/安全错误/私有协议及显式摘要发布；core/errors、schemas/contracts增加超时/认证/限流码 | 不改旧HTTP错误、Room SSE或UIMessage Stream；缺用量不伪造0/费用；thought signature不进入普通输出 |
| M1-03 | executeStep直接满足ModelExecutor，实际SDK单步HTTP流、零自动重试、无工具执行、取消/超时 | Runtime依旧未启用；HARNESS_ENABLED=1继续拒绝；应用权限与采用权保留在原领域层 |

新增 `server/test/harness-model-adapter.test.mjs` 20项；复用 `hosted-upstream.mjs`，仅增加指定HTTP错误码与无finish结束能力。类型消费者显式导入实际适配器，现有check:harness现在同时检查这部分实现；为此补充HarnessError的JSDoc/显式字段，并用Node已支持的globalThis.crypto.randomUUID保持同样UUID语义，无新类型依赖。[详细契约与SDK依据](../architecture/model-adapter.md)

## 实际验证

环境：Node26.0.0、pnpm11.25.0；pnpm-lock.yaml SHA-256为 `b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73`，依赖和锁文件未改。测试仅使用临时本机HTTP/SSE网关及SQLite，不读取生产凭据。

| 检查 | 结果 |
| --- | --- |
| 工厂抽取后foundation + hosted-room-agent | 4/4通过，Local聊天/技能/生图及管理员模型设置兼容 |
| 新模型适配 + harness-ports定向 | 最终26/26通过，20项新增+6项原契约 |
| pnpm test（允许本机监听） | 360/360通过，0失败/跳过，约15.56秒；原340项与新增20项 |
| pnpm check:harness | 退出0，实际适配器及接口/schema类型消费者通过；不等于全服务端JS类型检查 |
| pnpm build | 退出0，server及Local/Hosted Web构建通过；保留既有>500kB chunk提示 |
| git diff --check / node --check适配器 | 退出0，无空白或语法错误 |
| 仓库文档相对链接 / 清单检查 | 12份文档79个相对链接无缺失；M1/G1仅M1-01～03已勾选 |
| harness根make audit | PASSED，33个Git仓库、605个本地链接；4条既有警告（animal-island-ui核验日期及PixelFluxUsbGrant的3个生成目录） |

定向覆盖两类SDK的真实请求参数/图片/流式文本/usage、缺失/部分/实际零计数、多个工具与JSON片段、私有reasoning+thought signature显式第二次请求回传、公开摘要默认关闭与显式发布、过滤结束、401/403/429/500无重试、中途错误、缺失结束信号、预取消/在途取消/超时、图片读取挂起取消、消费者提前return、usage后取消竞态、活动密钥跨chunk阻断、结构化密钥/未知工具/畸形JSON拒绝。

## 开发中失败与修正

- 首次抽取脚本使用了错误相对路径，在读文件阶段失败，没有写入；切回仓库根后成功。首次未授权测试监听报listen EPERM，取得本机监听权限后4/4通过；不归为产品缺陷。
- 首轮新测试暴露SDK7默认拒绝messages内system；改用instructions转换。随后401/403/429分类被内部abort覆盖，调整异常结算顺序后通过。没有吞掉失败或跳过用例。
- 将真实实现纳入类型检查后暴露Node类型包缺失和JS推断问题；使用现有Web Crypto、补齐JSDoc/字段/联合收窄后通过，没有为类型检查添加依赖或禁用checkJs。
- 一次文档批量更新脚本因输入编码错误在解析阶段退出，未写入；改用apply_patch完成，最终相对链接与清单检查通过。

## 未完成与风险

没有真实模型、最低Node24、S3、生产数据量、桌面包或真机验收。本批无UI改动。协议回传仅声明锁定SDK已支持并测试的字段，不是任意供应商字段透传。工具JSON Schema仍需后续Registry做真实参数/权限/审批校验；私有协议/摘要/图片回调是可信服务端能力，接入时必须验证同Run来源与当前业务权限，不能直接接客户端或公共SSE。

没有改变已有产品差距：采用无CAS、auto-summary自动采用、旧在途生成撤权后仍可能写公共候选、Room SSE当前行回放及贡献语义粗糙。M1-04起继续按清单分批实施；G1未通过不得进入M2。
