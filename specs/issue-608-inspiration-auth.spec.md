# Issue #608 — omnimux-inspiration 本地路由会话鉴权与扩展回环桥接边界收紧

- 将 `/omnimux/inspiration/local` 的 `webServer.register` `auth` 策略从常量 `'anonymous'` 收紧为动态策略选择器（仅已授权的回环浏览器扩展桥接 POST 端点与回环预检返回 `'anonymous'`，其余读、删、分析、翻译、分享与媒体流统一为 `'required'`）。
- 注册前置 `webserver/authorize` 监听器 `authorizeExtensionInspirationRequest`，基于回环源地址、合法回环 `Host`、`X-OmniMux-Bridge-Token` 或扩展白名单完成双边界鉴权。
- 同步更新 `omnimux-browser` 扩展 `loopbackFetch`、后台导出模块及面板请求，向回环灵感路由转发 `X-OmniMux-Bridge-Token`。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/http-security-route.test.js` :: `mounts post-done on auth=required host prefix for DSH 0.2.3-alpha.2 peer while blocking anonymous/extension callers`
  - 原断言：`assert.equal(dshWorld.route.auth, 'anonymous')`。
  - 必须改的理由：Issue #608 修复要求 `/omnimux/inspiration/local` 不再对全部请求无条件声明 `auth: 'anonymous'`，否则 Host 读/删/分析/翻译/分享/媒体流端点会绕过 DSH 会话鉴权；现改为按请求动态返回 `'anonymous'` 或 `'required'` 的策略函数。
  - 新期望证据：断言 `typeof dshWorld.route.auth === 'function'`，并对 Host-only `GET`/非桥接 `POST` 断言返回 `'required'`、对回环授权扩展桥接 `POST` 断言返回 `'anonymous'`、对非回环扩展 `POST` 断言返回 `'required'`。
