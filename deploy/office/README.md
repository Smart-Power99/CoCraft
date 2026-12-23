# 内网文档侧栏

此配置面向 Linux amd64 内网测试。CoCraft 未配置文档服务时沿用本地只读预览。启用后，浏览器只访问 CoCraft 和独立的文档网关。文档服务通过内部网络读取文件并提交签名回调。不要公开 8080 端口。

1. 备份现有配置、数据库和服务镜像，确认没有运行中的任务或正在编辑的文档。
2. 将本目录的 compose.yml 复制为部署目录的 office.yml，替换 HOST_IP 为内网地址。将 office.conf 和 editor.html 放在同一目录。保留现有 Compose 覆盖文件。提前拉取配置文件中指定摘要的官方镜像。
3. 在部署目录单独创建权限 0600 的 office.env，内容为 JWT_SECRET 变量，使用至少 32 字节的独立随机密钥。不要提交此文件或复用其他服务的密钥。若部署在 HTTPS 下，网关也须使用 HTTPS，并同步修改 COCRAFT_OFFICE_URL 和代理协议头。
4. 将 office.yml 作为最后一份 Compose 配置载入。先启动 office-docs 和 office-gateway，确认 4319 端口的 /healthcheck 返回 true，再更新 server。网关和编辑器页面须能被浏览器访问。
5. 在专用测试会话上传包含公式的工作簿，检查重算、编辑、完成编辑、重新打开和旧版只读。Word 检查中文排版和保存。回滚前确认编辑器已关闭且保存完成，再恢复原配置和服务镜像。

编辑按会话及版本分配文档键。最后一名编辑者离开后，由文档服务提交最终文件。服务端重新验证写入策略、运行状态和版本，只追加新版本。保存确认暂存于单实例内存，重启后应以文件历史为准。当前未开放跨账号房间授权。

上线前请核对 [ONLYOFFICE Docs 社区版许可及适用限制](https://helpcenter.onlyoffice.com/docs/installation/community/faq) 和镜像安全更新。
