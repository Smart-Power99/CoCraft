# 部署 CoCraft 线上房间

## Docker Compose

1. 在服务器上安装 Docker Engine 和 Compose 插件，确认 `docker compose version` 可运行。使用包含 hosted 前后端的同一版源码。
2. 进入项目目录，复制环境配置并生成服务密钥。把生成的值填入 `.env` 的 `COCRAFT_SECRET`，并单独备份这个值。

   ```sh
   umask 077
   cp .env.example .env
   openssl rand -base64 48
   ```

3. 把 `COCRAFT_ORIGINS` 设为 `http://服务器IP:4318`。若修改了 `PORT`，来源也要使用新端口。启用内置 LiteLLM 时，把 `LITELLM_MASTER_KEY` 填入 `COCRAFT_DEFAULT_GATEWAY_KEY`，按账号授权填写 `COCRAFT_CHAT_MODEL` 和 `COCRAFT_CHAT_PROVIDER_KEY`。仓库的 LiteLLM 配置也加载桌面使用的 `studio-image` 别名，可按同一网关的模型配置填写 `COCRAFT_IMAGE_MODEL` 和 `COCRAFT_IMAGE_PROVIDER_KEY`。
4. 确保容器用户可以写入 SQLite 目录。以下命令以 Linux 上默认的容器 UID/GID 1000 为例。

   ```sh
   mkdir -p data
   sudo chown 1000:1000 data
   sudo chmod 700 data
   docker compose --profile litellm up -d
   docker compose ps
   ```

   使用已有网关时，在 `.env` 填写默认网关的地址、密钥和模型，运行 `docker compose up -d app`。Compose 的 LiteLLM 端口只在容器网络内可达。默认模型三项留空时，仍可使用文字房间。

