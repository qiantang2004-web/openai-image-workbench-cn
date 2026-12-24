# IPv6 服务器部署

此方案面向 Linux amd64 单人工作台。Caddy 只绑定指定 IPv6 的 80、443 端口，提供 HTTPS 和整站 Basic Auth；Next.js 仅监听服务器回环 `127.0.0.1:3100`。登录者共享 API Key、图库与用量权限，历史索引仍保存在各自浏览器。

## 1. 检查服务器与网络

运行服务器需要 Docker Engine、Docker Compose v2、可用磁盘及 IPv6 出站路由。构建发布包的机器需要 Linux（可用 WSL）、Docker Engine **28 或更新版本**与 BuildKit、GNU tar、sha256sum。镜像构建可放在另一台资源充足的 Linux 机器上。

```sh
uname -m
free -m
df -h /opt /var/lib
ip -6 addr show scope global
ss -ltn '( sport = :80 or sport = :443 or sport = :3100 )'
docker version
docker compose version
curl -6 --noproxy '*' -sS --connect-timeout 8 --max-time 15 -o /dev/null -w '%{http_code}\n' https://api.openai.com/v1/models
curl -6 --noproxy '*' -fsS --connect-timeout 8 --max-time 15 -o /dev/null https://acme-v02.api.letsencrypt.org/directory
```

架构应为 `x86_64`。没有 Key 的 OpenAI 探测预期返回 HTTP 401，用于确认 DNS、IPv6 和 HTTPS 通路；证书目录探测预期成功。确认端口未被其他服务占用，然后为该 IPv6 开放 TCP 80、443，SSH 保持原有策略。客户端也需要 IPv6 路由。

应用容器内存上限为 **896 MiB**，网关为 128 MiB，宿主建议至少 **2 GB 内存**，为系统、Docker 和文件缓存留出余量。网关与应用均将上传请求体限制为 32 MiB；最多 16 张参考图，整个 multipart 请求还包含蒙版与其他字段。每张参考图和蒙版最多 **16,777,216 像素**、最长边 **8192 像素**，例如 4096×4096 可以通过；超限会在像素解码前拒绝，需先缩小图片。此限制不删除或改写已有原图，旧的大图仍可查看和单独下载。

