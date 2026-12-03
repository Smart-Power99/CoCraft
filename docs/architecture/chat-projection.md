# Hosted 聊天投影

M1最终补充（2026-12-03）：M1-19与22～24及G1通过，[最终验收](../validation/m1-final-gate.md)。Timeline观察内容/视口增长并尊重用户上滚，Composer同步发送锁及IME/桌面与窄屏键盘语义，公共状态跨所有终态显示真实发起者。新旧Chrome分别16/14项通过，含长历史lazy首屏、流式阅读位置、窄屏可见聊天及双独立会话。此前下方体积/未验收描述保留M1-16～18时点；真机与Safari仍未知。

2026-12-03，M1-16～18。[验收](../validation/m1-chat-ui.md)。沿用个人模型对话的中性界面、工作区/房间的Looseleaf令牌，不重做作品界面。

## 服务端事实与前端 Runtime

Hosted保持既有消息HTTP、业务rev、Room SSE及useRoom。个人对话和私人工作区的Timeline使用既有assistant-ui 0.15.32的ExternalStoreRuntime/ThreadPrimitive.Messages，chat-projection将服务端DTO映射成文本与状态；渲染确实消费该投影。没有新增SDK ChatTransport、模型执行或客户端工具循环。

原Composer继续处理技能、档位、附件、发送中/失败草稿及clientId重试；停止、重新生成、分支和反馈继续走原服务端命令，不用SDK的void操作结果冒充HTTP成功。Runtime的onNew也委托原发送回调；它不另造用户/助手消息或幂等编号。SDK内部乐观助手占位没有服务端ID绑定时不显示，未确认发送仍只在原pending区显示。公开房间保留原Timeline与多路AI消息行为，Local保持原AISDKRuntime。

server/src/hosted/harness-runtime的publish在已提交Run状态变化后持久化data.runStatus，使用真实业务rev推送QUEUED/RUNNING/CANCELLING；终态投影携带实际COMPLETED/FAILED/CANCELLED。起始业务占位尚未有Run状态时仅显示正在提交，不虚构排队。无状态字段的旧streaming消息显示生成中。整个读取/发送仍受原认证与成员权限保护，不广播Run输入、工具参数或原始reasoning。

业务终态优先于待M2收敛的Run字段：例如硬崩溃后业务消息已标interrupted，Run仍可能RUNNING；界面显示失败，不能伪装继续生成。计时器只显示经过时间，不推断阶段或完成比例。

## 普通用户操作

发送与流式显示、停止保留部分正文、复制及手工复制后备、重试、个人模型对话重新生成/版本选择沿用现有控件。私人工作区不新增服务端尚不支持的完成回复regenerate入口。公共viewer不显示停止/重试按钮，后端权限仍为最终判断。

新合并函数message-projection保留更高rev的streaming状态更新之前已收到的正文/摘要前缀；最终正文仍精确采用服务端保存值。过期rev不覆盖终态，snapshot不再改写终态或用更短快照抹掉前缀。Room游标与Run seq继续分开。

停止请求失败会显示警告并恢复可点击状态，不把本地操作当作已停止；重试未知错误明确返回错误，不吞成成功。失败信息提供原问题重试、调整输入、检查设置/额度或联系房主的下一步。已完成/已停止/失败有可见标签；排队、生成、正在停止来自真实状态。私人原始reasoning继续不显示，已有reasoningStarted仍可显示思考状态。

## 体积与验证边界

assistant-ui按个人对话/工作区按需加载，避免静态引入时Hosted主JS从约615kB增至约916kB。最终构建主JS620.13kB（gzip187.62kB），投影分块296.42kB（gzip87.01kB）；前批主JS615.30kB（gzip185.77kB）。这是构建体积证据，不是首屏速度或Token延迟提升，既有>500kB提示仍在。

已用真实临时Hosted/SQLite/模拟网关/Chrome走通0和1两种执行链及私人工作区，覆盖窄屏、长表格/代码和恢复错误。未做真机、移动键盘、Safari或系统性滚动调优；M1-19与G1不因本批关闭。按[官方ExternalStoreRuntime文档](https://www.assistant-ui.com/docs/runtimes/custom/external-store)与[官方源码](https://github.com/assistant-ui/assistant-ui/blob/main/packages/core/src/runtimes/external-store/external-store-thread-runtime-core.ts)核对，具体以锁定0.15.32/core0.3.32的实际类型和实现为准，无新依赖。
