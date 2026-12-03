# M1-16～18 验收

2026-12-03，feat/m1-model-executor、worktrees/cocraft-m0。HEAD5782d98、origin/main4ad4c63（0/1），沿用用户明确授权的“当前M1分支继续、远端作品UI暂不合入”。此前改动全部保留，未提交/推送/部署。

## 交付

| ID | 实际文件 | 完成范围 |
| --- | --- | --- |
| M1-16 | HostedThreadProjection、Timeline、chat-projection、message-projection、useRoom、RoomPage/Workbench | 个人/工作区实际消费assistant-ui外部状态投影，复用HTTP/SSE/分支/发送幂等；原Composer与后端拥有写入权 |
| M1-17 | AiMessageBlock、useRoom、Timeline及原Composer/ModelReplyControls | 发送、流式、停止/部分正文、复制、重试、个人对话重新生成与分支；停止失败可见，未知重试错误不假成功 |
| M1-18 | Hosted Runtime状态投影、types、PersonalRunStatus、chat-projection、AiMessageBlock及既有CSS | 真实排队/生成/正在停止与三种终态；错误恢复/设置入口；旧消息无字段时不猜排队 |

[架构与兼容边界](../architecture/chat-projection.md)。没有UI整体改版、新包、数据库表或迁移版本变化，也未改变作品采用/自动总结。默认开关仍0，Hosted1显式启用，Local1拒绝。

## 验证

Node26.0.0、pnpm11.25.0。锁SHA-256仍为b15eda1d598eb4b689230790d67f38e7039958a818991f81ddfe0a35dc2c1a73。

| 检查 | 结果 |
| --- | --- |
| 新投影+真实Hosted入口 | 17/17通过；新增4项真实导入TS编译产物的测试，后续还补真实QUEUED/RUNNING及终态rev断言 |
| pnpm test | 445/445通过，0失败/跳过，约16.68秒；前批441+4 |
| pnpm check:harness | 退出0，仅契约/JSDoc消费者检查，不代表全服务端JS类型检查 |
| pnpm --filter @cocraft/web typecheck | 退出0，Hosted与Local前端通过 |
| pnpm build | 退出0；server/Local/Hosted构建通过，既有>500kB提示保留，新增SDK分块按需加载 |
| Chrome真实UI，HARNESS_ENABLED=1 | 11项检查、13张截图通过，浏览器运行异常0 |
| Chrome真实UI，HARNESS_ENABLED=0 | 同一流程11项检查、13张截图通过，浏览器运行异常0 |
| 文档/清单链接、diff及harness审计 | make audit通过：33仓库、631本地链接，保留4条其他项目既有警告；本仓21文档167相对链接有效，git diff --check通过；仅M1-01～18及M1-20勾选，G1未勾选 |

四项新增测试覆盖：SDK投影内容/状态及隐私裁剪；真实排队/执行/停止与业务终态优先；更高rev元数据保留已提交前缀/终态精确覆盖/过期重放去重；安全错误的可操作恢复提示。既有真实HTTP/SSE测试补充队列与执行状态取实际Room rev，终态同步COMPLETED/CANCELLED。

浏览器验证可复现：先pnpm build，再在仓库根运行node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m1-chat-ui-final；旧链加HARNESS_ENABLED=0并使用另一个输出目录。使用独立Chrome配置、临时账号/数据库/模拟网关，自动清理服务/配置；Mac默认Chrome路径，可由CHROME_PATH指定。不会接触用户浏览器配置。

[两份浏览器结构化报告](m1-chat-ui-browser.json)记录真实布局边界、异常和截图名。截图保留在上述临时输出目录，本批未向仓库加入约十几MB的纹理截图。核验1440、1024、768、390、320宽度和720×450 CSS视口（200%等效约束，并非真机或原生桌面缩放）。长段落、表格/代码保留容器内滚动，无页面横溢；空、生成、停止、完成、失败、停止网络失败、复制、重新生成成功与401、刷新和设置跳转、私人工作区都经真实页面验证。单个用户消息经停止/重试/重新生成仍只有一行，没有重复模型触发。

## 视觉与开发记录

按design-taste-frontend继承现有中性模型对话与Looseleaf工作区，impeccable polish手工检查功能、边界、恢复动作、字体/颜色和响应式。引擎因未安装且默认缓存不可写未运行，已按其降级说明读取现有令牌与craft-floor/operate/polish；没有把营销页hero/照片检查套在任务界面。CUA连接两次超时，改用独立Chrome CDP真实页面验证；没有把连接失败当作界面通过。

初次类型检查发现锁定SDK附件可选、reload返回void；按实际类型保留Host命令与错误处理。浏览器脚本先后修正DOM对象不可JSON序列化、停止按钮实际名称“停止生成”、响应式外壳重挂载后需等终态控件；这些是验收脚本问题，产品没有用延时/假状态规避。最终两轮0/1完整流程通过。检查中修复的产品问题是状态消息清空已提交前缀、停止错误无反馈和未知重试错误吞成成功。

M1-19、21～24及全部G1未验收。用户随后明确提供网关并要求真实模型联调，M1-20结果单列[真实Qwen验收](m1-real-model.md)，不与上述mock浏览器证据混淆。真机/原生键盘/Safari/Node24/S3/生产规模仍未验，无生产部署。
