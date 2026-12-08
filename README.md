# 🧱 CoCraft（造物间）

> **像玩《我的世界》一样，用对话一起建造。**
>
> *Multiplayer creation, driven by chat and versioned like Git.*

**CoCraft** 是一个受《我的世界》创造模式和 Git 启发的多人 AI 共创沙盒。开个房间，邀请同伴，从一个想法开始。有人提点子，有人补素材，AI 把讨论做成网页、图片、报告或研讨纪要。

作品留在房间里。大家可以打开同一版预览，也可以基于选定版本继续改。不同方向的尝试各自保留，旧版随时可以找回。

2026-12-08 M5 技术验收状态：技术项与本机自动化验收完成，M5-43、G5-7 仍待非技术成员实际试用，G5 总 Gate 未关闭。当前模型验证使用本机模拟网关，真实网关及生产发布另行验收。[M5 验收与边界](docs/validation/m5-frontend-and-gate.md) · [真人试用流程](docs/validation/m5-user-trial.md)。

## 核心特性

- **开房间联机共创。** 通过链接邀请同伴，在同一房间实时讨论、分享素材和查看作品。
- **对话即建造。** 把想法和反馈发给房间 AI，让它做出初稿，或沿用指定版本继续修改。
- **多种作品，一个房间。** 网页、图片、报告和研讨纪要都可以作为房间作品集中预览和分享。
- **类 Git 版本控制。** 生成和修改会保存为版本，并记录发起人和修改基线。并行方案各自保留，恢复旧内容也会生成新版本。支持版本对比、固定引用与人工审阅的文本合并候选，媒体作品并排查看。[版本协作](docs/validation/m5-version-workflow.md)

## 适用场景

- **产品与设计团队**可以边讨论需求，边生成可预览的网页原型，再按评审意见改版。
- **内容与营销团队**可以围绕同一主题试做不同风格的海报或文案，选定一版继续打磨。
- **研究与项目小组**可以把资料和讨论整理成报告，回看每次修改及其来源。
- **朋友之间**可以开个房间，一起试做主题网站或互动故事。

CoCraft 首版通过手机和桌面浏览器使用。打开链接即可加入，独立软件在 H5 验证之后推进。

## 开发进度

当前进入 **M5R Product Refocus**。暂停 M6 及后续新增功能。第一批从 [Phase A 审计](docs/refocus/audit.md) 和 [实施进度](docs/refocus/progress.md) 开始。产品原则和九张界面参考见 [M5R 产品与工程规范](docs/refocus/CoCraft_Product_Refocus_M5R.md)。原 M5、G5 和 Room 记录按各自验收时点阅读。

2026-12-03 完成 M2-23～26，G2 六项通过。公开 Room 快照与独立游标支持断线补读，两位成员恢复一致的 Run、贡献与采用版。484/484 回归通过。 [最终验收](docs/validation/m2-final-gate.md) · [房间接续契约](docs/architecture/shared-room-recovery.md)

2026-12-03 完成 M2-15～22。Hosted 私人对话和工作区支持刷新接续、排队取消与活动任务列表，个人问题和回复可以切换历史分支。479/479 回归通过。公共 Room 快照和双客户端接续留在 M2-23～26。[验收](docs/validation/m2-stream-history.md) · [流与历史契约](docs/architecture/run-stream-and-history.md)

2026-12-03 完成 M2-10～14。验证失约 Worker 无法提交迟到结果，模型中断保留正文，未知外部结果挂起，用户重试保留原 Run 链接。475/475 回归通过。G2 待订阅、历史和 Room 恢复批次。[验收](docs/validation/m2-interruption-retries.md) · [中断与重试契约](docs/architecture/run-interruption-and-retries.md)

2026-12-03 完成 M2-07～09。Hosted 已从安全 Checkpoint 恢复同一 Run，实测首个模型结果、部分工具和 Step 完成后强杀重启。470/470 回归通过。[验收](docs/validation/m2-checkpoint-recovery.md) · [恢复契约](docs/architecture/run-checkpoint-recovery.md)

2026-12-03 M2续批完成 M2-04～06。Hosted Worker 负责并发、按用户调度及持久取消，CoCraft 接管单步模型和工具循环。462/462 回归通过，下一批处理可恢复 Checkpoint 和分派。[验收](docs/validation/m2-worker-loop.md) · [执行契约](docs/architecture/run-worker-and-loop.md)

2026-12-03 M2首批：M2-01～03已实现独立Run提交/快照/取消/列表/订阅与SQLite持久队列、原子领取及租约续约；456/456回归通过。[验收与后续依赖](docs/validation/m2-run-api-queue.md) · [接口契约](docs/architecture/durable-run-api.md)。本地分支feat/m2-durable-runs，未提交/推送/部署；Worker调度及崩溃续跑、Room刷新恢复与G2尚未验收。以下按历史批次阅读。

