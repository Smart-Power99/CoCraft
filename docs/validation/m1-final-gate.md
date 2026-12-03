# M1 最终验收

2026-12-03，`feat/m1-model-executor`，基于 `5782d98`，全部 M1-01～24 与 G1-1～5 按本阶段原范围通过。此次完成 M1-19、21～24；M1-20沿用已获授权并实际通过的三次真实模型联调，没有追加收费请求。未开始 M2，未提交、推送或部署。

## 本批实现

- **M1-19**：`Timeline` 同时观察视口和内容尺寸，补齐 lazy 投影、Markdown 和图片增长后的贴底；用户上滚阅读时保留位置，提供“回到最新消息”并将焦点归还消息区。原分页和分支锚定继续保留。`Composer` 同步发送锁防止连续 Enter/点击重复提交；IME 不发送，桌面 Enter 发送、Shift+Enter 换行，窄屏 Enter 换行、Ctrl/Cmd+Enter 可发送。首屏说明私人可见性及共享房间入口。沿用已有 visualViewport 与布局令牌，没有增加 UI 框架。
- **M1-21**：新旧 Hosted 生成均将白名单 `data.executionMetrics` 与业务终态一起保存、推送。只包含 path、durationMs、可观测的 firstTokenMs/firstTextMs、已报告的完整 outputTokens；不记录文本、工具参数、连接、凭据或原始错误。缺失时间/用量不填零；取消/失败不把部分步骤用量当完整合计。复用当前模型适配器读取原始 usage，避免 SDK 缺失值归零。没有增加日志服务、依赖或配置层。
- **M1-22**：沿用 M1-13～15 已接通的明确 `@CoCraft AI` → 同一 RunManager/受控执行/SDK Loop/业务消息桥；不另造群聊执行循环。askAi-only、自动参与、作品操作/审批、auto-summary 与 Local 仍保留既有执行路径。
- **M1-23～24**：公共 AI 回复在生成、失败和完成时显示真实发起者，标题与状态在窄侧栏自然分行。两个隔离 Chrome 登录上下文并发从 UI 发起，各自看到两条回复；SQLite 验证两个真实 actor、相同 room/session 与授权组装水位。第三个账号不能读取或订阅；公共模型输入、公共时间线不含私人工作区草稿/回复，原始 reasoning 不显示。恰好两次模型请求，无 AI 自触发。

Modern Web Guidance 提示滚动状态 CSS 查询仍有浏览器兼容限制；本批保留既有 JS 位置判断，使用有能力检查的 ResizeObserver 增强，不强制切换实验性 CSS。按 Impeccable 的 Operate/polish 原则继承现有界面，实际查看桌面、窄屏及错误/长文本截图，修正公共头部挤压；未替换视觉系统。

## 实测基线

[14次真实 Hosted HTTP/SSE 请求结果](m1-baseline-result.json)，由 `node scripts/validate-m1-baseline.mjs` 产生。两路径使用相同输入、临时库、同一模拟网关、25ms 首段与再25ms结束；各5次成功、1次主动注入429、1次首段提交后停止。时间起点是业务接纳后的执行对象创建，终点是终态投影构建，不含登录/HTTP排队/浏览器绘制。

| 指标 | 旧链路 | 新 Runtime |
| --- | ---: | ---: |
| 成功样本中位执行时间 | 55ms | 63ms |
| 成功样本中位首模型输出 | 28ms | 33ms |
| 每条完整回复报告的输出 token | 7 | 7 |
| 注入错误 / 非取消请求 | 1/6 | 1/6 |
| 失败、取消的完整输出 token | 未知 | 未知 |

首 Token 是首次观察到模型产出（可含 reasoning/工具增量）的时间代理，不是供应商 tokenizer 时间；firstTextMs另记首正文增量。未观察到的拒绝/过滤等分支可缺少相应时间字段。输出 token 沿供应商口径，可能已含 reasoning，不重复相加。1/6是故障注入比例，不是生产故障率；5个成功样本不足以推断生产性能，新路径也未显示性能提升。真实 Qwen 三次观察、未知费用和停止计费边界另见[真实联调](m1-real-model.md)。

## G1 对照

