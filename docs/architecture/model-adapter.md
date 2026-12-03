# M1 模型单步适配

2026-12-02，M1-01～03。实际模块为 `server/src/harness/models/ai-sdk-adapter.mjs`；[验收证据](../validation/m1-model-adapter.md)。没有 RunManager、Agent Loop 或生产 Runtime 接入。

后续2026-12-03的[M1-04～06](run-admission-loop.md)新增submit与SDK技能循环。executeStep仍保持本文单步契约；executeSkillLoop独立入口共用解析，onProtocol聚合全部responseMessages，跨步计数仅在每一步均已知时累加。生产Runtime仍未接入，下文保留首批边界。

再续M1-07～09增加[单步超时、输出/步数限制、额度钳制与错误分类](run-controls.md)。单步finish原因保留，由受控Run消费者把length/过滤转为失败；HTTP5xx改为明确model_provider。旧Hosted/Local工厂调用与HTTP错误保持原行为。

## 当前调用与兼容

`connectLiteLLM` 从 `shared/litellm.mjs` 原样抽取；原模块重导出同一函数，Local聊天、生图/编辑、Hosted个人聊天及作品操作不改调用。图片 `drop_params`、禁止重定向和自定义 fetch 保留。

`createChatModel` 从 `hosted/gateway.mjs` 原样抽取；原模块重导出同一函数，公共群聊与 auto-patch-editor 继续使用 OpenAI-compatible、`includeUsage: true`。网关URL、SSRF/DNS保护仍属于原Hosted gateway模块，执行器不能代替它们。

新 `aiSdkModelExecutor.execute` 直接绑定 `executeStep`，消费已有 ModelExecutor 端口。`ModelConnection.api` 是可信连接解析器的运行期选择，缺省 `openai-chat`；指定 `openai-compatible` 使用公共房间原有SDK工厂。旧模型入口没有改用 executeStep，也没有新旧双执行。

## 请求与单步责任

ModelRequest仍为严格schema：runId/stepId、无凭据ModelConfiguration、文本和fileId图片引用，新增可选工具描述及JSON Schema。拒绝重复工具名、非用户图片、UI审批与伪造tool消息。system只能位于对话前部，转换到SDK的 `instructions`；温度、输出上限及reasoningEffort保留。兼容接口使用 `providerOptions.litellm`，OpenAI Chat使用 `providerOptions.openai`。

图片必须通过显式 `readImage(fileId, {runId, stepId, signal})` 返回字节与mediaType；调用者负责同Run/主体/房间授权、大小与文件内容核验、读取取消。执行器拒绝缺失读取器和无效结果，转换为SDK 7的file part，不跟随模型提供的图片URL。

工具仅提供描述与JSON Schema，**不附execute函数**。`stopWhen: isStepCount(1)`、`maxRetries: 0`；不自动执行工具或调用第二轮。SDK完成JSON解析、未知工具/畸形JSON检测；JSON Schema本身通过jsonSchema描述，不等于完整参数运行时校验。后续ToolRegistry必须按真实工具schema再校验、授权及审批后才能执行，模型请求不授予权限。

外部AbortSignal必填；默认180秒单次截止，也覆盖图片读取、摘要与协议回调等待。取消/超时/消费者return均中止上游；SDK错误流中止后排空。取消先于返回成功，finish在流正常结束且结束原因受支持后才输出。此处不是Run执行期限、工具取消桥或终态CAS的实现。

## 输出与私有协议

| 通道 | 内容与边界 |
| --- | --- |
| text-delta | 正文，校验活动apiKey；跨chunk暂存可能的密钥前缀，完整密钥出现时在输出前失败 |
| tool-call | toolCallId/toolName/JSON input，固定visibility=private；属于未可信工具请求，不能直接广播公共SSE |
| reasoning-summary | 默认没有；只有可信服务端显式注入summarizeReasoning才收集原始推理，回调必须产出允许公开的摘要；content-filter不调用摘要发布，回调结果仍检查活动密钥 |
| usage | 只投影网关原始prompt_tokens/completion_tokens/reasoning_tokens；缺字段省略，全缺不发usage；实际0保留；estimated=false，不推算费用 |
| finish | stop、length、content-filter、tool-calls；未知/错误/截断/有tool-calls结束却无有效工具请求均失败，不输出成功finish |
| HarnessError | cancelled、model_timeout、model_authentication（401/403）、model_rate_limited（429）、model_error等固定安全文案；不保留SDK request/body/headers/cause |

`onProtocol(messages)` 是独立可信服务端能力，只接收SDK最终response.messages，不接收原始response headers/body或请求。这里可以含原始reasoning和providerOptions，**不是ModelChunk，不进入Run事件、Checkpoint、日志或公共HTTP DTO**。`protocolMessages` 只接受可信调用方保存的私有协议尾部，拼在本次正常输入之后，用于显式下一次模型调用；调用方必须核实同主体/Run/模型、消息顺序及工具结果来源。客户端ModelRequest没有此字段，模型不能自行开启回调。

已验证OpenAI-compatible的reasoning_content及 `extra_content.google.thought_signature` 经SDKresponse.messages/providerOptions原样回传下一次请求。OpenAI Chat适配不会输出这些非标准字段，**需要这类供应商协议的模型必须明确选择openai-compatible**。不宣称任意SDK未识别字段都能保留；新供应商协议须先核实锁定SDK支持情况并补回传测试。当前无通用私有协议持久化或恢复系统。

summarizeReasoning是可信发布边界，不能把原文直接返回并称为摘要；目前没有默认摘要器或额外模型调用。活动网关apiKey自动注册到本次检查器；任意未注册自由文本密钥仍不能通用识别。对公共房间的输入来源裁剪、持续成员权限复核及最终投影授权留在后续应用接入，单步执行器没有虚构这些事实。

## 依赖依据

先检索并复用成熟的[vercel/ai官方仓库](https://github.com/vercel/ai)，核对[streamText](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text)和[工具调用](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling)官方文档。沿用项目已锁定的Apache-2.0 AI SDK，不增加依赖、许可证或打包负担。

在线文档会更新，实现以锁文件和本地发布包源码交叉核对：ai 7.0.163的prompt/prompt.ts、generate-text/stream-text.ts、stream-text-result.ts、types/usage.ts；openai 4.0.109与openai-compatible 3.0.86的chat模型、用量转换及消息转换。关键事实：system消息默认不能直接放messages，file part替代废弃image part，finish-step提供usage.raw，response.messages保存providerOptions，兼容适配支持thoughtSignature；两类用量转换都会给部分缺失字段补0，故不能直接采用聚合SDK计数。