5. 如果 `COCRAFT_SETUP_CODE` 留空，用 `docker compose logs app` 查看自动生成的设置码。打开 `http://服务器IP:4318/setup`，创建第一个账号。随后通过房间邀请注册其他账号。
6. 在服务器或云防火墙允许预期成员访问 TCP 4318，或允许实际配置的外部端口。Docker 发布的端口有自己的转发规则，配置完之后从另一台设备确认可访问范围。[Docker 防火墙文档](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

HTTP 会明文传输密码、会话 cookie、邀请链接和消息。用 HTTP 联调时请选可信内网。需要经互联网访问时，按下文配置 HTTPS。

每个数据目录运行一个 app 进程。房间事件连接、正在流式生成的文本和限流计数都保存在当前进程内存中。

## 模型对话的思考强度

平台模型通过 `COCRAFT_DEFAULT_REASONING_EFFORTS` 声明网关支持的档位，例如 `low,medium,high`。个人网关在「设置 → 模型管理 → 思考强度」为默认模型勾选档位，保存后可在「新对话」的输入区选择。每个模型的档位单独保存，留空时沿用网关默认配置。
## 房间图片存储

默认使用 `COCRAFT_STORAGE=local`，图片保存在 `$COCRAFT_DATA_DIR/files`，对应 Compose 的 `./data/files`。`COCRAFT_UPLOAD_MAX_BYTES` 默认是 `10485760`（10 MiB）。每天的上传限额按 `COCRAFT_TIMEZONE` 的自然日计算。默认模型支持图片输入时，可用 `COCRAFT_DEFAULT_VISION=1` 启用，默认值为 `0`。

### 使用现有 MinIO

在运行 MinIO 的服务器上，用已有的管理员凭据执行以下命令。示例使用 MinIO `RELEASE.2023-03-20T20-16-18Z` 和 mc `RELEASE.2023-03-20T17-17-53Z`。先在当前 shell 中设置供命令使用的 `MINIO_ADMIN_USER` 和 `MINIO_ADMIN_PASSWORD`。[mc 发布记录](https://github.com/minio/mc/releases/tag/RELEASE.2023-03-20T17-17-53Z)

```sh
umask 077
COCRAFT_S3_USER=cocraft-app
COCRAFT_S3_SECRET="$(openssl rand -hex 32)"
mc alias set cocraft-admin http://127.0.0.1:9000 "$MINIO_ADMIN_USER" "$MINIO_ADMIN_PASSWORD" --api S3v4 --path on
mc mb --ignore-existing cocraft-admin/cocraft

cat > cocraft-images-policy.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": ["arn:aws:s3:::cocraft"] },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::cocraft/rooms/*"]
    }
  ]
}
JSON

mc admin user add cocraft-admin "$COCRAFT_S3_USER" "$COCRAFT_S3_SECRET"
mc admin policy create cocraft-admin cocraft-images ./cocraft-images-policy.json
mc admin policy attach cocraft-admin cocraft-images --user "$COCRAFT_S3_USER"
```

`s3:ListBucket` 用于启动时的 `HeadBucket` 检查。对象权限只覆盖 `cocraft/rooms/`。在 CoCraft 的 `.env` 中填写专用账号及其刚生成的密钥。[MinIO HeadBucket 实现](https://github.com/minio/minio/blob/RELEASE.2023-03-20T20-16-18Z/cmd/bucket-handlers.go#L1140-L1171)

```dotenv
COCRAFT_STORAGE=s3
COCRAFT_S3_ENDPOINT=http://127.0.0.1:9000
COCRAFT_S3_BUCKET=cocraft
COCRAFT_S3_ACCESS_KEY=cocraft-app
COCRAFT_S3_SECRET_KEY=<COCRAFT_S3_SECRET 的值>
COCRAFT_S3_REGION=us-east-1
```

应用和 MinIO 直接运行在同一台主机上时可使用上述回环地址。使用 Compose 默认网络时，地址应填写 app 容器可达的 MinIO 内网地址。MinIO 只监听 Linux 宿主机回环时，可以用下面的 Compose 覆盖文件让 app 使用宿主机网络，或者按「不用 Docker」直接启动应用。宿主机网络下，默认网关也应填写宿主机可达的地址。[Docker 宿主机网络](https://docs.docker.com/engine/network/drivers/host/)

```yaml
# compose.host.yml
services:
  app:
    network_mode: host
    ports: !reset []
    environment:
      PORT: "${PORT:-4318}"
```

使用覆盖文件时运行 `docker compose -f docker-compose.yml -f compose.host.yml up -d app`。CoCraft 启动时检查桶的连通性和权限。浏览器统一通过 CoCraft API 读取图片。
## 备份、恢复与升级

通过 Node 内置 SQLite backup API 创建一致的在线备份，只读源库且不触发 schema 迁移。每次指定新的目标文件名，把备份复制到容器数据卷以外的位置。Local 数据库备份及恢复演练见 [M0 备份与回退](runbooks/m0-backup-and-rollback.md)。

```sh
backup_file="hosted-backup-$(date +%Y%m%d-%H%M%S).sqlite"
docker compose exec app node index.mjs admin backup "/data/$backup_file"
docker compose cp "app:/data/$backup_file" "./$backup_file"
```

备份和 `COCRAFT_SECRET` 都需要保留，分别存放在受控位置。更换 SECRET 后，用户需重新填写个人网关密钥。邀请列表也无法复制旧链接，已分享的链接仍按原有效期和撤销状态处理。

为房间图片备份并恢复同一批次的存储对象。本地存储对应数据目录中的 `files/`，S3 对应配置的桶及其 `rooms/` 前缀。已有图片的部署切换存储驱动前，应复制对应对象并保留各自的存储键。

恢复前先停止 `app`，将当前 `data` 目录整体改名留作回退。新建空的 `data`，把备份复制为 `data/hosted.sqlite`，把目录及数据库文件的所有者设为容器用户，再启动 `app`。使用和备份匹配的 SECRET。空目录可避免旧的 WAL 文件与恢复的数据混用。

升级前运行一次备份。更新到已发布的前后端源码版本后，在同一部署目录执行 `docker compose --profile litellm up -d --build`。使用已有网关时沿用 `docker compose up -d --build app`。查看 `docker compose ps` 和 `docker compose logs app` 确认启动及迁移结果。

## 重置密码

```sh
docker compose exec app node index.mjs admin reset-password '成员昵称'
```

命令直接在当前终端显示随机生成的新密码，并注销该成员的所有会话。

## 使用 Caddy 启用 HTTPS

把域名解析到服务器，放行 TCP 80 和 443。将 Compose 中 app 的端口映射改为 `127.0.0.1:4318:4318`，再在 `.env` 中设置 `COCRAFT_ORIGINS=https://rooms.example.com` 和 `COCRAFT_TRUST_PROXY=1`。用实际的域名替换示例值，重建 app 容器。限制 app 端口只接受本机代理的请求，由代理填写 `X-Forwarded-*`，使客户端 IP、原始 Host 和 HTTPS 会话 cookie 都能正确识别。

```caddyfile
rooms.example.com {
    reverse_proxy 127.0.0.1:4318 {
        flush_interval -1
    }
}
```

Caddy 自动签发 HTTPS 证书，并为上游请求设置转发头。示例即时转发 SSE。若为代理启用访问日志，需要对邀请路径中的 token 脱敏。[Caddy 反向代理文档](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

## 不用 Docker

在项目根目录用 Node.js 24.11+ 和仓库声明的 pnpm 构建，再加载配置启动。

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm build
node --env-file=.env server/dist/index.mjs
```

使用已有 LiteLLM 网关时，应把 `COCRAFT_DEFAULT_GATEWAY_URL` 改为这台主机实际可达的地址。管理命令同样可以从项目根目录运行。

```sh
node --env-file=.env server/dist/index.mjs admin reset-password '成员昵称'
node --env-file=.env server/dist/index.mjs admin backup ./hosted-backup.sqlite
```

Linux 可把源码与构建产物放在 `/opt/cocraft`，创建专用的 `cocraft` 用户，把环境文件复制到 `/etc/cocraft.env` 并限制读取权限。在环境文件中设置 `COCRAFT_DATA_DIR=/var/lib/cocraft`。将以下内容保存为 `/etc/systemd/system/cocraft.service`。

```ini
[Unit]
Description=CoCraft hosted rooms
After=network.target

[Service]
User=cocraft
Group=cocraft
WorkingDirectory=/opt/cocraft
EnvironmentFile=/etc/cocraft.env
StateDirectory=cocraft
StateDirectoryMode=0700
ExecStart=/usr/bin/node /opt/cocraft/server/dist/index.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

修改 `ExecStart` 中的 Node.js 路径以匹配服务器。运行 `sudo systemctl daemon-reload` 和 `sudo systemctl enable --now cocraft`，用 `sudo journalctl -u cocraft` 查看首次设置码及启动信息。

## CoCraft AI 群聊助手

用管理员账号进入「设置 → CoCraft AI」。该页的配置应用于所有房间，每个房间独立读取自己的公开讨论和共享作品。
- **平台模型**复用已配置的平台网关。选择**自定义模型**可直接在页面填写 OpenAI 兼容的 HTTPS 公网 API 地址、模型 ID 和模型服务密钥。使用部署到内网的 LiteLLM 时，在服务端将它配置为平台网关即可。
- **回复方式**可选主动参与或仅响应 `@CoCraft AI`。主动参与会在公开讨论出现问题或征求意见、且消息稍作停顿时触发。同房间的主动回复受所设间隔约束。
- **助手提示词、生成参数和群聊技能**随时可在页面调整。温度和最大输出 token 留空时由模型服务决定。保存后，后续回复会应用新配置。
- **操作建议**需要房主或编辑确认。作品生成或修订后仍需要另行采用。个人对话、个人工作区、手动发起的作品操作和单独更新笔记沿用各自的原有模型设置。

群聊房间默认同时运行 3 项 AI 回复、作品操作或聊天笔记任务。房主可在房间设置中将「AI 同时回答数」设为 1 至 `COCRAFT_ROOM_AI_CONCURRENCY_MAX`，该部署上限默认是 8。部署上限低于房间设定时，以部署上限为准。个人对话和个人工作区固定为 1。全站所有房间共用 `COCRAFT_AI_CONCURRENCY`，默认同时运行 16 项。AI 总结按房间独立串行运行。

群聊模型密钥加密存入 hosted 数据库。升级时保留现有数据目录与服务密钥原值。现有部署的 `WE_FAMILY_` 启动变量可过渡使用，对应的 `COCRAFT_` 变量优先。此前填写的 LobeHub 变量可以删除，群聊模型在网页里选择即可。

## AI 总结

群聊房间默认开启 AI 总结，房主可关闭。它使用管理员在「设置 → CoCraft AI」中选择的模型。每个房间分别计算 AI 总结次数，并按 `COCRAFT_TIMEZONE` 的自然日重置。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `COCRAFT_AUTO_IDLE_MS` | 1500 | 最后一条聊天后的等待时间，单位为毫秒 |
| `COCRAFT_AUTO_MAX_WAIT_MS` | 10000 | 第一条待整理聊天的最长等待时间，单位为毫秒 |
| `COCRAFT_AUTO_BATCH_SIZE` | 6 | 攒到多少条待整理聊天就开始 |
| `COCRAFT_AUTO_DAILY_LIMIT` | 150 | 每房间每天可启动的总结批次。设为 0 时暂停总结 |
| `COCRAFT_AUTO_REASONING_EFFORT` | 空 | 可填 `low`、`medium` 或 `high`。留空用网关默认档位 |

满足任一调度条件即可开始。一次模型重试属于同一批次，批次次数独立于个人共享 AI 额度。以上变量同样兼容 `WE_FAMILY_` 前缀。

## 图片创作配置

图片默认关闭。确认默认网关支持指定模型、尺寸、数量和编辑能力后，才配置 `.env.example` 中的 `COCRAFT_IMAGE_*` 并在开发副本启用 Room 操作开关。异步 job 是可选的自定义网关扩展，不能直接假定 LiteLLM 支持。备份和回退、资源 ACL、模拟证据及真实授权缺口见[图片创作验收](validation/m5-image-creation.md)。

## 本地前后端联调

Harness默认关闭。开发副本可显式设置`HARNESS_ENABLED=1`，Hosted标准/开发入口会增加独立Harness表，并将个人普通对话及房间明确`@CoCraft AI`接入新Runtime；Local仍拒绝1。启用前备份SQLite、files/对象集合及原服务密钥，先验证副本。设回0重启保留已提交前缀，不重执行同号请求；不删表或修改user_version。真实模型及G1尚未验收，本批未部署生产。[接入范围与差异](architecture/hosted-runtime.md) · [备份与回退](runbooks/m0-backup-and-rollback.md)

在仓库根目录运行 `pnpm dev:hosted`。默认 API 地址为 `http://127.0.0.1:4318`，数据与开发用密钥都在 `data-dev/`。首次启动会打印 `/setup` 使用的设置码。开发服务默认启动本机 LiteLLM 假网关，群聊可体验 CoCraft AI 的回复、确认和自动总结。

也可运行 `node --env-file=/绝对路径/.env.local-dev server/scripts/dev-hosted.mjs`。配置 `COCRAFT_DEFAULT_GATEWAY_URL` 及对应的模型和密钥后，开发服务会直接使用该网关，兼容 `WE_FAMILY_` 前缀。

运行 `pnpm build` 后可以直接通过 4318 打开 hosted 网页。需要前端热更新时，在另一个终端运行 `pnpm --filter @cocraft/web dev:hosted` 并打开 `http://127.0.0.1:5174`。若修改了开发 API 端口，同步设置前端的 `COCRAFT_API_URL`。
