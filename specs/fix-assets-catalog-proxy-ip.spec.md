# Fix Synthetic Proxy Fake-IP (198.18.0.0/15) for Reviewed Public Asset Hosts

Issue: #1108

## Root Cause

When a local transparent TUN / fake-IP proxy (`198.18.0.0/15`, RFC 2544) is active, system DNS resolves official OmniMux domains (`omnimux.ai`, `assets.omnimux.ai`, `files.omnimux.ai`) and reviewed published-catalog media hosts into `198.18.x.x`. `resolveCatalogHost()` in `plugins/plugins/omnimux-assets/src/gateway-catalog.js` calls `resolvePublicHost()` without opting into `allowSyntheticProxy`. As a result, desktop public asset catalog refreshes (`GET /api/assets/v1/snapshot?surface=desktop`) and published media downloads fail with `non-public-ip` (logged as `Public asset catalog refresh failed {"reason":"network"}`), forcing the desktop app to stay on its stale bundled catalog.

## Security Design & Changes

Aligned with `plugins/docs/contracts/plugin-security-boundaries.md` section 2, `plugins/packages/host-kit/src/ssrf.js`, `specs/fix-inspiration-cdn-proxy-ip.spec.md`, and `app/dsh-community-market/src/network/restricted-http.ts`:

1. **`plugins/plugins/omnimux-assets/src/gateway-catalog.js`**:
   - Export `isReviewedPublicAssetHost(hostname)` using `normalizeHostname()` and `isIP(clean) === 0`, permitting only exact compiled-in hosts (`omnimux.ai`, `media.aftermark.ai`, `media.aftermark.workers.dev`, `lf3-static.bytednsdoc.com`) and `*.omnimux.ai`.
   - Export `resolveCatalogHost(url, signal, options = {})` passing `allowSyntheticProxy: isReviewedPublicAssetHost` (plus optional `lookup` injection for deterministic tests) while preserving `AbortSignal` racing and cleanup.
   - Pass explicit TLS SNI `servername` for non-IP hosts alongside `agent: false` and `createPinnedLookup(addresses)` in `fetchPublicAsset()`.
   - Dynamic user-configured `OMNIMUX_SITE_URL` values are never added to the synthetic-proxy allowlist.
2. **`plugins/plugins/omnimux-social/src/publish/cloud-media-stage.js`**:
   - Export `isReviewedCloudMediaProxyHost(hostname)` covering `omnimux.ai`, `*.omnimux.ai`, `media.aftermark.ai`, and `media.aftermark.workers.dev`, replacing the inline check that missed the apex `omnimux.ai` and reviewed catalog media hosts.
3. **`plugins/plugins/omnimux/src/media/source-loader.js`**:
   - Add `isReviewedOfficialMediaProxyHost(hostname)` covering `omnimux.ai`, `*.omnimux.ai`, `media.aftermark.ai`, `media.aftermark.workers.dev`, and `lf3-static.bytednsdoc.com` in `resolveSafeTarget()`.
4. **`plugins/plugins/omnimux-video/src/engine/remote-media.js`**:
   - Add `isReviewedOfficialVideoMediaHost(hostname)` covering `omnimux.ai`, `*.omnimux.ai`, `media.aftermark.ai`, and `media.aftermark.workers.dev` in `assertSafeRemoteMediaUrl()`.

Literal `198.18.x.x` URLs, multi-tenant wildcards (`*.workers.dev`, `*.bytednsdoc.com`), arbitrary hostnames, loopback/RFC1918/link-local/CGNAT/non-global IPv6/IPv4-mapped IPv6 (`::ffff:198.18.31.188`), and mixed DNS answer sets remain strictly rejected. DNS IP pinning and TLS SNI remain enforced on every hop including redirects.

## Sibling Path Audit

- Modified: `omnimux-assets` (`gateway-catalog.js`), `omnimux-social` (`cloud-media-stage.js`), `omnimux` (`source-loader.js`), `omnimux-video` (`remote-media.js`).
- Already covered (unchanged): `omnimux-inspiration` (`url-policy.js` already covers reviewed social CDNs and `.omnimux.ai`; `scraper-fallback.js` fetches arbitrary third-party HTML and stays excluded), `omnimux-products` (`public-fetch.js` already covers TikTok Shop CDN), `omnimux-workflow` (`urlGuard.ts` already covers reviewed social CDNs).
- Intentionally excluded (unchanged): `omnimux-market` (`icon-guard.ts` fetches arbitrary third-party skill icons), `omnimux-influencer` (`media-security.js` performs syntax and literal-IP validation only, without DNS resolution).
- Unchanged shared package: `plugins/packages/host-kit/` already implements and bundles `allowSyntheticProxy` and `normalizeHostname` in all four plugins.

## 回归验证

### 公共资产目录与媒体解析代理 Fake-IP

