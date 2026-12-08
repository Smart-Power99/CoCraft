# M5.4 网页与文档创作

2026-12-08，`worktrees/cocraft-m0`，分支 `feat/m5-web-doc-creation`。开始时工作区干净，从 `feat/m5-image-creation` 的 `8912290` 执行 `git fetch origin --prune`、`git pull --ff-only` 后，核对 `origin/main=85b525d` 包含 PR #11，再从该主干创建本阶段分支。没有修改 `repos/CoCraft` 或 `worktrees/cocraft-main`，没有提交、推送、合并或部署。

本批使用临时 SQLite、实际本机 HTTP/SSE、文件存储和 Chrome，所有模型响应来自模拟网关。真实模型没有本阶段授权；本报告不代表真实模型内容质量、费用、生产环境或 G5 发布验收。Room R2/R3 继续独立验收。

## 编号与交付范围

| 编号 | 实现与边界 |
| --- | --- |
| M5-26 | 复用 Room 创作 Run、Policy、队列、Artifact、版本、候选、采用 CAS 与鉴权下载。发起共创可选择 HTML 网页或 Markdown 文档。完整 HTML 或唯一的 `html` 代码块可识别为 HTML；文件移除外围 Markdown 标题/代码围栏，历史消息保留原文。明确选择 Markdown 时保留整份原文。文件 MIME、UTF-8 字节、SHA-256、存储后缀、HTTP 附件及浏览器下载文件名保持一致。舞台、详情及版本对比按文件类型预览，明确 HTML 类型的片段也能预览。 |
| M5-27 | 房间消息的「发起操作」可选择仅本条，或从本条到打开窗口时的最新已完成讨论。服务端在当前成员授权下固定 `fromId`、`throughId`、`throughSeq`、`throughRevision` 及每条消息的 ID/seq/rev，保存在原操作消息。只读取本房间的公开 user/已完成或停止的 ai 文字，不读取私人草稿、其他房间、作品操作、系统事件或后续新增讨论。最多 80 条、合计 24000 UTF-16 单元，超限显式拒绝，不静默截断。恢复时重验成员权限及消息修订，原请求编号更改范围或格式会被拒绝。 |
| M5-28 | 沿用作品卡片的「私下修改此版」「继续改版」和固定版本对话。新私人 Run 的 `contextAnchor.fullBase` 固定完整作品正文，解决此前只传前 2400 字的问题；输入仍经过现有模型上下文预算。已有在途 Run 的锚点保持原组装语义。分享候选沿用该 Run 的 `baseVersionId`，对照或共同采用版变化不会替换基线。双人候选分别保留，原版完整、采用 head 不自动移动。 |
| M5-29 | 复用现有 Markdown/GFM、代码、工具结果、图片、文件与 Run 进度。HTML 只进入无权限 iframe，清理活动元素、事件属性、导航与外部资源属性，并保留限制网络的 CSP；不向主文档插入作品节点。未知代码类型显示转义后的代码。下载继续经过 Room ACL、长度与摘要核对，始终为附件并使用 sandbox/nosniff/no-store。 |
| M5-30 | 现有 GFM 表格满足当前文稿需求。Mermaid 和未知 fenced 类型保留为代码，不执行图形脚本；未闭合 HTML 围栏在草稿预览中显示源码。没有实际图表/PDF/DOCX 调用方，未增加相应生成或渲染依赖，未宣称支持这些格式。 |
| M5-31 | 保存前解析 HTML，详情按固定正文提供质量报告：可恢复的结构问题、外部/相对/CSS 资源、无法读取的内嵌图片和声明尺寸不符均明确提醒。复用既有图片检查器验证内嵌 PNG/JPEG/WebP/GIF；生成图片仍沿用 M5.3 的检查。HTML 代码围栏未完成则拒绝成为 Artifact；取消和失败也不发布部分文件。下载重验实际对象完整性。没有自动模型修复、额外购买或隐式重试，修复预算为零；用户可明确发起下一次修改。 |

## 质量与安全边界

`quality.status` 为 `passed` 或 `warning`，包含 `document`、`structure`、`resources` 检查项与有限的提示。HTML5 解析器可以恢复的结构错误仍可保存，但不能显示成结构通过。质量报告是有界的文件检查，不是 W3C 完整验证、JavaScript 执行检查或语义正确性承诺。

不向作品中的任意 URL 发请求，避免把质量检查变成 SSRF 或私人资源读取渠道。外部及相对资源统一标为未核验，预览阻止加载；包含这些资源的文件不能据此称为可离线独立交付。内嵌栅格图片检查字节和实际尺寸，SVG 等不支持的 data 类型明确提醒。Markdown 中的图片及资源定义不自动加载。

HTML 下载保留作品原始页面字节，预览的隔离不随下载文件转移到用户本地；质量提示明确说明其中的脚本和外部内容可能在用户自行打开文件时运行。匿名分享仍只是可撤销的附件下载，无同源 HTML 发布路由。私人草稿不会因预览、保存或检查而隐式成为房间文件。

