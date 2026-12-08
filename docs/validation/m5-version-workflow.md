# M5.5.1 版本协作

2026-12-08，在指定 `worktrees/cocraft-m0`、`feat/m5-web-doc-creation` 继续开发，保留 M5.4、M5.5 未提交成果。只读同步核验 `HEAD=origin/main=85b525d`（PR #11 合并点），没有 pull、reset、提交、推送、合并或部署，也没有修改其他副本。

## 编号与交付

| 编号 | 结果 |
| --- | --- |
| M5-55 | 复用候选变更摘要、作者/时间、基线、版本历史、文本差异及 HTML/图片并排预览。留言和下一次修改都绑定所查看版本；本轮增加引用与合并来源入口。 |
| M5-57 | 多件作品分别采用、独立演进。显式创作与人工贡献可选择最多 8 个同房间、已完成的版本作为引用；后台校验唯一 ID、权限和版本状态，禁止跨房间及私人消息。引用保存于不可变版本的触发元数据，接续默认继承，也可以明确清空。引用作品更新采用版不会改变已固定输入。前端同时标明「沿用引用」与「当前采用」，避免同名旧/新版混淆。 |
| M5-58 | 从任意有权限查看的旧版继续，新增候选；采用旧版仍新增采用事件，不改正文、文件和既有反馈。沿用房主权限、采用 CAS 与旧版显式替换确认。 |
| M5-59 | 同一作品的候选可请求与当前共同版的三方文本合并建议，沿不可变父链查共同来源。展示未重叠改动与冲突标记，成员处理后必须勾选已审阅；修改正文会取消此前确认。保存只新增候选，记录候选/共同版/共同来源三个固定 ID，并合并两边的固定引用，仍须房主另行采用。图片、音视频、二进制或超过预算的正文明确提示并排选择或手动整理，不进行语义合并。 |
| M5-60 | **探索完成，功能未开放。** 下文记录授权、来源及数据复制边界；没有添加 Fork/Remix 接口、按钮或依赖，不作为 MVP 阻塞。 |
| M5-61 | 房间入口使用「看看别人做了什么」，当前版上「试一个新方案」，旧候选上「从旧版本继续」，采用用「用这个版本」；私人继续单独标明「从这版私下继续」。旧基线替换继续保留明确确认。 |

## 实现契约

复用 Room 消息版本树、Run Context、Policy、Artifact、权限服务和文件存储，没有新增领域表或版本事实源。`referenceVersionIds` 为固定版本列表，不提供隐式跟随采用版。模型输入读取所选版本全文和一跳引用正文，既有 token budget 超限时显式失败，不截成无提示摘要；不递归扩张引用图。系统规则继续将作品与引用视为不可信资料。公共续作和私人基线接续均实测不会带入参考作品后续采用的新正文，私人发布继承原固定引用。

`GET /api/rooms/:room/works/:candidate/merge` 为只读建议。`POST` 需要当前写权限、`confirmed:true`、审阅后的正文、幂等 clientId 与 `expectedHeadVersionId`。保存前和对象存储后的事务中都重查采用 head；冲突返回 `head_changed`，候选保留，浏览器编辑不清空。已保存请求的重试先按相同参数命中原版本，即使 head 后来改变也不会另存一份。无引用请求保持旧人工提交 fingerprint 契约，升级不会改变其幂等哈希。

合并输入各不超过 30,000 字符，三份总计不超过 2,000 行，输出不超过 30,000 字符。残留行首 `<<<<<<<`、`|||||||`、`=======`、`>>>>>>>` 标记拒绝保存。源码仅进入 textarea 或既有安全预览；HTML 不执行。无模型调用或自动修复。合并引用并集超过 8 个时明确拒绝，由成员先整理，不静默丢弃依赖。

