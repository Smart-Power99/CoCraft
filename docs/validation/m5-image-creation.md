# M5.3 图片创作

2026-12-07，`worktrees/cocraft-m0`，分支 `feat/m5-image-creation`。从已合并 PR #9 的 `origin/main`（`113f19c`）创建。修改限于这个副本，没有提交、推送、合并或部署。

## 范围与依据

M5-19～25 的 Hosted 实现及本机模拟验收。所有图片请求均来自受控网关，测试使用临时 SQLite、文件目录和真实 HTTP/SSE。**没有真实模型、供应商任务或额度授权，不能据此关闭真实生图、编辑、计费或 G5 发布门槛。** Room R2/R3 仍独立验收。

盘点确认：`local/main.mjs` 已通过 AI SDK `generateImage` 调用 OpenAI Images 兼容接口，支持当前会话的至多四张参考图、不自动重试；Hosted 原有模型适配以聊天为主，文件服务负责上传、图片检查和 ACL，Artifact 原先只保存 Markdown。`imageProfile` 已有 generate/edit 能力声明，尚无执行实现。Run 已有外部效果稳定键、UNKNOWN、挂起和租约隔离。

复用现有 AI SDK、OpenAI Images 工厂、ToolRegistry / ToolExecutor / Policy、RunManager / RunExecution、持久队列和租约、图片清理器、文件存储、Room 发布与候选版本服务。没有增加依赖。核对过 [vercel/ai 源码](https://github.com/vercel/ai/blob/main/packages/ai/src/generate-image/generate-image.ts)、[generateImage 文档](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-image)及锁定包的实现。SDK 默认可重试并拆分多图调用，本路径显式使用 `maxRetries: 0`，已声明支持的数量只发一次请求。文件表单和原生交互参考 Modern Web Guidance。

## 实现

| 编号 | 已实现范围 |
| --- | --- |
| M5-19 | `generate_image` / `edit_image` 是 external 工具，使用固定版本、参数校验、权限、审批和持久调用记录。图片模型单独配置。图片任务通过共享 Runtime，文件最终由 Room 业务服务发布为真实 PNG/JPEG/WebP Artifact。Harness 工具不直接写 Room/Artifact 表。 |
| M5-20 | 自然语言可请求图片工具，生成前经过原有私人审批。私人工作区可上传参考图、引用上一张生成图、从房间已发布图片继续修改。比例/尺寸和数量来自服务端声明的模型能力；不支持的参数在购买前拒绝。原始图片依现有检查器去除元数据。 |
| M5-21 | `POST /api/agent/runs` 可带 `image: {prompt, referenceIds, size?, count}`，只接受私人会话；进入 image Agent，通过相同 Policy/预算/工具执行，跳过文本模型。显式提交只授权这一笔有界请求。 |
| M5-22 | `image_jobs` 保存 Run、工具调用、主体、会话、稳定请求键、摘要、连接指纹、job ID、状态、查询水位和取消意图。网关调用前原子预留；持久回执或未知结果沿原 Run 挂起并释放 Worker。恢复查询，不重新 POST 生图。 |
| M5-23 | 可选异步协议按 job ID 或稳定键轮询，处理重复结果、过期、失败和取消。200/202 的取消响应本身不表示停止，必须有匹配任务的终态。供应商不能撤回且稍后完成时保留付费图片，原 Run 结束为 CANCELLED，不继续模型续步。未知结果不可重试购买；费用未核实就明确显示未知。 |
| M5-24 | 私人工作区提供生成中、待核实、失败、结果预览、授权重载、保存、续改和逐张分享。明确失败可用既有重试入口创建带 `retryOfRunId` 的新 Run。逐张分享以及既有单图草稿贡献均经 Room 服务，保持候选和采用 CAS；多图草稿提示逐张分享。 |
| M5-25 | 参考资源只能来自当前会话或该工作区所属房间已经授权的版本。私图属于生成者；显式发布后增加 Room 资源授权。授权接口使用永久资源 ID，客户端可重复加载，不持久化供应商临时 URL。匿名只读访问沿用可撤销的 Artifact 分享接口。 |

图片的直接路径和自然语言工具均有单 Run 模型/工具预算。另以任务账本在 SQLite 事务里按张数检查 `COCRAFT_DAILY_LIMIT` 和适用的 `COCRAFT_DAILY_TOTAL_LIMIT`，未知与已完成请求占用图片额度，明确失败释放预留；普通共享 AI 请求次数仍沿用原账本，两个维度分别展示。图片实际费用没有推算，API 返回 `costStatus: unknown`。

## 配置和网关边界

新建图片仍需 `HARNESS_ENABLED=1`、`COCRAFT_HARNESS_ROOM_OPERATIONS=1` 和原有默认网关。Room 操作开关仍默认 0。图片配置默认无模型，因此默认不出现图片创作入口。

- `COCRAFT_IMAGE_MODEL`：管理员在默认网关上授权的图片模型别名。
- `COCRAFT_IMAGE_EDIT=1`：确认该模型支持参考图编辑后才启用，默认 0。
- `COCRAFT_IMAGE_MAX_COUNT`：单次支持数量，1～4，默认 1。
- `COCRAFT_IMAGE_SIZES`：支持尺寸列表，例如 `1024x1024,1024x1536`，默认 `1024x1024`。配置不能代替真实能力验收。
- `COCRAFT_IMAGE_ASYNC_JOBS=1`：**自定义网关扩展的显式开关，默认 0，不是 LiteLLM 默认协议。**

默认同步协议沿用 SDK 的 `/images/generations` 和 multipart `/images/edits`。接收有界的 Base64 图片；不跟随供应商返回的任意 URL。每次请求携带稳定 `Idempotency-Key`，但不能仅凭这个请求头假定供应商防重。

可选异步扩展的模拟契约：提交返回 HTTP 202 和 `{id}`；服务端仅向同一已配置网关 `GET /images/jobs/:id` 查询，取消为 `POST /images/jobs/:id/cancel`。响应需携带匹配的 `id`、`status`，完成时携带 `data: [{b64_json}]`；没有提交回执时按稳定请求键查询，响应还必须携带匹配的 `request_key`。`running` 继续等待，`failed/cancelled/expired` 才是明确失败。job ID 不能包含路径字符，不能由供应商提供任意查询 URL。连接或密钥变化后不拿新连接核验旧任务。

**未知/待确认：**真实网关是否支持该扩展、按稳定键查回任务、取消及费用查询，尚无证据；没有查询能力的同步未知结果继续留在原 Run，不自动失败、不自动切备用、不再次购买。供应商私有续步协议无法安全重建时也保持待核实。

## 数据、升级与回退

Hosted `user_version` 仍为 10，Harness 版本仍为 5。图片功能或已有图片数据存在时，启动幂等创建附加的 `image_jobs`、`image_assets`；Room 服务创建 `room_image_links`。原库与 Markdown 无需搬运。`room_artifacts.mime_type` 使用真实图片格式，下载扩展名、长度和 SHA-256 与字节一致。

付费响应先保留有界、加密的临时图片回执，再写文件对象和资源引用，成功后清空临时回执。存储故障后只恢复落盘。参考上传在仍被图片任务引用时不由未发送图片的 24 小时清理器删除。没有添加自动删除生成图、候选或历史作品的策略。

升级前同时备份 SQLite 和文件目录/S3 对象。关闭 Room 操作开关停止新图片操作；同时关闭 Harness 后，已保存的私人资源和 Room 图片继续经过当前 ACL 读取，旧入口保持原路径。此回退仅指本版代码的开关，不承诺任意旧二进制兼容。Local 生图原接口和独立聊天开关保持原边界，本批没有把 Local 图片接口切换为 Hosted 持久任务。

## 验证记录

- `pnpm test`：最终 **560/560** 通过，其中图片定向 17 项。覆盖同步生成与 multipart 编辑、自然语言审批与跨轮“上一张”引用、直接路径、固定基线的双人候选、多图逐张保存、额度不足、失联与原 Run 保留、明确失败重试、过期、回执丢失按键查询、SIGKILL、存储故障只落盘、取消确认、无法撤回但迟到成功、资源隔离、撤权、匿名分享即时撤销、既有私人草稿贡献和非空库开关回退。
- `node --test server/test/hosted-m5-images.test.mjs server/test/harness-state-machine.test.mjs`：取消边界追加检查 **208/208** 通过。最后一次全量已覆盖最终取消守卫。
- `pnpm --filter @cocraft/web typecheck`、`pnpm check:harness`、`pnpm build`、`node --test scripts/test-room-lab.mjs`、`git diff --check`：通过。构建保留已有的分包体积提示。
- `node scripts/validate-m5-images-ui.mjs /private/tmp/cocraft-m53-images-ui-final`：Chrome **8 项、6 张截图**，实际 Hosted HTTP/SSE、模拟图片任务、刷新恢复、预览、参考图续改、候选分享、桌面/390px/320px、放大文字、长提示词和资源加载失败重载。截图检查修正过图片表单与旧聊天区叠放，并加入不可同时可见断言。
- `COCRAFT_TEST_M5_UI=1 COCRAFT_TEST_M5_CREATION_UI=1 COCRAFT_TEST_M4_UI=1 COCRAFT_TEST_M3_UI=1 COCRAFT_TEST_M2_UI=1 COCRAFT_TEST_M2_ROOM=1 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m53-enabled-ui-final`：既有开启态 **53 项、47 张截图**通过。
- `HARNESS_ENABLED=0 node scripts/validate-m1-chat-ui.mjs /private/tmp/cocraft-m53-legacy-ui-final`：旧入口 **14 项、14 张截图**通过。
- 外层 `make audit`：通过，保留 4 条既有警告。首次受限沙箱内本机监听返回 `listen EPERM`，在允许仅本机服务监听后执行全部集成验证。

未验证：真实供应商的图像内容质量、模型尺寸/数量承诺、真实费用、供应商是否防重、真实异步/取消协议、真实 S3 写入、真机/Safari/微信浏览器与生产负载。上述不是模拟测试已经证明的能力。本批没有收费请求、生产操作、提交或部署。

## 主干集成复验（2026-12-08）

功能分支已接到 PR #10 合并后的 `origin/main`（`327075b`）。Room R2 的版本引用和配图分享与 M5.3 的生成图发布一起验证。`pnpm test` 通过 563/563，Web 与 Harness 类型检查、构建、Room Lab、`git diff --check` 和外层 `make audit` 通过。使用上面的 Chrome 命令复跑，图片流程通过 8 项、开启态通过 57 项、旧入口通过 14 项。真实供应商仍待验收。
