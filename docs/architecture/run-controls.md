# M1 执行限制、取消和错误

2026-12-03，M1-07～09。[验收](../validation/m1-controls.md)。本批新增内部受控Run消费者，未将Hosted/Local HTTP或公共SSE切换到新Runtime。

后续M1-10～12已接上[真实输出事件、旧协议组件与增量持久化](output-events.md)，不再只保存终态正文；streaming快照不表示模型续跑，生产入口仍未切换。下文保留M1-07～09交付时点。

## 执行服务与持久边界

`core/run-execution.mjs:createRunExecution` 注入RunRepository、CheckpointStore、authorize、readBudget、execute与可选limits，返回executeRun及符合原CancelCommand契约的cancel。submit仍由上一批RunManager处理。

executeRun认证主体与scope后，使用既有状态机/SQLite CAS从QUEUED领取，只允许一个执行者成功；登记本实例AbortController，创建并启动一个phase=model的Step。这个Step描述一次SDK执行器调用（内部可含最多两次模型调用和只读技能读取），不是每个供应商请求或独立外部工具的审计记录。SDK仍是唯一工具循环拥有者，服务的for-await仅消费输出，不另发模型续步。

执行器通过注入函数读取真实上下文、临时连接与技能，只接受白名单ModelChunk。正文与公开摘要在内存累计，工具参数和原始协议不写入Checkpoint。终态时先记录Step结论，再在**同一Repository.commit事务**中提交Run终态及最终Checkpoint；Checkpoint.messages保存正文/公开摘要，状态以Run为准。取消/失败保留已收到的部分正文，迟到结果不写存储。

本批没有发布message.started/delta/completed，也没有公共协议桥或连续增量落库。最终Checkpoint不是完整聊天历史，不能用它声称M1-10～12或G1已完成。终态事务失败时明确抛错，不返回已完成；未提交的内存正文不具备崩溃保证，后续M1-12/M2处理。

## 执行上限和额度

`core/execution-policy.mjs`使用现有Zod验证，构造时复制并固定本实例策略：

| 字段 | 缺省 | 作用 |
| --- | --- | --- |
| modelTimeoutMs | 180000ms | SDK每个完整step单独计时，含该步模型生成及只读技能处理 |
| runTimeoutMs | 300000ms | 从CAS领取后开始，覆盖上下文、额度读取、SDK及整个执行消费 |
| cancellationTimeoutMs | 1000ms | 接受停止后等待执行迭代器结束的确认窗口 |
| maxSteps | 2，允许1～2 | 约束当前只读技能循环，第二步仍关闭工具；不是通用Agent配置框架 |
| maxOutputChars | 30000，上限100000 | UTF-16长度；SDK统计正文、原始推理及工具参数delta，服务另检查可保存正文/摘要 |
| maxOutputTokens | 4096 | 每个请求与Agent配置/额度取最小值，传到实际SDK请求 |

达到输出或步数上限、length/content-filter结束、未知结束或空正文均不能作为Run成功。底层executeStep仍保留finish原因契约，Run消费者将length/过滤转换为安全失败。SDK的onChunk守卫在后续步骤前中止超限流，不能用隐藏推理或工具参数绕过输出上限。

readBudget为必填可信能力，返回显式每Run授权 `{modelCalls, outputTokens}`；没有默认放行。第一次读取固定本次上限，每个模型请求前重新读取并复核当前权限，只能收紧本次授权。beforeModel按顺序计数并预留本次请求的最大输出token，传回实际maxOutputTokens；零授权或余量不足不发请求。任一步未上报用量仍为未知，不伪造0或费用。

这是**每Run硬授权上限**，不是新增的全站/账号每日额度账本或实际计费。预留按最坏情况保守占用，不因缺失usage返还假定的余量；readBudget必须由未来应用接入实际额度事实源，多Run的全局原子扣次仍沿用/接入原Hosted模型服务。这里没有修改原usage_daily、ai_pending_usage或业务扣次规则。