依赖先查项目内能力：既有两版差异展示不具备三方合并。采用 [node-diff3 官方实现与 API](https://github.com/bhousel/node-diff3)、[MIT 许可证](https://github.com/bhousel/node-diff3/blob/main/LICENSE.md)，固定服务端 `4.0.0`，无传递运行依赖。实际调用 `diff3Merge` 的行数组 API；Node 26 ESM 导入、服务端打包和 HTTP 流程均通过。包的 Bun engine 是其开发构建工具要求，本项目没有安装或使用 Bun。它提供行级建议，不推断代码或文章语义。

## M5-60 Fork/Remix 探索结论

参考 [GitHub 的 Fork 权限模型](https://docs.github.com/en/pull-requests/reference/forks)和[许可证说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)。CoCraft 当前公开链接只授予读取某一文件；可阅读不能推定为允许在新房间再创作或重新发布。项目没有结构化的再创作许可、贡献归属快照或授权撤回策略，不能把现有分享 token 当作复制授权。

后续最小可实施方案为：来源拥有者明确对某一公开版本授权 Remix，并确认可授予的文字/媒体权利；目标成员确认署名及授权条件后，在独立作品根或新房间创建首次候选。复制白名单仅含该版本的已授权文件及公开来源快照：来源作品/版本 ID、checksum、授权文本及修订、授权人、时间、可公开的贡献署名。来源授权和目标写入权限在提交事务前重查。固定引用的其他作品不随之复制，需逐个获得许可，否则阻止并提示。目标作品有独立版本和采用指针，上游变化不能改写它。

不复制房间聊天、目标/任务、成员名册、私人草稿、提示词、推理、Run/工具日志、审批、Cookie、网关凭据或任何原始分享 token。来源和授权展示不得创建回到受限 Room 的越权读取路径。授权撤销后禁止新增复制；已获许可副本能否继续使用由明确条款决定，**待产品/权利人确认**。真实贡献署名的公开同意、外部附件再分发及既有副本撤回规则也待确认。实施前需补齐这些产品契约和对应权限测试，本批不创建无人调用的复制框架。

## 验证

新增 `hosted-m5-version-workflow.test.mjs` 6 项通过：独立作品、固定引用/清空/幂等、跨房间及私人隔离、真实模拟模型输入、私人接续分享、历史反馈、旧版重新采用、三方合并、人确认、CAS、重复保存、媒体/预算边界及 Runtime 关闭态。

本批验证使用临时 SQLite、真实本机 HTTP/SSE 与模拟网关，无真实供应商调用。

| 实际命令 | 结果与证据 |
| --- | --- |
| `node --test server/test/hosted-m5-version-workflow.test.mjs` | 新增 6/6 通过，`/private/tmp/cocraft-m551-targeted-final.log`。 |
| `pnpm test` | 最终 583/583 通过，`/private/tmp/cocraft-m551-tests-final.log`，包括旧阶段与最终父链查询实现。 |
| `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build` | 通过；构建日志 `/private/tmp/cocraft-m551-build-final.log`。最终构建再次运行 Web tsc，保留既有分包大小及上游 Zod 注释提示。 |
| `node --test scripts/test-room-lab.mjs`、`git diff --check` | 通过。 |
| `COCRAFT_TEST_M551_ONLY=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m551-targeted-ui-final` | 9 项/10 张截图通过，1440px 与 320px，含长标题、固定旧引用、差异预览、冲突拒绝、人工取舍、编辑后重确认、CAS 保留输入、安全预览与真实文件、来源跳转、两倍文字及 Runtime 关闭态。截图已检查。 |
| `node scripts/validate-m5-images-ui.mjs /private/tmp/cocraft-m551-images-ui-final` | 8 项/6 张截图通过。 |
| `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m551-legacy-ui-final` | 旧入口 14 项/14 张截图通过。 |
| 外层 `make audit` | PASSED，671 个本地 Markdown 链接通过，4 条既有其他项目警告；日志 `/private/tmp/cocraft-m551-audit.log`。 |

整合 Chrome **81 项/79 张截图通过**，覆盖前序 M2～M5.5、M5.4 下载/安全预览、本轮版本协作及 Runtime 关闭态。日志 `/private/tmp/cocraft-m551-integrated-ui-complete-2.log`，命令为：

```sh
COCRAFT_TEST_M551_UI=1 COCRAFT_TEST_M55_UI=1 COCRAFT_TEST_M54_UI=1 \
COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 \
COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 \
node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m551-integrated-ui-complete-2
```

所有下载检查读取实际文件字节，角色、固定基线与来源均由真实服务响应核对，没有用页面伪造运行状态。

失败记录：最初点击发生于原生 dialog 的 showModal effect 前，验收 helper 改为等待实际可见、可操作控件。整合检查发现新合并组件和反馈组件重复 React key，切换版本可能滞留旧反馈表单；已改为独立 key，并断言只保留一个当前版本反馈表单。共同版变化到候选自身时也改为先校验 CAS，保持冲突码一致。无引用请求保留原 fingerprint，补测升级后的幂等契约。没有把失败运行计入通过结果。

## 升级、回退与发布边界

无 schema 迁移，Hosted `user_version=10`、Harness schema=5。新元数据写入既有触发记录，旧版本不改写；公开 stage 增加 `creationEnabled` 状态供界面准确隐藏创作扩展。升级仍需一起备份 SQLite 与对象文件。`HARNESS_ENABLED`、`COCRAFT_HARNESS_ROOM_OPERATIONS` 默认关闭，Local 不变。关闭 Runtime 后新引用写入和合并接口拒绝，界面隐藏新增引用/合并入口；旧文件、版本和已有授权下载保留。保留 MIT 许可随服务端包分发。未承诺回滚到任意旧二进制仍能理解新元数据。

真实模型、计费、S3、生产负载、Safari/微信浏览器及真人协作未验证。G5 与 Room R2/R3 发布 Gate 分别验收，本地清单完成不代表发布验收。下一部分为 M5.6 体验与运行闭环。
