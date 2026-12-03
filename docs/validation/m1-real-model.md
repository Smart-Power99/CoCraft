# M1-20 真实模型联调

最终状态更新：M1其余任务与G1随后通过[最终验收](m1-final-gate.md)。下文保留真实模型联调时点的三次调用结果和未知边界，本轮未追加付费调用。

2026-12-03，用户明确提供阿里云北京兼容网关、凭据及qwen3.7-plus并授权调用。在当前开发副本通过真实Hosted入口、SQLite、SDK适配器、Run执行与原Room SSE验证，共3次真实模型请求。不是mock，也不是绕过业务层直接curl模型。

| 场景 | 实际结果 | 已报告用量 |
| --- | --- | --- |
| 私人普通对话 | done / COMPLETED，14字符；Checkpoint与最终正文一致，首个已提交正文约3.512秒，总约3.743秒 | input51、output153，其中reasoning142；estimated=false |
| 私人生成中停止 | stopped / CANCELLED，保留14字符，终态唯一，原始推理不存公共正文 | 未返回，保持未知；不伪造0或退款 |
| 房间明确@AI | done / COMPLETED，86字符，真实公共scope；约11.784秒 | input244、output627，其中reasoning576；estimated=false |

停止案例首段提交前等待约48.584秒，首段后约20ms在本进程/Run收敛为CANCELLED，总约48.604秒。前段等待不能算停止耗时；这是单次观察，不是延迟基线或供应商已停止计费/远端执行的证明。费用未知，不猜价格，不将reasoning再加到output重复计数，也不将两次已知用量当三次总量。

实际传给模型的stream=true、include_usage=true；私人两次max_tokens512，公共沿用房间现有默认上限4096。没有因测试修改产品配置默认值或新增供应商参数。公共真实请求不含PRIVATE_REAL_CHECK私人标记；Run/事件/Checkpoint均检查不包含活动API密钥，私人/公共输出都不广播原始reasoning。正常请求同号重放200，捕获的真实上游请求总数仍为3，没有隐藏自动重试。

[允许公开的结果数据](m1-real-model-result.json)只保存请求形状、测试输出预览、状态、用量及单次时间，不含凭据、鉴权头、完整提示词或供应商私有协议。脚本scripts/validate-real-model.mjs通过关闭回显的stdin读取一次JSON，仅在进程内存中传给配置/连接；不用命令参数、环境变量或文件存放凭据。测试服务、SQLite及本地对象均为临时目录并已清理，未写生产或用户模型设置。

先尝试内存Node REPL加载现有Hosted模块，但其模块解析两次找不到yaml，没有发出模型请求；随后使用正常Node进程和原依赖成功完成全部联调。该失败未通过替换SDK或安装新包掩盖。

结合原有mock认证/限流/超时/取消/终态竞争测试及本批445项完整回归，满足M1-20的mock与至少一个真实模型要求，可勾选该任务。真实浏览器视觉验证仍使用[可控mock网关](m1-chat-ui.md)，此处不声称浏览器直接调用真实Qwen、其他供应商/技能工具/S3或真机均已联调；G1及M2仍未关闭。

核对[阿里云官方流式文档](https://www.alibabacloud.com/help/en/model-studio/stream)及[OpenAI兼容Chat文档](https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-chat-completions)：流式用量在末包回传，不能把中断时未收到用量视为零。具体以本次实际回包为准。
