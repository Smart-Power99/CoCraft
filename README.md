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

线上 H5 支持开房和邀请。登录后也可以点「新对话」，沿用「设置」里的模型，回看当前账号的个人对话。房间默认打开「聊天」，可以问 AI 或查看笔记。在原消息上发起操作后，可以到「操作」查看进度、失败提示和作品版本。现阶段作品支持 Markdown 文稿，确认过的事项和采用的版本可导出为一份 Markdown 文件。 [H5 实施计划](docs/PLAN.md) · [部署说明](docs/DEPLOY.md)

## 早期桌面原型

早期桌面原型支持 Apple Silicon Mac，测试包采用临时签名。解压原型包后，将其中的应用拖入「应用程序」并打开。 [原型验收记录](docs/VALIDATION.md)

打开「模型设置」，填入已有 **LiteLLM Proxy** 的地址和访问密钥，点击「读取模型列表」，选定网关中的对话与图片模型。可以使用已有团队网关，也可以按下文启动本机网关。「自动选择」技能模式需要支持工具调用的对话模型。「日常对话」及手选技能支持普通流式对话。图片编辑需要所选网关模型支持 `/v1/images/edits`。

聊天、图片和模型设置保存在 `~/Library/Application Support/we-family/`。网关密钥只写入当前用户可访问的本地数据库，模型供应商密钥由 LiteLLM 管理。

## 启动 LiteLLM Proxy

[网关配置](gateway/litellm.yaml) 固定了 `studio-chat` 和 `studio-image` 两个别名。设置以下环境变量后从项目根运行。对话模型填写供应商前缀及所获授权的实际模型名。图片模型选择同时支持生图和编辑、能返回 Base64 图片的模型。供应商密钥可相同。

```sh
export LITELLM_MASTER_KEY="sk-$(openssl rand -hex 32)"
# 按实际账号设置 WE_FAMILY_CHAT_MODEL、WE_FAMILY_CHAT_PROVIDER_KEY
# 以及 WE_FAMILY_IMAGE_MODEL、WE_FAMILY_IMAGE_PROVIDER_KEY
docker run --rm -p 127.0.0.1:4000:4000 \
  --env LITELLM_MASTER_KEY \
  --env WE_FAMILY_CHAT_MODEL --env WE_FAMILY_CHAT_PROVIDER_KEY \
  --env WE_FAMILY_IMAGE_MODEL --env WE_FAMILY_IMAGE_PROVIDER_KEY \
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