复用项目内全部创作和渲染路径；新增运行依赖仅为服务端 `parse5@8.1.1` 及其 `entities` 依赖，用于实际保存/详情质量检查。已核对 [GitHub 仓库](https://github.com/inikulin/parse5)、[MIT 许可证](https://github.com/inikulin/parse5/blob/master/LICENSE)、[官方 parse API](https://parse5.js.org/functions/parse5.parse.html) 和 npm 元数据（parse5 包解压约 387 KB），适配当前 Node >=24.11；不进入 Web bundle。Markdown 沿用现有 [react-markdown 安全配置](https://github.com/remarkjs/react-markdown#security)。按 Modern Web Guidance 核对 HTML 隔离与 CSP，继续沿用无脚本、无同源权限的预览边界，没有为样式保留而依赖仅部分浏览器支持的 Sanitizer API。

## 升级与回退

没有新表、列或数据迁移：Hosted `user_version=10`、Harness schema=5。既有 `.md` 文件及其摘要不重写；只有新保存的 HTML 使用真实 `.html` 文件。文件先保存、Run 后完成和业务版本原子关联继续由原服务负责。新版本引用、公开 token 轮换/撤销、撤权二次检查保持原路径。

升级前同时备份 SQLite 与文件目录或 S3 对象。`COCRAFT_HARNESS_ROOM_OPERATIONS` 和 `HARNESS_ENABLED` 继续默认 0；关闭后停止新格式/范围的创作请求，已保存 HTML、Markdown、图片与历史继续鉴权读取。已验证非空库 1→0→1 后历史字节不变、重复请求不再次调用模型。此回退指本版代码的开关，不承诺旧二进制能够恢复带新契约字段的 Run。Local 沿用原开关与旧入口，本批不把 Hosted 文件契约扩散到 Local。

## 验证命令与记录

- `node --test server/test/hosted-m5-web-doc.test.mjs`：9/9 通过。覆盖真实 HTML/Markdown Run 与 SSE、实际附件字节、分享撤销与角色权限、重启及开关回退、固定讨论范围/预算、并行私人改版、原版保留、片段格式、图片尺寸与无法读取资源、取消/失败/未完成输出。
- `node --test server/test/hosted-m5-artifacts.test.mjs server/test/hosted-m5-creation-runtime.test.mjs`：既有 6 项回归通过；新版系统提示的断言同步为 HTML/Markdown 双格式契约。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`node --test scripts/test-room-lab.mjs`、`git diff --check`：通过。构建保留原有分包体积与上游 Zod 注释位置提示。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m54-legacy-ui`：Chrome 旧入口 14 项、14 张截图通过。
- `pnpm test`：最终 **572/572** 通过（9 项为本批新增），日志 `/private/tmp/cocraft-m54-tests-final.log`。
- `COCRAFT_TEST_M54_UI=1 COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m54-integrated-ui-final`：**67 项、64 张截图通过**。1440/390/320px 检查继承的表单与版本窗；新增 10 项验证固定讨论输入、HTML 与 Markdown 的原生下载字节、HTML 活动内容隔离、Markdown 表格/未知类型/Mermaid 源码、固定版本修改入口和未完成草稿。实际将质量提示及操作按钮字体放大两倍后验收，修正这组长按钮的 nowrap 溢出，截图已检查。
- `COCRAFT_TEST_M54_ONLY=1 node scripts/validate-m1-chat-ui.mjs <临时输出目录>` 可独立复验新增网页文档流程；复用同一 Chrome/Hosted 测试封装，无新测试框架。
- `node scripts/validate-m5-images-ui.mjs /private/tmp/cocraft-m54-images-ui-final`：图片回归 **8 项、6 张截图通过**。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m54-legacy-ui-final`：最终旧入口 **14 项、14 张截图通过**。
- 外层 `make audit`：通过，4 条既有警告。

初次受限环境无法监听 `127.0.0.1`（`listen EPERM`），申请本机监听权限后执行实际集成检查。浏览器脚本排查过原生 `details` 选择器、CDP DOM 对象返回和桌面/窄屏切换时详情窗重建，不将未完成的脚本运行计为通过。完整多人浏览器会切换隔离 BrowserContext；最初下载设置误绑默认会话，导致 Chrome 在收完字节后取消。最终从当前 target 读取 browserContextId 再设置本测试会话的下载目录，HTML/Markdown 均原生落盘并核对原文；没有调整产品权限或关闭浏览器保护。

## 未验证项与 Room 依赖

未调用真实模型或收费接口；真实网关生成质量、费用与模型预算行为仍待本阶段授权。真实 S3、生产升级、手机真机、Safari/微信浏览器、外部资源可达性和生产负载未验证。HTML 预览为静态隔离预览，不运行模型提供的 JavaScript。PDF/DOCX、可执行 Mermaid/图表和自动修复没有实际需求，未实现。

Room R1 的私人草稿、R2 的固定基线/候选审阅/版本讨论/采用 CAS 继续复用并回归；本批没有重新定义其发布条件。M5.4 本机通过不关闭 G5 或 Room R2/R3 发布 Gate，也不替代真人协作观察。