- 输入范围：已审查域名（`omnimux.ai`、`assets.omnimux.ai`、`files.omnimux.ai`、`media.aftermark.ai`、`media.aftermark.workers.dev`、`lf3-static.bytednsdoc.com` 及大写末尾点变形）与未审查域名（`evil.example`、`notomnimux.ai`、`attacker.workers.dev`、`omnimux.ai.evil.com`、`gateway.example`）、字面量 `198.18.31.188`、非代理保留地址及混合应答（`[198.18.31.188, 127.0.0.1]`），以及从 `assets.omnimux.ai` 重定向至 `evil.example`。
- 性质：仅已审查的非 IP 域名在解析为规范 IPv4 `198.18.0.0/15` 时通过校验并固定该地址；未审查域名、字面量 IP、其他保留段、IPv4 映射 IPv6、混合应答及重定向至未审查域名均以 `non-public-ip` 或 `private-host` 拒绝。
- 属性用例：`plugins/plugins/omnimux-assets/src/gateway-catalog.test.js`
- 撤回后失败：移除 `resolveCatalogHost()` 中的 `allowSyntheticProxy: isReviewedPublicAssetHost` 后运行 `node --test plugins/plugins/omnimux-assets/src/gateway-catalog.test.js`，退出码 `1`（8 pass / 1 fail），用例报 `Error: host resolved to non-public IP: omnimux.ai -> 198.18.0.1`（`code: 'non-public-ip'`）。
- 恢复后通过：恢复该行后运行同一命令与同一输入，退出码 `0`（全部通过）。

### 社媒发布云端素材暂存代理 Fake-IP

- 输入范围：`omnimux.ai`、`assets.omnimux.ai`、`files.omnimux.ai`、`media.aftermark.ai`、`media.aftermark.workers.dev` 与未审查域名 `evil.example`、`attacker.workers.dev`、`notomnimux.ai`、字面量 `198.18.31.188`，以及解析到 `127.0.0.1` 的 `omnimux.ai`。
- 性质：已审查根域与目录媒体域名在解析为 `198.18.31.188` 时允许下载；未审查域名、字面量 IP 与 `127.0.0.1` 应答继续返回 HTTP `403`。
- 属性用例：`plugins/plugins/omnimux-social/src/publish/cloud-media-stage.test.js`
- 撤回后失败：将 `allowSyntheticProxy` 退回旧谓词 `host === 'assets.omnimux.ai' || host.endsWith('.omnimux.ai')` 后运行 `node --test plugins/plugins/omnimux-social/src/publish/cloud-media-stage.test.js`，退出码 `1`（4 pass / 1 fail），用例报 `Error [SocialError]: host resolved to non-public IP: omnimux.ai -> 198.18.31.188`（`code: 'forbidden'`）。
- 恢复后通过：恢复 `allowSyntheticProxy: isReviewedCloudMediaProxyHost` 后运行同一命令与同一输入，退出码 `0`（全部通过）。

### 宿主媒体加载器代理 Fake-IP

- 输入范围：`omnimux.ai`、`assets.omnimux.ai`、`files.omnimux.ai`、`lf3-static.bytednsdoc.com`、`media.aftermark.workers.dev` 与未审查域名 `evil.example`、`attacker.workers.dev`，以及解析到 `127.0.0.1` 的 `omnimux.ai`。
- 性质：已审查官方及目录媒体域名解析为 `198.18.31.188` 时固定该地址并完成读取；未审查域名与 `127.0.0.1` 应答继续拒绝。
- 属性用例：`plugins/plugins/omnimux/src/media/source-loader.test.js`
- 撤回后失败：移除 `resolveSafeTarget()` 中的 `allowSyntheticProxy: isReviewedOfficialMediaProxyHost` 后运行 `node --test plugins/plugins/omnimux/src/media/source-loader.test.js`，退出码 `1`（6 pass / 1 fail），用例报 `Error [OmnimuxError]: image host resolved to non-public IP: omnimux.ai`（`code: 'omnimux-invalid-request'`, cause `code: 'non-public-ip'`）。
- 恢复后通过：恢复该行后运行同一命令与同一输入，退出码 `0`（全部通过）。

### 视频远端素材解析代理 Fake-IP

- 输入范围：`omnimux.ai`、`assets.omnimux.ai`、`files.omnimux.ai`、`media.aftermark.workers.dev`、`media.aftermark.ai` 与未审查域名 `evil.example`、`attacker.workers.dev`、字面量 `198.18.31.188`，以及解析到 `127.0.0.1` 的 `assets.omnimux.ai`。
- 性质：已审查官方与目录媒体域名解析为 `198.18.31.188` 时返回并固定该地址；未审查域名、字面量 IP 与 `127.0.0.1` 应答继续拒绝。
- 属性用例：`plugins/plugins/omnimux-video/src/engine/job-security.test.js`
- 撤回后失败：移除 `assertSafeRemoteMediaUrl()` 中的 `allowSyntheticProxy: isReviewedOfficialVideoMediaHost` 后运行 `node --test plugins/plugins/omnimux-video/src/engine/job-security.test.js`，退出码 `1`（6 pass / 1 fail），用例报 `Error [VideoError]: remote media host resolved to non-public IP: omnimux.ai`（`code: 'video-invalid-input'`）。
- 恢复后通过：恢复该行后运行同一命令与同一输入，退出码 `0`（全部通过）。
