# Fix Synthetic Proxy Fake-IP (198.18.0.0/15) for Social Media CDN Hosts in omnimux-video

Issue: #1883

## Root Cause

Under transparent TUN / Fake-IP proxy DNS (`198.18.0.0/15`, RFC 2544), `i.ytimg.com` and `video.twimg.com` resolve to synthetic proxy IPv4 addresses. `plugins/plugins/omnimux-video/src/engine/remote-media.js` only exempted `omnimux.ai`, `*.omnimux.ai`, `media.aftermark.ai`, and `media.aftermark.workers.dev` via `allowSyntheticProxy`, without reusing `@omnimux/host-kit`'s compiled-in `isReviewedSocialMediaCdnHost` allowlist already adopted by `omnimux-inspiration` and `omnimux-workflow`. As a result, `video_process` rejected `i.ytimg.com` and `video.twimg.com` URLs with `remote media host resolved to non-public IP`.

## Security Design & Changes

1. **`plugins/plugins/omnimux-video/src/engine/remote-media.js`**:
   - Import `isReviewedSocialMediaCdnHost` from `../../lib/host-kit.js` (already bundled from `plugins/packages/host-kit/src/social-cdn.js`, zero duplication and zero `host-kit` changes).
   - Rename internal predicate `isReviewedOfficialVideoMediaHost` to `isReviewedVideoMediaProxyHost` and keep all existing strict lexical/IP checks (`[\s[\]%]`, leading `.`, `..`, trailing `..`, `isIP(clean) === 0`, `!isPrivateHostname(clean, { allowPublicIpv6Literal: true })`).
   - Return `REVIEWED_OFFICIAL_VIDEO_MEDIA_HOSTS.has(clean) || isReviewedSocialMediaCdnHost(clean)`, preserving exact official/catalog hosts (`omnimux.ai`, `media.aftermark.ai`, `media.aftermark.workers.dev`) and adding the 21 reviewed static social media CDN suffixes from `@omnimux/host-kit` (including `ytimg.com`, `twimg.com`, `googlevideo.com`, `ggpht.com`, `tiktokcdn.com`, `tiktokcdn-us.com`, `tiktokcdn-eu.com`, `ttcdn-us.com`, `tiktokv.com`, `tiktokv.us`, `ibyteimg.com`, `byteimg.com`, `ibytedtos.com`, `muscdn.com`, `cdninstagram.com`, `fbcdn.net`, `douyinpic.com`, `douyinvod.com`, `douyincdn.com`, `xhscdn.com`, `omnimux.ai`).
2. **Invariants preserved**:
   - Multi-tenant wildcard suffixes (`*.workers.dev`, `*.bytednsdoc.com`) remain excluded; only exact `media.aftermark.workers.dev` is exempted.
   - Literal `198.18.x.x` URLs, non-allowlisted/spoofed/malformed hosts resolving to `198.18.0.0/15`, loopback (`127.0.0.1`, `::1`), cloud metadata (`169.254.169.254`), RFC1918 (`10.0.0.1`, `172.16.0.1`, `192.168.1.1`), CGNAT (`100.64.0.1`), IPv4-mapped fake-IP (`::ffff:198.18.0.1`), and mixed DNS answer sets (`[198.18.0.1, 10.0.0.1]`, `[198.18.0.1, 127.0.0.1]`) remain hard-blocked.
   - DNS IP pinning, TLS SNI `servername`, manual redirect re-validation on every hop, and byte caps remain unchanged.

## Sibling Path Audit

- Modified: `plugins/plugins/omnimux-video/src/engine/remote-media.js` (single outbound remote media guard in `omnimux-video`; `job.js` re-exports it).
- Already covered (unchanged): `omnimux-inspiration` (`url-policy.js`), `omnimux-workflow` (`videoExtraction/urlGuard.ts`), `omnimux-assets` (`gateway-catalog.js`, official/catalog hosts only), `omnimux-products` (`public-fetch.js`, TikTok Shop CDN + opted-in HTTPS link import).
- Unchanged shared package: `plugins/packages/host-kit/src/social-cdn.js` already defines and bundles `isReviewedSocialMediaCdnHost` into `plugins/plugins/omnimux-video/lib/host-kit.js`.

## 回归验证

### 视频远端素材解析社媒 CDN 代理 Fake-IP

- 输入范围：已审查社媒 CDN 域名（`i.ytimg.com`、`I.YTIMG.COM.`、`video.twimg.com`、`pbs.twimg.com`、`rr1---sn-x.googlevideo.com`、`v16-webapp.tiktokcdn.com`、`scontent.cdninstagram.com`、`sns-webpic-qc.xhscdn.com`）与 `198.18.0.1` / `198.19.255.254` Fake-IP 边界，经 `materializeInput` 验证 IP 固定与 TLS SNI 及跳转到未审查域名 `evil.example`；反例覆盖未审查/仿冒/畸形域名与字面量 `198.18.0.1`，以及 `i.ytimg.com` / `video.twimg.com` 解析到 `127.0.0.1`、`169.254.169.254`、`10.0.0.1`、`100.64.0.1`、`172.16.0.1`、`192.168.1.1`、`::1`、`::ffff:198.18.0.1` 与混合应答。
- 性质：仅已审查的非 IP 官方/目录/社媒 CDN 域名在全部 DNS 应答均为规范 IPv4 `198.18.0.0/15` 时通过校验并固定该地址与 TLS SNI；未审查域名、仿冒后缀、畸形域名、字面量 Fake-IP、跳转至未审查域名，以及任意域名（含白名单域名）解析到非代理私网/环回/元数据/CGNAT/混合应答均保持拒绝。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/job-security.test.js`
- 撤回后失败：将 `isReviewedVideoMediaProxyHost()` 中的 `isReviewedSocialMediaCdnHost(clean)` 暂退回 `clean.endsWith('.omnimux.ai')` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/job-security.test.js`，退出码 `1`（10 pass / 1 fail），用例 `allows 198.18.0.0/15 fake-IP for reviewed social media CDN hosts while keeping SSRF blocks intact (#1883)` 报 `Error [VideoError]: remote media host resolved to non-public IP: i.ytimg.com`（`code: 'video-invalid-input'`）。
- 恢复后通过：恢复 `isReviewedSocialMediaCdnHost(clean)` 后运行同一命令，退出码 `0`（11 pass / 0 fail）。
