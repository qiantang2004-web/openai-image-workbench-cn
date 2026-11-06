# 架构简记

- Next.js App Router / React / TypeScript；保留上游 shadcn 与 Tailwind。
- `src/app/page.tsx` 管理表单、结果、SSE 和浏览器历史，业务组件位于 `src/components`。
- `/api/images` 接受 multipart 表单，沿用生成/编辑模式，直接请求 OpenAI Images API；普通请求返回 JSON，流式请求返回 SSE。
- `/api/config` 的 GET 返回安全状态 `{ configured, source }`；PUT 保存 Key，DELETE 移除页面配置。响应、错误和日志不包含 Key。
- 图片默认落盘至 `generated-images`，由图片接口读取；历史元数据存当前浏览器。页面设置通过本机请求保存 Key 到 `.local/openai-config.json`，不在浏览器持久化。读取优先级为页面文件、环境变量、未配置，坏文件不回退。
- `src/lib/server` 提供原子配置存储、同源校验、单进程任务锁及错误归类。配置写入与生成共用锁。生成取得锁后读取配置，客户端固定官方 API 并禁用自动重试。
- 主题复用 `next-themes`，默认深色并持久保存明暗选择。所有工作台颜色通过 CSS 语义变量表达，蒙版像素不参与主题切换。
- `src/lib/cost-utils.ts` 根据完整 usage 计算估算费用；无有效用量时返回 null。
- 默认启动仅监听本机回环地址。IPv6 部署显式设置单一 HTTPS 来源，所有公网请求先由 Caddy 验证整站登录。Next.js 监听服务器回环地址，Key 和原图存放在独立的 Docker 数据卷。历史索引随访问地址和浏览器各自保存。[IPv6 部署说明](deploy-ipv6.md)
