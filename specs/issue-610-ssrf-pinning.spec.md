# Issue #610 SSRF Socket Pinning, Fail-Closed IPv6 & Image Magic-Byte Spec

## 背景与目标

补齐外发安全抓取链路的四项深度防御差距（`omnimux-workflow` 视频提取、`omnimux-inspiration` 网页 OG 抓取与桌面壳 `clipboardImageRead`）：
1. 将 DNS 预检解析到的公共 IP 列表直接固定进 Node `http(s).request` 底层 `lookup`（禁用连接池复用、按需保留非 IP 主机名 SNI），阻断 DNS Rebinding TOCTOU 窗口；
2. 收敛 IPv6 校验至严格 `2000::/3` 全局单播白名单（仅对合法 `::ffff:0:0/96` 嵌入 IPv4 委派公网检查，拦截 Teredo `2001::/23`、文档前缀 `2001:db8::/32` 与 `3fff::/20`、6to4 `2002::/16`、非 `2000::/3` 与 zone ID）并补全特殊 IPv4 保留段与别名黑名单；
3. 跨源重定向时剥离敏感凭据请求头（`Authorization`、`Proxy-Authorization`、`Cookie`、`Cookie2`、`X-Api-Key`）并将桌面图片重定向预算收紧至 5 次；
4. `clipboardImageRead` 对响应体执行光栅图像魔数校验（PNG/JPEG/GIF/WebP/严格 BMP/严格 ICO/TIFF/AVIF/HEIC/HEIF），拒绝伪装 HTML/SVG 载荷。

## 旧标准变更

由于 `clipboardImageRead` 从 Chromium `net.request`（仅支持 Cookie 隔离而不支持底层 Socket DNS IP 固定、最大重定向 20 次、且无内容魔数校验）切换为 Node `http(s).request` Socket IP 固定连接、将重定向次数上限收紧为 5 次，并要求返回像素数据须通过光栅魔数检查，`app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` 中以下依赖旧传输桩、旧 21 次跳转预算或非图像占位的既有断言同步更新：

- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `reads an original image through a credential-free in-memory Chromium session`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `reports an empty media type when the response names none`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `validates and follows each redirect itself, aborting the request it leaves`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `gives up on a redirect loop`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `refuses redirects to cloud metadata IP literals and private-DNS hosts (issue #363)`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `rejects redirects to the application Host`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `reads a same-port address of another host`
- `app/dsh-desktop-next/tests/upstream-family/file-actions.spec.ts` :: `keeps a read across iframe and same-document navigation`

## 验收标准

- 所有受影响测试全绿，且 `verify-test-standard-declarations` 与 `verify-fix-regression-test` 门禁通过；
- 新增 `requestImpl` / Socket `lookup` IP 固定、跨源凭据头剥离、`2000::/3` IPv6 拒绝列表与魔数伪装拦截测试在回退核心修复时可稳定断言失败。
