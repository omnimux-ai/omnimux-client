# Spec: OmniMux Multimodal Source Loader Unification (#875 / Batch 5.3)

## 目标与范围

将 `plugins/plugins/omnimux` 中的多模态资源加载（本地代理路径解包、data URI 解码、本地文件读取、公网 HTTP(S) `GET` / `HEAD` 拉取、DNS IP 固定与重绑定/重定向 SSRF 防护、图片魔数嗅探）统一收敛至权威实现 `src/media/source-loader.js`，并完成以下迁移：

- 迁移 `src/media/stt-audio.js`、`src/text/image.js`、`src/text/video.js`（同步移除模块级 `defaultFfmpegResolver` 延迟单例）、`src/text/audio.js`、`src/text/document.js`（清理中段 import，统一 `probeRemoteDocument` 的 `HEAD` 探测走公网 SSRF 防护）；
- 将 `detectImageMagic` 从 `src/media/source-loader.js` 导出并迁移 `src/media/gateway-upload.js` 引用，同时对 `gateway-upload.js` 的 `uploadCache` 增加 `MAX_UPLOAD_CACHE_ENTRIES = 256` 过期清理与 LRU 上界淘汰。

## 旧标准变更

- `plugins/plugins/omnimux/src/media/muse-video-openai-video.test.mjs` :: `submits first_frame as POST /v1/videos with image + aspect_ratio + duration`
  - 原断言：使用 `${baseUrl}/first.png`（`http://127.0.0.1:<port>/first.png`）作为远程首帧图引用，并断言 `post.body.image` 等于该 loopback URL。
  - 必须改的理由：Batch 5.3 将 `src/text/image.js` 统一迁移到 `src/media/source-loader.js` 的 DNS 固定与公网主机校验（`isPublicMediaUrl`），非代理路径的 `127.0.0.1` URL 现按 SSRF 防护策略显式拒绝。
  - 新期望证据：测试改用公网占位域名 `https://cdn.example.test/first.png` 并由测试 `nodeFetch` 映射到本机 mock 上游端口，继续经真实 HTTP `GET /first.png` 校验 PNG 字节与 `POST /v1/videos` 完整载荷契约。
- `plugins/plugins/omnimux/src/media/muse-video-openai-video.test.mjs` :: `real client media entry submits first_frame via /v1/videos without a group header`
  - 原断言：`submitFirstFrame()` 传入 `${baseUrl}/first.png` 并断言 `post.body.image` 为 loopback URL。
  - 必须改的理由：同上，`probeTextImage` 统一接入公网主机 SSRF 校验后拒绝未经过本地代理路径解包的 `127.0.0.1` URL。
  - 新期望证据：改用 `https://cdn.example.test/first.png`（`nodeFetch` 路由至同一 mock 服务），完整保留 `/v1/videos` 无 group header 提交契约与 `post.body` 深度断言。

## 证伪方式

- 运行 `corepack pnpm --dir plugins --filter omnimux test`（含新增 `src/media/source-loader.test.js` 与更新后的 `src/media/muse-video-openai-video.test.mjs`）；
- 运行 `node plugins/scripts/verify-test-standard-declarations.mjs`、`node plugins/scripts/verify-host-kit-bundles.mjs`、`node plugins/scripts/verify-plugin-boundaries.mjs`、`node plugins/scripts/verify-no-cycles.mjs` 及全量插件构建与静态门禁，确认零违规且 100% 通过。
