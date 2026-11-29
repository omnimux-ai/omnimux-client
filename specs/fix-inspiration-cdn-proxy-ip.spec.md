# Fix Synthetic Proxy Fake-IP Media Downloads for Reviewed Social Media CDN Hosts

Issue: #474

## Root Cause

When a transparent TUN / fake-IP proxy is active on the user machine (`198.18.0.0/15`), system DNS resolves external social media CDN hostnames (for example `p16-common-sign.tiktokcdn-us.com`) into RFC 2544 IPv4 addresses (`198.18.x.x`). `assertPublicResolvedHost()` in `plugins/plugins/omnimux-inspiration/src/url-policy.js` rejects all `198.18.0.0/15` answers unconditionally via `isPrivateAddress()`, causing direct URL / social-link media downloads (`POST /omnimux/inspiration/local/import-url`, extension capture downloads, rival downloads, and media export) to fail with HTTP 502 even after upstream social resolution succeeds.

## Security Design & Changes

Align strictly with PR #450 (`omnimux-products`) and `app/dsh-community-market` (`SYNTHETIC_PROXY_NETWORK`):

1. **`plugins/plugins/omnimux-inspiration/src/url-policy.js`**:
   - Keep `isPrivateIpv4()`, `isPrivateAddress()`, `isPrivateHostname()`, `isPublicHttpUrl()`, and `isDownloadableHttpUrl()` unchanged so literal `198.18.x.x` URLs and unreviewed hostnames remain rejected.
   - Export compiled-in `REVIEWED_SOCIAL_MEDIA_CDN_SUFFIXES` and `isReviewedSocialMediaCdnHost(hostname)` covering reviewed static media CDN suffixes (TikTok/ByteDance, Meta/Instagram/Facebook/Threads, X/Twitter, YouTube/Google, Douyin/Xiaohongshu, and OmniMux official CDN); multi-tenant generic hosting suffixes are intentionally excluded.
   - Export `isSyntheticProxyIpv4(address)` recognizing strict canonical dotted-quad IPv4 answers in `198.18.0.0/15` only.
   - Extend `assertPublicResolvedHost(hostname, deps)` / `assertDownloadableUrl(url, deps)` with an opt-in `allowSyntheticProxyForHostname` callback. Canonical IPv4 `198.18.0.0/15` answers are accepted only when `allowSyntheticProxyForHostname(normalizedHost) === true` for a non-IP public hostname; loopback, RFC1918, link-local, CGNAT, IPv6-private, IPv4-mapped IPv6 (`::ffff:198.18.x.x`), non-canonical IPv4, mismatched address families, and mixed answer sets remain refused.
2. **`plugins/plugins/omnimux-inspiration/src/downloader.js`**:
   - Forward `opts.allowSyntheticProxyForHostname` into `fetchValidated()` / `assertDownloadableUrl()` so both the initial hop and every redirect hop re-check the allowlist before `pinnedMediaFetch()` pins the socket address and TLS `servername`.
3. **Reviewed sibling media-download callers in `omnimux-inspiration`**:
   - Pass `allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost` in `http-handlers.js` (`downloadCloudAsset`, `downloadImportMedia`, `downloadCoverBestEffort`, `downloadAnalyzeVideo`), `capture-handler.js` (`downloadCaptureMedia`, `resolveCaptureCover`), `rival/rival-routes.js` (`downloadPostMedia`), and `media-export.js` (`exportMediaFile`).
   - Do NOT opt in `scraper-fallback.js` (`fetchWebOgMetadata`), which fetches arbitrary third-party web HTML rather than reviewed CDN media assets.

## Verification

- Regression tests in `url-policy.test.js`, `downloader.test.js`, and `social-import.test.js`, including bi-directional falsification when disabling the opt-in exemption branch.
- Full `omnimux-inspiration` test suite (`deny-network` enforced), `build:all`, `bundle-lock.mjs`, `workspace-check.mjs --check`, `registry:verify`, `verify:product-baseline`, `verify:silent-catch`, `check:boundaries`, `verify:plugin-load`, `verify-fix-regression-test.mjs`, `verify-test-standard-declarations.mjs`, `doc-lint`, and `git diff --check`.
- Post-merge Dev sync + Dev restart + live Dev Web verification of `POST /omnimux/inspiration/local/import-url` without `cloud_id` on a TikTok `/photo/<id>` URL while keeping literal `198.18.x.x` URLs rejected.
