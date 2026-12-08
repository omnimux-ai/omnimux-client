# Fix: Signed Public CDN URL Redaction, Load Error Isolation & Error Banner Tokens

Tracking Issue: #790

## Root Causes

1. TikTok public avatar CDN URLs carry `refresh_token`, `x-expires`, and `x-signature` query parameters that triggered `SECRET_VALUE_PATTERN` in `redact.js`, causing `sendJson` to emit HTTP 500 `secret-redaction-guard` on `GET /omnimux/social/accounts` (and `useSocialData`'s coupled `Promise.all` discarded the healthy `overview`).
2. `useSocialData` coupled `api.listAccounts()` inside the same `Promise.all` as `api.getOverview()`, dropping healthy `overview` state when account loading failed, and `SocialStage` mapped all `overviewError` errors to hardcoded offline copy without error context.
3. `styles.js` applied solid hover tokens (`--dsw-alias-state-error-secondary` and `--dsw-alias-state-warn-secondary`) to surface banners, notices, error toasts, and warning pills.

## 回归验证

### 公开签名 CDN 媒体链接脱敏放行与读取净化

- 输入范围：包含有效签名参数（数字 `x-expires` 或合规 `x-signature`）与短 token `refresh_token` 的允许域公开媒体 CDN 头像与封面链接，以及对抗走私样本（`sk-` 密钥、`%26` 编码参数、`,`/`;`/`)`/`]` 分隔符串联凭据、非法 `x-expires=foo`、`userinfo`、`JSON` 凭据字段、hash 片段凭据、语法/换行非法 URL）与磁盘遗留不安全链接（`seed: 4209`）。
- 性质：`containsLeakedSecret`、`sanitizeSafeHttpUrl` 与存取/路由输出应对合法公开签名 CDN 链接放行并返回 HTTP 200，同时严格拦截全部对抗走私凭据与非法 URL，并在读取阶段将遗留不安全链接降级为空而不致路由 500。
- 属性用例：`plugins/plugins/omnimux-social/src/redact-cdn-guard.test.js`
- 撤回后失败：撤回 `redact.js` 中 `containsLeakedSecret` 的 `maskBenignSignedPublicMediaUrls` 调用后运行 `node --test plugins/plugins/omnimux-social/src/redact-cdn-guard.test.js`，第 49 行报 `AssertionError: true !== false`（反例主机 `p16-common-sign.tiktokcdn-us.com`），第 152 行报 `AssertionError: null !== signedCoverUrl`，第 198 行报 `AssertionError: true !== false`，退出码 `1`。
- 恢复后通过：恢复加固后重跑同一命令，3 项用例（含对抗走私与 URL 校验用例）全部通过，退出码 `0`。

### 初始化错误隔离、报错详情呈现与横幅浅色语义样式

- 输入范围：`/overview` 正常而 `/accounts` 返回 HTTP 500、`/overview` 返回 HTTP 500 与 HTTP 503 的客户端请求场景，以及 `styles.js` 全部横幅/提示/气泡样式声明。
- 性质：`/accounts` 失败时不丢失已加载的 `overview` 状态徽章，隐藏无意义空列表引导并内联呈现具体报错；`/overview` 非网关错误呈现异常标题与明细；`styles.js` 中的表面横幅与徽章不得使用高饱和度悬停底色。
- 原回归：`plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- 覆盖边界：通过 JSDOM + React 状态机与样式表断言覆盖客户端状态区分、错误文案内联呈现及横幅 Token；真实 Electron Dev 客户端与线上真实社媒网关环境需重启 Dev 后端到端复验。