策略当前固定于执行实例、无自动恢复；M2实现恢复前还需定义持久策略/预算快照与重新授权。不能把内存策略称为可恢复的完整预算系统。

## 取消与竞态

cancel严格解析Principal、runId和expectedVersion，读取当前Run并重新授权。CREATED/QUEUED等未运行状态可以直接进入CANCELLED；在途Run先CAS为CANCELLING，**提交成功后**才abort本实例控制器。旧版本、无权、已完成和另一实例控制的RUNNING均明确拒绝，不猜测已停止。

执行、取消与最终结算按Run在本实例串行，SQLite继续负责跨实例CAS。完成先提交则取消不能改写；取消先提交则迟到完成/普通失败不能覆盖。领取后但Step启动前已取消，不启动Step或读取额度；PENDING Step按原状态机取消。

生成迭代器在确认窗口内结束：在途Step转CANCELLED，Run转CANCELLED，终态Checkpoint保留部分正文。Run总截止也中止执行，但确认停止后以FAILED/run_timeout记录，不冒充用户取消。

未能确认结束：Step转UNKNOWN，Run转FAILED/cancellation_failed；迟到的迭代器结果即使返回也不会再写库。UNKNOWN没有被伪装成已撤销。当前仅支持文本及现有只读load_skill，**不支持任意有副作用外部工具**；确认是本机迭代器停止，不保证供应商停止计费、退款或外部写操作撤销。未来外部工具必须复用ToolCall UNKNOWN、结果引用与核验流程，不能仅靠这里的AbortSignal声明撤销。

跨进程停止、租约、重启恢复与重新领取仍属M2。本实例丢失控制器时不会把一个RUNNING行直接标成已取消。模型/工具授权回调会收到组合后的AbortSignal；工具等待同时尊重SDK step超时，禁止延迟回调在截止后继续读取技能。

## 模型错误分类

`models/errors.mjs:modelFailure`只检查HTTP状态、结构化供应商code、有限深度网络cause.code及TimeoutError，不回显message、headers、请求体或cause，不根据自由文本猜测。未知错误保持通用model_error。

| 证据 | 安全分类 |
| --- | --- |
| HTTP401/403 | model_authentication，需检查设置 |
| HTTP429 | model_rate_limited，可重试但本次不自动重试 |
| 已知ECONNRESET/ECONNREFUSED/DNS/Undici连接代码 | model_network |
| context_length_exceeded等已识别结构化code | model_context_limit |
| HTTP5xx | model_provider |
| content_filter/content_policy_violation等已识别code或过滤finish | model_content_filtered |
| SDK step超时 / Run截止 | model_timeout / run_timeout |
| 输出 / 未完成工具续步达到上限 | model_output_limit / model_step_limit |
| 用户停止 | 模型边界cancelled；持久Run为CANCELLED，无假失败文案 |

新码加入既有HarnessError严格schema及安全文案。原Hosted generationError、Local/UIMessage错误和HTTP DTO未改；供应商未知code不会透传公共消息。连接/协议字段仍只通过可信私有通道访问，活动密钥继续注册到检查器。

## 复用与后续

复用已有状态机、SQLite原子提交、Checkpoint、SDK唯一循环和Node AbortController，无新依赖或迁移。对照[官方streamText文档](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text)与[官方源码](https://github.com/vercel/ai/blob/main/packages/ai/src/generate-text/stream-text.ts)，并以本地ai 7.0.163的request-options.ts、set-abort-timeout.ts、stream-text.ts核对stepMs、onAbort.reason和工具AbortSignal；未照搬其他SDK版本。

下一批M1-10～12处理内部输出事件、旧协议桥与增量持久化；M1-13/14再迁移真实入口。当前开关1仍拒绝，M1-20真实模型、G1及新旧切换未验收，不进入M2。