2026-12-03发布前集成：M1开发提交 `032db31` 已接上主干 `7548e1a` 的作品版本对比/收藏与Room规划，447/447回归、类型/构建、新旧Chrome16/14项通过。[集成验证](docs/validation/m1-integration-validation.md)。下方“未提交/推送/暂不合入”为各批验收时点，实际发布状态以GitHub PR记录为准。

最新：M1-01～24及G1-1～5已完成，447/447回归、类型/构建通过；新旧Chrome分别16/14项检查，14次可控请求建立延迟/用量基线；真实模型已通过3次Qwen联调。[最终验收与保留风险](docs/validation/m1-final-gate.md) · [真实模型结果](docs/validation/m1-real-model.md)。默认开关仍0，M2未开始，未提交/推送/部署。以下保留各批历史记录。

前批M1-13～15已将Hosted个人普通对话与房间明确`@CoCraft AI`接入Runtime，复用原权限、额度、消息/分支和SSE，验证开关切回不重复执行。[接入契约](docs/architecture/hosted-runtime.md) · [验收记录](docs/validation/m1-hosted-entry.md)。默认0保持旧路径；Hosted1显式迁移/启用，Local1仍拒绝。真实模型与全部G1未完成，没有生产部署。下列批次记录保留各自交付时点。

Harness **M0 地基与G0验收完成**。[最终验收](docs/validation/m0-final-gate.md) · [双人领域契约](docs/architecture/co-creation-domain.md)。M1-01～03已完成模型适配与单步执行，360/360回归、类型检查与构建通过；[本批验收](docs/validation/m1-model-adapter.md)。新Runtime尚未接入：HARNESS_ENABLED=1明确拒绝，0运行原链路；真实新旧执行切换留在M1-15/G1-4，M1-20真实模型与G1未完成，采用CAS等既有缺口保留。

M1-04～06已完成RunManager.submit持久入队、SDK只读技能循环和已接回旧Hosted的ContextBuilder，385/385回归、实际类型检查与构建通过。[本批验收](docs/validation/m1-admission-loop.md) · [入队与循环契约](docs/architecture/run-admission-loop.md)。尚无生产新Runtime消费者或HTTP/SSE入口迁移，不改变上述开关与Gate边界。

M1-07～09新增内部受控Run执行器，覆盖限制/每Run额度、取消竞争、未确认Step UNKNOWN和安全模型错误，最终正文Checkpoint与Run终态原子保存。412/412回归、类型检查与构建通过。[本批验收](docs/validation/m1-controls.md) · [控制契约](docs/architecture/run-controls.md)。生产HTTP/SSE、全局额度接入、增量持久化及真实模型仍待后续，G1未关闭。

M1-10～12已完成输出事件、Hosted/Local旧协议组件和80ms/4096字节增量合并，强杀后可恢复已提交前缀，终态消息/Run双事件原子提交。428/428回归、类型及构建通过。[本批验收](docs/validation/m1-output-events.md) · [协议与持久化](docs/architecture/output-events.md)。生产入口与额度迁移留在M1-13起，开关1仍拒绝，真实模型及G1未完成。

线上 H5 支持开房和邀请。房间以主题命名，作品区展示当前采用版和最新提案。聊天笔记和操作记录从作品区打开，确认过的事项和采用的版本可从操作记录导出。 [H5 实施计划](docs/PLAN.md) · [部署说明](docs/DEPLOY.md)