上传验证和服务端缩略图共用串行解码队列，sharp 单图并行度为 1、原生缓存为 16 MiB。验证只保留很小的解码输出，避免额外编码一张完整 PNG；multipart 解析也避免一次冗余的全请求复制。Linux 运行镜像设置 `MALLOC_ARENA_MAX=2`，减少 glibc 内存分配池造成的碎片，依据 [sharp 官方性能说明](https://sharp.pixelplumbing.com/performance/)。这不替代请求大小与像素限制。

2026-12-01 的隔离压力测试使用生产 Next.js 暖启动基线和当前服务端源码，没有真实 Key 或付费 API：每种格式都经过接近 32 MiB 的真实 multipart 路径，覆盖 PNG、16 位 PNG、渐进 RGB/CMYK JPEG、WebP、16 张参考图，以及 24 个同时请求的缩略图。原 640 MiB 配置在较大解码和渐进 CMYK 场景发生过 OOM，降低至 8 MP 仍有余量波动，因此没有继续牺牲输入尺寸。最终 16,777,216 像素、896 MiB、上述内存优化的组合退出码为 0，`OOMKilled=false`，`memory.events` 的 `max/oom/oom_kill` 均为 0；总 cgroup 峰值约 788.8 MiB（包含可回收文件缓存），最大阶段采样匿名内存约 489.8 MiB。结果是该合成压力负载下的观测，不是任意文件的内存上界。

可复跑脚本为 `scripts/image-memory-stress.mjs`。先在项目环境用 `--prepare <专用临时目录> 16` 生成合成图，再把 `src/`、该脚本及合成图复制到**无网络、无业务卷**的临时应用容器；以 `--memory=896m --memory-swap=896m`、`OPENIMAGE_MEMORY_STRESS=1`、`OPENIMAGE_STRESS_MEMORY_MIB=896`、`MALLOC_ARENA_MAX=2` 启动，保留本地生产服务作为基线，再运行 `--verify <容器内合成图目录> 16`。脚本只访问容器回环首页并执行本地解析/图片处理，要求 Docker 与匹配的 cgroup 限额；结束后检查退出码和 OOM 状态，删除本次临时容器与合成图。不要将该脚本指向真实图库。

磁盘缩略图通过 `/api/thumbnail/<原文件名>` 懒生成最大 320 像素的 WebP，不放大原图；缓存位于 `generated-images/.thumbnails/`，文件名以原文件名的 SHA-256 标识，附带来源指纹。原图丢失或改变不会返回旧缓存，删除原图会清理对应缓存。缩略图超限或生成失败只影响预览，不影响原图地址和单独下载；此缓存可重建，无需作为作品原件备份。作品备份和导入也会校验共享像素上限，旧的超限原图需要单独下载保存，不能直接写入 JSON 作品备份。

## 2. 从源码生成发布包

在项目根目录先检查输入与构建计划，不会调用 Docker 或生成文件：

```sh
bash -n scripts/package-ipv6.sh
bash scripts/package-ipv6.sh --dry-run
```

实际打包：

```sh
bash scripts/package-ipv6.sh --version ipv6-1
```

默认生成：

```text
dist/releases/openapi-workbench-ipv6-1.tar.gz
dist/releases/openapi-workbench-ipv6-1.tar.gz.sha256
```

脚本构建 Linux amd64 应用镜像、拉取固定版本 Caddy 镜像并导出；包中包含 `images.tar`、`compose.yaml`、`Caddyfile`、`.env.example`、`LICENSE`、`DEPLOY.md`、`RELEASE.txt` 和内部文件校验表 `manifest.sha256`。现有同名发布包不会被覆盖；新版本请换 `--version`，输出目录可用 `--output-dir` 指定。

`RELEASE.txt` 记录 Git 提交号、`source_dirty`、`source_context_sha256` 和构建存储模式。`source_dirty=true` 表示打包时工作区存在已修改或未跟踪文件；没有可用 Git 提交时为 `unknown`。提交号只能标识基线，实际源码以摘要为准：脚本先对明确列出的 Docker 输入生成固定快照，再将这个 tar 的同一份字节交给 Docker 构建，SHA-256 也直接来自这份 tar。摘要不包含部署说明等非构建文件，这些文件由包内 `manifest.sha256` 校验。

归档中的目录统一为 `0755`、文件为 `0644`、所有者与组为 `0:0`，避免非 root 用户打包、root 解压后，已移除 `DAC_OVERRIDE` 权限的 Caddy 无法读取配置。包内只放无真实凭证的模板；外层压缩包默认仍限制为当前用户可读写。

默认镜像使用 `fs` 存储。要把图片保存在浏览器，构建新版本：

```sh
bash scripts/package-ipv6.sh --version ipv6-browser-1 --storage-mode indexeddb
```

存储模式是构建选项，不在服务器 `.env` 中切换。更改模式需要重新构建镜像；旧图片不自动搬移。构建上下文不包含 `.local/`、`.env.local`、图库或本机依赖；运行镜像包含 standalone 产物、静态资源与 MIT 许可。

构建输入只包含 Dockerfile、依赖与构建配置、`LICENSE`、`public/`、`src/` 及 `.dockerignore`；任意深度的 `.env*`、`.local/`、`generated-images/` 和 `node_modules/` 均排除。不要把真实 Key 写入源码或静态资源。

轻量发布回归由普通用户运行，需要已经存在的 Caddy 镜像；脚本本身不会拉取镜像：

```sh
docker pull --platform linux/amd64 caddy:2.11.9-alpine
bash scripts/test-package-ipv6.sh
```

该回归在临时源码仓库中执行真实打包脚本，模拟昂贵的镜像构建与导出，检查 clean/dirty、构建输入摘要、私有文件排除和两层校验；随后在无网络、无主机挂载的临时 Caddy 容器内以 root 解压，验证归档权限及受限能力下的配置读取，并通过 `0600/uid1000` 反例确认测试能检出原问题。结束时删除测试目录与容器。CI 执行同样的回归；它不代替实际应用镜像构建、公网证书签发或真实 API 测试。

## 3. 上传、校验并加载

把压缩包及同名 `.sha256` 文件上传到服务器。下面使用默认版本，其他版本相应替换文件名。首次部署使用一个不存在的新目录，避免覆盖现有服务：

```sh
sha256sum -c openapi-workbench-ipv6-1.tar.gz.sha256
mkdir -m 700 /opt/openapi-ipv6
tar -xzf openapi-workbench-ipv6-1.tar.gz -C /opt/openapi-ipv6
cd /opt/openapi-ipv6
sha256sum -c manifest.sha256
docker load -i images.tar
cp -n .env.example .env
chmod 600 .env
docker run --rm -it --network none openapi-workbench-edge:2.11.9 caddy hash-password
```

每一步失败时先解决错误，再继续下一步。最后一条命令提示输入新的工作台登录密码，返回 bcrypt 哈希。编辑 `.env`，把示例地址替换为服务器实际 IPv6，把占位哈希换成刚生成的值：

```dotenv
OPENAPI_IPV6=2001:db8::1234
OPENAPI_PASSWORD_HASH='替换为生成的 bcrypt 哈希'
```

`2001:db8::/32` 是文档示例地址，不能直接用于上线。地址采用浏览器显示的压缩形式，省去方括号；哈希保留单引号，以防其中的 `$` 被 Compose 展开。不要把真实 `.env`、密码或 Key 放进发布包。

## 4. 验证配置并启动

```sh
docker compose config --quiet
docker compose run --rm --no-deps --entrypoint caddy gateway validate --config /etc/caddy/Caddyfile --adapter caddyfile
docker compose up -d
docker compose ps
docker compose logs --tail 60 gateway
```

Caddy 使用 Let’s Encrypt 的 shortlived IP 证书，自动续期；80 端口用于 HTTP-01 验证与 HTTPS 跳转。[Let’s Encrypt IP 证书](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability) · [Caddy TLS 配置](https://caddyserver.com/docs/caddyfile/directives/tls)

等日志确认取得证书后，从具有 IPv6 的客户端打开 `https://[你的IPv6]/`。先确认浏览器没有证书错误。未登录时首页、`/api/config` 和图片接口都应返回 401；使用账号 `workbench` 和刚设置的密码登录后，页面才可访问。随后在页面 API 设置中保存自己的 OpenAI API Key。

替换以下示例地址后测试，第二条命令提示输入登录密码：

```sh
curl -6 -sS -o /dev/null -w '%{http_code}\n' 'https://[2001:db8::1234]/api/config'
curl -6 -fsS -u workbench 'https://[2001:db8::1234]/api/config'
```

Key 明文位于 `config` 数据卷，磁盘模式原图位于 `images` 数据卷，证书位于 Caddy 数据卷。容器重建保留数据卷；历史索引按浏览器及访问地址分别保存。切换地址不会自动带来旧浏览器记录。

## 5. 停止、升级与恢复

在部署目录执行 `docker compose stop` 停止服务并保留卷。不要使用 `docker compose down -v`，除非明确要永久删除 Key、图片和证书。

升级前备份原发布包、`.env` 和数据卷。停止应用后，可通过 Docker 卷备份方式导出 `openapi-ipv6_config`、`openapi-ipv6_images`、`openapi-ipv6_caddy-data` 和 `openapi-ipv6_caddy-config`；配置与证书备份包含敏感信息，应限制访问。浏览器历史与浏览器模式原图需要在对应浏览器单独保留，不能由服务器卷备份恢复。

将新版本解压到另一个目录，校验并加载镜像后，复制原 `.env`，保持 Compose 项目名 `openapi-ipv6`，再执行 `docker compose up -d`。先确认新版本读到原配置及图片再清理旧包。回滚时使用旧目录中的配置和匹配的旧镜像，数据格式跨版本兼容性应单独核对。

仓库提供可复跑的本地检查与打包步骤；实际公网 IP 证书签发、服务器网络和真实 API 权限仍需在目标环境验证。
