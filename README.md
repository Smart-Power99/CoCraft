# CoCraft

CoCraft 是一个多人和 AI 一起创作的共享空间。开个房间，邀请同伴，从一句想法开始。成员可以补充素材、提出修改，请 AI 把讨论做成网页、图片、报告或研讨纪要。

作品留在房间里，所有成员都可以查看。继续修改时，可以从选定版本出发。每次改版都记录发起人和修改基线，并行尝试各自保留，旧版也可以恢复为新版本。

筹备工作坊时，大家可以先在房间里定下地点和日程，再请 AI 做出活动页。集合时间有变化，就从初稿接着改，其他成员打开新版本即可核对，初稿依然可以找回。

CoCraft 首版通过手机和桌面浏览器使用。打开链接即可加入，独立软件在 H5 验证之后推进。

## 开发进度

H5 开发版支持浏览器开房、邀请、AI 生成和作品改版。当前 `main` 提供早期模型工作台，包含对话、生图、参考图续做和技能。下面的命令适用于当前主分支。 [H5 实施计划](docs/PLAN.md)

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