CoCraft 内置群聊助手 CoCraft AI。管理员在「设置 → CoCraft AI」为所有房间选择模型、设置回复规则和启用技能。成员可以输入 `@CoCraft AI`，公开讨论里出现问题或征求意见时它也会适时参与。它可以建议整理笔记、生成草稿或修订作品，房主或编辑确认后才执行。 [CoCraft AI 配置](docs/DEPLOY.md#cocraft-ai-群聊助手)

「我的工作区」可浮窗打开或全屏展开。全屏时可继续使用右侧悬浮的房间聊天。作品上的「私下修改」会把当前版本带入个人工作区，可手动修改或使用 Agent，再发布新版本。「直接编辑」会把编辑者、所在段落和附近内容实时同步给房间成员，更新后生成待采用版本。同一份作品同时由一位成员直接编辑。

预览区支持 Markdown、HTTPS 图片和视频直链，以及 HTML 文档或 HTML 代码块。媒体链接在成员点击后加载。HTML 使用静态沙箱预览。

「模型管理」可为个人对话和工作区切换平台模型与个人 LiteLLM 网关。个人网关支持保存多个对话模型、指定默认模型，以及读取网关列表后添加模型。「技能管理」可启用或停用服务端已安装的技能，并设置个人对话和工作区的默认技能。

## 早期桌面原型

早期桌面原型支持 Apple Silicon Mac，测试包采用临时签名。解压原型包后，将其中的应用拖入「应用程序」并打开。 [原型验收记录](docs/VALIDATION.md)

打开「模型设置」，填入已有 **LiteLLM Proxy** 的地址和访问密钥，点击「读取模型列表」，选定网关中的对话与图片模型。可以使用已有团队网关，也可以按下文启动本机网关。「自动选择」技能模式需要支持工具调用的对话模型。「日常对话」及手选技能支持普通流式对话。图片编辑需要所选网关模型支持 `/v1/images/edits`。

新安装的桌面聊天、图片和模型设置保存在 `~/Library/Application Support/cocraft/`。桌面升级后会继续读取已有的旧数据目录。网关密钥只写入当前用户可访问的本地数据库，模型供应商密钥由 LiteLLM 管理。

## 启动 LiteLLM Proxy

[网关配置](gateway/litellm.yaml) 固定了 `studio-chat` 和 `studio-image` 两个别名。设置以下环境变量后从项目根运行。对话模型填写供应商前缀及所获授权的实际模型名。图片模型选择同时支持生图和编辑、能返回 Base64 图片的模型。供应商密钥可相同。

```sh
export LITELLM_MASTER_KEY="sk-$(openssl rand -hex 32)"
# 按实际账号设置 COCRAFT_CHAT_MODEL、COCRAFT_CHAT_PROVIDER_KEY
# 以及 COCRAFT_IMAGE_MODEL、COCRAFT_IMAGE_PROVIDER_KEY
docker run --rm -p 127.0.0.1:4000:4000 \
  --env LITELLM_MASTER_KEY \
  --env COCRAFT_CHAT_MODEL --env COCRAFT_CHAT_PROVIDER_KEY \
  --env COCRAFT_IMAGE_MODEL --env COCRAFT_IMAGE_PROVIDER_KEY \
  -v "$PWD/gateway/litellm.yaml:/app/config.yaml:ro" \
  ghcr.io/berriai/litellm:v1.108.20 --config /app/config.yaml --port 4000
```

也可在独立 Python 3.12 虚拟环境安装 `litellm[proxy]==1.108.20`，运行 `litellm --config gateway/litellm.yaml --host 127.0.0.1 --port 4000`。本机应用默认连 `http://127.0.0.1:4000/v1`。团队网关使用管理员分配的地址和限权密钥。[官方网关配置](https://docs.litellm.ai/docs/proxy/configuration/overview)

## 从源码构建

安装 Node.js 与项目声明的 pnpm 后，构建 Web 界面与服务端。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
```

打包 macOS 客户端时，在 Mac 上安装 Xcode Command Line Tools，并运行 `pnpm macos`。应用和压缩包输出到 `release/`。桌面壳负责启动和关闭服务，分发包内含 Web 界面、技能、服务端及 Node。

## 仓库结构

| 目录 | 内容 |
| --- | --- |
| desktop | Swift、AppKit 窗口和 WebKit 宿主 |
| web | assistant-ui 工作区和模型设置 |
| server | 本地 API、模型适配与 SQLite 持久化 |
| gateway | LiteLLM 模型别名与本机网关配置 |
| skills | 企划共写、叙事编辑、图文编排、同稿试案、装饰配图 |
| scripts | 构建与桌面打包 |

技术选型、旧能力去留、协作数据边界与各阶段验收见[完整计划](docs/PLAN.md)。

Harness M0 的原始调用链、函数迁移建议、技术决策和回归结果见 [M0 审计与基线](docs/validation/m0-baseline.md)。当前开关范围及回退以[M1接入契约](docs/architecture/hosted-runtime.md)为准。

M0-08～14 已建立独立的 [Harness 数据与接口契约](docs/architecture/harness-contracts.md)，验收见 [契约测试结果](docs/validation/m0-contracts.md)。可运行 `pnpm check:harness` 检查 JSDoc接口和schema类型；完整回归仍用 `pnpm test`。

M0-15～19 的 [状态机与恢复守卫](docs/architecture/harness-state-machine.md) 已完成纯状态规则与确定性测试。[该批验收记录](docs/validation/m0-state-machine.md)保留当时的CAS未完成状态，最新持久化结果见下方。

M0-20～23 已完成 [SQLite持久化与原子提交](docs/architecture/harness-persistence.md)，双进程CAS测试闭合M0-17；迁移需显式调用，默认关闭启动不加Harness表。M1已允许Hosted显式开关1调用迁移，宿主版本仍10。[持久化验收](docs/validation/m0-persistence.md)

M0-24/25 已完成 [事件回放、授权与元数据观测](docs/architecture/harness-replay-privacy.md)，24组持久序列通过G0-2，完整335项回归通过。M0-26的副本迁移、备份恢复、事务崩溃回滚和禁用态回退通过；真实新旧Runtime切换仍未验收，G0整体未通过。下一批M0-27～31。[本批验收](docs/validation/m0-replay-recovery.md)

以上为各批次历史结果。M0最终复核已完成M0-27～31；M0-07/26按原阶段要求验收开发保护、旧链路回退与副本恢复，真实执行器比较明确归M1-15/G1-4。状态以[最终验收](docs/validation/m0-final-gate.md)为准，未自动提交或推送。
