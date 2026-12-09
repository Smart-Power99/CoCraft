# 开发指南

设计理念与技术选型见 [FOUNDATION.md](architecture/FOUNDATION.md)。

## 代码结构

| 路径                | 职责                                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `packages/protocol` | 对外协议：会话、Run、事件和 API 请求的 TypeBox schema                |
| `packages/harness`  | Agent 运行时：Run 生命周期、模型网关、MCP 工具接入；不依赖 Web 框架和数据库 |
| `apps/server`       | Fastify API、SSE 事件流和 PostgreSQL 存储                            |

## 本地运行

需要 Node.js 24+、pnpm 12 和 PostgreSQL。Node 直接运行 TypeScript 源码，没有构建步骤。

```bash
pnpm install
cp cocraft.config.example.json cocraft.config.json   # 选择启用的模型和 MCP 服务
export DEEPSEEK_API_KEY=...                          # 供应商密钥只通过环境变量提供
DATABASE_URL=postgres://... pnpm --filter @cocraft/server start
```

服务启动时自动执行数据库迁移，并把上次进程遗留的运行中 Run 标记为 `interrupted`。也可以用 `docker compose up --build` 同时启动 PostgreSQL 和服务，端口只绑定在本机 `127.0.0.1:3000`。

环境变量：`DATABASE_URL`（必填）、`HOST`（默认 `127.0.0.1`）、`PORT`（默认 `3000`）、`COCRAFT_CONFIG`（默认 `cocraft.config.json`）、`LOG_LEVEL`（默认 `info`）。

## 配置文件

- `models`：启用的模型，写作 `provider/modelId`，只有列出的模型能被 Run 使用；`defaultModel` 必须在其中。
- `providers`：OpenAI 兼容端点（如内网 LiteLLM），字段为 `id`、`api: "openai-completions"`、`baseUrl`、`apiKeyEnv` 和 `models`。
- `mcpServers`：与其他 MCP 客户端相同的格式，支持 stdio（`command`）和 Streamable HTTP（`url`）。`env` 和 `headers` 中的 `${VAR}` 从环境变量读取，缺失时启动失败。

## API

| 方法与路径                      | 说明                                                       |
| ------------------------------- | ---------------------------------------------------------- |
| `POST /sessions`                | 创建会话                                                   |
| `GET /sessions/:id/messages`    | 会话消息（不含模型思考内容）                               |
| `POST /sessions/:id/runs`       | 发起一次 Run，body 为 `{ input, model? }`；同一会话同时只能有一个运行中的 Run |
| `GET /runs/:id`                 | Run 状态                                                   |
| `GET /runs/:id/events`          | SSE 事件流；用 `?after=` 或 `Last-Event-ID` 从指定序号续读 |
| `POST /runs/:id/cancel`         | 取消运行中的 Run                                           |
| `GET /models`、`GET /health`    | 已启用模型、健康检查                                       |
| `GET /openapi.json`             | 由路由 schema 生成的 OpenAPI 文档                          |

## 检查

```bash
pnpm check   # 格式、lint、类型检查和测试
```

测试使用 PGlite（内存 PostgreSQL）和 pi-ai 的 faux 模型，不需要数据库和 API Key。
