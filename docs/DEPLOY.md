# 部署 CoCraft 线上房间

## Docker Compose

1. 在服务器上安装 Docker Engine 和 Compose 插件，确认 `docker compose version` 可运行。使用包含 hosted 前后端的同一版源码。
2. 进入项目目录，复制环境配置并生成服务密钥。把生成的值填入 `.env` 的 `WE_FAMILY_SECRET`，并单独备份这个值。

   ```sh
   umask 077
   cp .env.example .env
   openssl rand -base64 48
   ```

3. 把 `WE_FAMILY_ORIGINS` 设为 `http://服务器IP:4318`。若修改了 `PORT`，来源也要使用新端口。启用内置 LiteLLM 时，把 `LITELLM_MASTER_KEY` 填入 `WE_FAMILY_DEFAULT_GATEWAY_KEY`，按账号授权填写 `WE_FAMILY_CHAT_MODEL` 和 `WE_FAMILY_CHAT_PROVIDER_KEY`。仓库的 LiteLLM 配置也加载桌面使用的 `studio-image` 别名，可按同一网关的模型配置填写 `WE_FAMILY_IMAGE_MODEL` 和 `WE_FAMILY_IMAGE_PROVIDER_KEY`。
4. 确保容器用户可以写入 SQLite 目录。以下命令以 Linux 上默认的容器 UID/GID 1000 为例。

   ```sh
   mkdir -p data
   sudo chown 1000:1000 data
   sudo chmod 700 data
   docker compose --profile litellm up -d
   docker compose ps
   ```

   使用已有网关时，在 `.env` 填写默认网关的地址、密钥和模型，运行 `docker compose up -d app`。Compose 的 LiteLLM 端口只在容器网络内可达。默认模型三项留空时，仍可使用文字房间。

5. 如果 `WE_FAMILY_SETUP_CODE` 留空，用 `docker compose logs app` 查看自动生成的设置码。打开 `http://服务器IP:4318/setup`，创建第一个账号。随后通过房间邀请注册其他账号。
6. 在服务器或云防火墙允许预期成员访问 TCP 4318，或允许实际配置的外部端口。Docker 发布的端口有自己的转发规则，配置完之后从另一台设备确认可访问范围。[Docker 防火墙文档](https://docs.docker.com/engine/network/packet-filtering-firewalls/)

HTTP 会明文传输密码、会话 cookie、邀请链接和消息。用 HTTP 联调时请选可信内网。需要经互联网访问时，按下文配置 HTTPS。

每个数据目录运行一个 app 进程。房间事件连接、正在流式生成的文本和限流计数都保存在当前进程内存中。

## 房间图片存储

默认使用 `WE_FAMILY_STORAGE=local`，图片保存在 `$WE_FAMILY_DATA_DIR/files`，对应 Compose 的 `./data/files`。`WE_FAMILY_UPLOAD_MAX_BYTES` 默认是 `10485760`（10 MiB）。每天的上传限额按 `WE_FAMILY_TIMEZONE` 的自然日计算。默认模型支持图片输入时，可用 `WE_FAMILY_DEFAULT_VISION=1` 启用，默认值为 `0`。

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
WE_FAMILY_STORAGE=s3
WE_FAMILY_S3_ENDPOINT=http://127.0.0.1:9000
WE_FAMILY_S3_BUCKET=cocraft
WE_FAMILY_S3_ACCESS_KEY=cocraft-app
WE_FAMILY_S3_SECRET_KEY=<COCRAFT_S3_SECRET 的值>
WE_FAMILY_S3_REGION=us-east-1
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

通过 `VACUUM INTO` 创建一致的在线备份。每次指定新的目标文件名，把备份复制到容器数据卷以外的位置。

```sh
backup_file="hosted-backup-$(date +%Y%m%d-%H%M%S).sqlite"
docker compose exec app node index.mjs admin backup "/data/$backup_file"
docker compose cp "app:/data/$backup_file" "./$backup_file"
```

备份和 `WE_FAMILY_SECRET` 都需要保留，分别存放在受控位置。更换 SECRET 后，用户需重新填写个人网关密钥。邀请列表也无法复制旧链接，已分享的链接仍按原有效期和撤销状态处理。

为房间图片备份并恢复同一批次的存储对象。本地存储对应数据目录中的 `files/`，S3 对应配置的桶及其 `rooms/` 前缀。已有图片的部署切换存储驱动前，应复制对应对象并保留各自的存储键。

恢复前先停止 `app`，将当前 `data` 目录整体改名留作回退。新建空的 `data`，把备份复制为 `data/hosted.sqlite`，把目录及数据库文件的所有者设为容器用户，再启动 `app`。使用和备份匹配的 SECRET。空目录可避免旧的 WAL 文件与恢复的数据混用。

升级前运行一次备份。更新到已发布的前后端源码版本后，在同一部署目录执行 `docker compose --profile litellm up -d --build`。使用已有网关时沿用 `docker compose up -d --build app`。查看 `docker compose ps` 和 `docker compose logs app` 确认启动及迁移结果。

## 重置密码

```sh
docker compose exec app node index.mjs admin reset-password '成员昵称'
```

命令直接在当前终端显示随机生成的新密码，并注销该成员的所有会话。

## 使用 Caddy 启用 HTTPS

把域名解析到服务器，放行 TCP 80 和 443。将 Compose 中 app 的端口映射改为 `127.0.0.1:4318:4318`，再在 `.env` 中设置 `WE_FAMILY_ORIGINS=https://rooms.example.com` 和 `WE_FAMILY_TRUST_PROXY=1`。用实际的域名替换示例值，重建 app 容器。限制 app 端口只接受本机代理的请求，由代理填写 `X-Forwarded-*`，使客户端 IP、原始 Host 和 HTTPS 会话 cookie 都能正确识别。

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

使用已有 LiteLLM 网关时，应把 `WE_FAMILY_DEFAULT_GATEWAY_URL` 改为这台主机实际可达的地址。管理命令同样可以从项目根目录运行。

```sh
node --env-file=.env server/dist/index.mjs admin reset-password '成员昵称'
node --env-file=.env server/dist/index.mjs admin backup ./hosted-backup.sqlite
```

Linux 可把源码与构建产物放在 `/opt/cocraft`，创建专用的 `cocraft` 用户，把环境文件复制到 `/etc/cocraft.env` 并限制读取权限。在环境文件中设置 `WE_FAMILY_DATA_DIR=/var/lib/cocraft`。将以下内容保存为 `/etc/systemd/system/cocraft.service`。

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

## 本地前后端联调

在仓库根目录运行 `pnpm dev:hosted`。默认 API 地址为 `http://127.0.0.1:4318`，数据与开发用密钥都在 `data-dev/`。首次启动会打印 `/setup` 使用的设置码，并启动一个本机假 LiteLLM 网关，它会逐字返回带 Markdown 表格的中文回复。

运行 `pnpm build` 后可以直接通过 4318 打开 hosted 网页。需要前端热更新时，在另一个终端运行 `pnpm --filter @we-family/web dev:hosted` 并打开 `http://127.0.0.1:5174`。若修改了开发 API 端口，同步设置前端的 `WE_FAMILY_API_URL`。
