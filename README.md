# 🧱 CoCraft（造物间）

> **像玩《我的世界》一样，用对话一起建造。**
>
> *Multiplayer creation, driven by chat and versioned like Git.*

**CoCraft** 是一个受《我的世界》创造模式和 Git 启发的多人 AI 共创沙盒。开个房间，邀请同伴，从一个想法开始。有人提点子，有人补素材，AI 把讨论做成网页、图片、报告或研讨纪要。

作品留在房间里。大家可以打开同一版预览，也可以基于选定版本继续改。不同方向的尝试各自保留，旧版随时可以找回。

## 核心特性

- **开房间联机共创。** 通过链接邀请同伴，在同一房间实时讨论、分享素材和查看作品。
- **对话即建造。** 把想法和反馈发给房间 AI，让它做出初稿，或沿用指定版本继续修改。
- **多种作品，一个房间。** 网页、图片、报告和研讨纪要都可以作为房间作品集中预览和分享。
- **类 Git 版本控制。** 生成和修改会保存为版本，并记录发起人和修改基线。并行方案各自保留，恢复旧内容也会生成新版本。差异对比（Diff）和方案合并（Merge）放在后续规划中。

## 适用场景

- **产品与设计团队**可以边讨论需求，边生成可预览的网页原型，再按评审意见改版。
- **内容与营销团队**可以围绕同一主题试做不同风格的海报或文案，选定一版继续打磨。
- **研究与项目小组**可以把资料和讨论整理成报告，回看每次修改及其来源。
- **朋友之间**可以开个房间，一起试做主题网站或互动故事。

CoCraft 首版通过手机和桌面浏览器使用。打开链接即可加入，独立软件在 H5 验证之后推进。

## 开发进度

Harness **M0 地基与G0验收完成**，完整340项回归、类型检查和构建通过。[最终验收](docs/validation/m0-final-gate.md) · [双人领域契约](docs/architecture/co-creation-domain.md)。尚未启用新Runtime：HARNESS_ENABLED=1明确拒绝，0运行原链路；真实新旧执行切换留在M1-15/G1-4。采用CAS等既有产品缺口已记录，本轮没有推进M1。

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

Harness M0 的实际调用链、函数迁移建议、技术决策和回归结果见 [M0 审计与基线](docs/validation/m0-baseline.md)。当前执行链路保持原实现；`HARNESS_ENABLED` 默认 `0`，设为 `1` 会明确拒绝启动，待真实 Runtime 就绪后再验收启用与切换。

M0-08～14 已建立独立的 [Harness 数据与接口契约](docs/architecture/harness-contracts.md)，验收见 [契约测试结果](docs/validation/m0-contracts.md)。可运行 `pnpm check:harness` 检查 JSDoc接口和schema类型；完整回归仍用 `pnpm test`。

M0-15～19 的 [状态机与恢复守卫](docs/architecture/harness-state-machine.md) 已完成纯状态规则与确定性测试。[该批验收记录](docs/validation/m0-state-machine.md)保留当时的CAS未完成状态，最新持久化结果见下方。

M0-20～23 已完成 [SQLite持久化与原子提交](docs/architecture/harness-persistence.md)，双进程CAS测试闭合M0-17；迁移需显式调用，当前启动不自动加表或启用Harness。[持久化验收](docs/validation/m0-persistence.md)

M0-24/25 已完成 [事件回放、授权与元数据观测](docs/architecture/harness-replay-privacy.md)，24组持久序列通过G0-2，完整335项回归通过。M0-26的副本迁移、备份恢复、事务崩溃回滚和禁用态回退通过；真实新旧Runtime切换仍未验收，G0整体未通过。下一批M0-27～31。[本批验收](docs/validation/m0-replay-recovery.md)

以上为各批次历史结果。M0最终复核已完成M0-27～31；M0-07/26按原阶段要求验收开发保护、旧链路回退与副本恢复，真实执行器比较明确归M1-15/G1-4。状态以[最终验收](docs/validation/m0-final-gate.md)为准，未自动提交或推送。
