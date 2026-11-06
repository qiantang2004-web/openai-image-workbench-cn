# IPv6 服务器部署

部署完成后，工作台可通过 `https://[2607:ff28:a005:127::24]/` 访问。浏览器所在网络需要 IPv6 路由。Caddy 向 Let’s Encrypt 申请并自动续期该地址的 IP 证书，登录后才能访问页面、接口和图片。该入口使用单个 `workbench` 登录账号，登录者拥有同一套配置、图库和 API 用量权限。[Let’s Encrypt IP 证书](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) · [Caddy TLS](https://caddyserver.com/docs/caddyfile/directives/tls)

## 检查服务器

1. 更换曾在截图中显示的 root 密码。使用已核对主机指纹的 SSH 入口登录。灵梦云的这类主机要求客户端有 IPv6 路由，或经可达的双栈 SSH 跳板连接。[灵梦云 SSH 指南](https://lmyun.com/helpcontent/38.html)
2. 发布包面向 `x86_64` Linux，需要 Docker Engine 和 Docker Compose v2 或更新版本。镜像提前构建并随包上传，服务器主要承担转发 API 请求和保存图片。应用容器与网关容器的内存上限分别为 640 MiB 和 128 MiB，上传请求体上限为 32 MiB。1 GB 实例适合单人轻量使用，先从每次一张开始。
3. 核对系统、可用磁盘、已分配的 IPv6 地址、端口及出站网络。为证书验证和访问开放该 IPv6 的 TCP 80、443，SSH 保持原有策略。80 用于 ACME HTTP-01 和跳转，443 用于 HTTPS。应用端口 `127.0.0.1:3100` 留在回环。

```sh
uname -m
cat /etc/os-release
free -m
df -h /opt /var/lib
ip -6 addr show scope global
ss -ltn '( sport = :80 or sport = :443 or sport = :3100 )'
docker version
docker compose version
curl -6 --noproxy '*' -sS --connect-timeout 8 --max-time 15 -o /dev/null -w '%{http_code}\n' https://api.openai.com/v1/models
curl -6 --noproxy '*' -fsS --connect-timeout 8 --max-time 15 -o /dev/null https://acme-v02.api.letsencrypt.org/directory
```

无密钥的 OpenAI 探测预期返回 HTTP 401，用来确认 DNS、IPv6 和 HTTPS 通路。证书目录探测预期成功。遇到占用端口或出口故障时，先确认现有服务和网络配置。

## 安装发布包

在确认上线影响后，将压缩包及对应的 `.sha256` 上传到服务器，在上传目录核对文件。使用新目录，避免覆盖已有服务。

```sh
sha256sum -c openapi-workbench-ipv6-1.tar.gz.sha256 &&
mkdir -m 700 /opt/openapi-ipv6 &&
tar -xzf openapi-workbench-ipv6-1.tar.gz -C /opt/openapi-ipv6 &&
cd /opt/openapi-ipv6 &&
docker load -i images.tar &&
docker run --rm -it --network none openapi-workbench-edge:2.11.9 caddy hash-password
```

为工作台输入一个独立的强密码。将命令返回的 bcrypt 哈希填入 `/opt/openapi-ipv6/.env`，文件权限设为 `600`。哈希用单引号括住，以保留其中的 `$`。地址用浏览器显示的压缩形式，省去方括号。

```dotenv
OPENAPI_IPV6=2607:ff28:a005:127::24
OPENAPI_PASSWORD_HASH='在这里填写刚生成的 bcrypt 哈希'
```

```sh
chmod 600 .env &&
docker compose config --quiet &&
docker compose run --rm --no-deps --entrypoint caddy gateway validate --config /etc/caddy/Caddyfile --adapter caddyfile &&
docker compose up -d &&
docker compose ps &&
docker compose logs --tail 60 gateway
```

等 Caddy 日志确认取得 IP 证书，从具备 IPv6 的客户端打开 HTTPS 地址。未登录时页面和 `/api/config` 应返回 401。用 `workbench` 和刚设的密码登录后确认首页与配置状态可读，再在页面的“API 设置”输入自己的 OpenAI API Key。Key 以明文保存在服务器的配置卷，图片保存在图库卷。浏览器历史按地址单独保存。首次部署从空配置与空图库开始。

```sh
curl -6 -sS -o /dev/null -w '%{http_code}\n' 'https://[2607:ff28:a005:127::24]/api/config'
curl -6 -fsS -u workbench 'https://[2607:ff28:a005:127::24]/api/config'
```

第二条命令在终端提示输入密码。确认客户端证书验证成功后再保存 Key。容器重建会继续使用 Compose 数据卷，包括图片、Key 和证书。

## 停止与恢复

在 `/opt/openapi-ipv6` 运行 `docker compose stop` 停止本项目的两个容器，保留数据卷。可随后撤回本次为该地址添加的 80、443 放行规则。再次上线时加载要恢复的发布镜像与匹配的 Compose 配置，运行 `docker compose up -d`。切换发布包前保留上一版和数据备份。配置卷和证书卷的备份按密钥文件管理。

## 从源码构建

在资源充足的机器上，从项目根目录执行。构建使用 npm 锁文件，运行层为 Next.js standalone，包含静态资源和 MIT 许可。`.dockerignore` 只纳入构建所需源码和清单，配置文件、已生成图片与本机依赖不进入构建上下文。[Next.js standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)

```sh
docker build --platform linux/amd64 --provenance=false -f deploy/ipv6/Dockerfile -t openapi-workbench:ipv6-1 .
docker pull --platform linux/amd64 caddy:2.11.9-alpine
docker tag caddy:2.11.9-alpine openapi-workbench-edge:2.11.9
docker save --platform linux/amd64 -o images.tar openapi-workbench:ipv6-1 openapi-workbench-edge:2.11.9
```