| Gate | 已通过证据 |
| --- | --- |
| G1-1 普通对话与旧客户端 | `hosted-harness-entry.test.mjs` 的 flag=0/1相同输入、HTTP历史/真实SDK/SSE/额度；Chrome两路径普通发送、停止、复制/手工后备、重试、重新生成、设置恢复和私人工作区；另有真实Qwen个人完成。 |
| G1-2 错误/停止与唯一终态 | `harness-run-execution` 的取消/迟到完成竞争、超时/输出限制；`harness-output` 的终态原子事件/Checkpoint、强制flush与强杀恢复；真实入口认证、429、部分输出失败、停止；Chrome停止请求网络失败不伪造成功；真实Qwen停止保留前缀。 |
| G1-3 重放幂等 | RunManager并发/身份与请求号冲突回归；Hosted相同clientId只保存一条用户消息/一个Run，同号不同输入拒绝；浏览器连续Enter与历史刷新不追加模型请求。 |
| G1-4 原功能与安全回退 | `foundation.test.mjs` 实际 Local HTTP/SDK UIMessage、技能、历史、图片生成/编辑、取消与错误；Hosted房间/成员/作品/图片/auto-summary全量回归；1→0→1重启后已提交前缀保留、原请求不重执行、旧路径新请求可完成；Chrome flag=0/1。Local1仍明确拒绝。 |
| G1-5 多人公共纵向链路 | 两个隔离登录上下文实际UI并发发起并接收；真实主体/房间/水位入库；第三账号HTTP与SSE拒绝，私人工作区/工具内容不广播，恰好两次调用。服务器另覆盖viewer、房主停止他人、撤权后迟到输出阻断及工具参数裁剪。 |

本阶段 AgentRuntime 是 Hosted 应用适配器与 RunManager、executeRun/cancel、ContextBuilder、ModelExecutor、已提交事件桥的实际组合；不是仅有接口的脚手架。通用 `resume`、独立 Run API、Worker/租约与跨进程恢复属于 M2，未宣称完整实现 M0 端口预留的全部未来方法。

## 最终检查

- Node26.0.0 / pnpm11.25.0；`pnpm test` **447/447**，0失败、0跳过。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`git diff --check` 通过。check:harness只检查指定schema/JSDoc消费者，不是全服务端类型检查。
- Chrome：新 Runtime **16项/17张截图**，旧链路 **14项/14张截图**，无浏览器运行时异常；[机器可读记录](m1-final-ui-browser.json)。覆盖1440/1024/768/390/320宽、200%等效视口、390×430输入区域、长表格/代码、长历史lazy首屏、真实鼠标上滚与续流、IME/Shift+Enter/连续Enter；公共窄屏已切到可见聊天页核看。
- `node scripts/validate-m1-baseline.mjs`：14/14，真实完整usage相同，未报告用量保持未知。`server/test/hosted-execution-metrics.test.mjs`另覆盖多步汇总、缺失值及真实零。
- harness `make audit` 通过，仍有其他项目4条既有警告；没有新增依赖，锁文件未变。构建仍有既有 >500kB 提示。

浏览器截图保存在 `/private/tmp/cocraft-m1-final-ui` 与 `/private/tmp/cocraft-m1-final-ui-legacy`；脚本可重跑，不将测试数据库或密钥纳入仓库。实际真实模型凭据未持久化，本批未再次使用。

## 保留边界

G1通过限定于上述本地开发/回归证据，不是生产发布。默认开关仍0，Hosted1显式启用；生产应按既有Runbook先备份、在副本验证迁移。回退只保证当前源码的flag切换，不保证任意旧二进制兼容。

最低Node24、Safari、真机键盘/S3/生产量及压测未知。硬崩溃或撤权可能留下未终态Run，业务行显式失败且不自动重执行；通用恢复、Worker、持久公平队列与独立Run订阅在M2。Room SSE仍是当前行回放；roomContextRevision不是权限版本、采用head或完整历史快照。作品采用无CAS、auto-summary自动采用、旧未迁移在途生成撤权、manual/auto贡献含义等既有缺口保留。Run不拥有采用权，私人消息/作品版本/Run/Checkpoint与各自游标继续分开。

所有既有未提交修改保留。用户已选暂不合远端：本轮fetch发现 `origin/main=7548e1a`，相对HEAD多两次提交（作品UI与Room规划文档），均未混入当前M1结果；Room规划是后续提案，未据此扩大M1范围。
