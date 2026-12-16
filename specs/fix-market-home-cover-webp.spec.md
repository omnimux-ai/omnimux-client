# Fix: Accept Cloudflare Polish `image/webp` in `omnimux-market` `home-cover.test.ts`

## 背景与根因

`https://dl.omnimux.ai/market/covers/*.png` 启用了 Cloudflare Polish（响应头携带 `cf-polished: ok`、`vary: accept, accept-encoding`、`cache-control: max-age=14400`）。当 `omnimux-market` 的 `fetchSafeIconBytes` 发送含 `image/webp` 的 `Accept` 请求头并在 CI runner 上命中已优化的边缘缓存时，CDN 返回合法的 WebP 字节流，`sniffSafeRasterImageMime` 正确嗅探并返回 `image/webp`。既有测试严格断言 `image/png` 会在任意触发 Cloudflare Polish 缓存的节点上误报失败。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/tests/home-cover.test.ts` :: `icon handler serves all 8 default market expert avatars locally without network`
  - 原断言：`assert.equal(res.headers['content-type'], 'image/png', ...)`
  - 必须改的理由：`dl.omnimux.ai` 开启 Cloudflare Polish 且 `fetchSafeIconBytes` 声明接受 `image/webp`，命中 CDN 缓存时真实合法返回 `image/webp`。
  - 新期望证据：改为 `assert.match(res.headers['content-type'] ?? '', /^image\/(?:png|webp)$/, ...)`，仍严格限定仅允许安全位图 PNG/WebP（拒绝 HTML/SVG/JSON），本地 `node --test plugins/plugins/omnimux-market/lib/tests/home-cover.test.js` 与 CI `Plugin tests (workflow-market)` 全通过。
