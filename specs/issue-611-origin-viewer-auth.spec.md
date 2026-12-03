# Issue #611 Same-Origin Write Guards & `omnimux-viewer` Asset Route Auth Spec

## 背景与目标

对齐 `plugins/docs/contracts/plugin-security-boundaries.md` §1、§4 与 §5：
1. 收紧 `omnimux-tiktok-selection`（`http-routes.js`）与 `omnimux-workflow`（`http/helpers.ts`、`localFileRoutes.ts`）写操作同源守卫：移除对 `Sec-Fetch-Site: same-site` 的放行，不因缺省 `Origin`/`Referer` 而吞掉跨站拒絶异常，要求 `Origin` 与 `Referer` 均使用 `http(s):` 本机来源并在存在 `Host` 时严格匹配协议、主机名与端口；
2. 收紧 `omnimux-viewer` 资产路由（`src/index.ts`、`src/asset-route.ts`）：显式声明 `auth: 'required'` 与 `connection.requestRejection`（缺失服务 fail-closed 返回 `503`），使用 `lstat` + `open(..., O_RDONLY | O_NOFOLLOW)` + `handle.stat()` 拒绝符号链接，响应统一附带 `Cross-Origin-Resource-Policy: same-origin`，并将 HTML/图片 `guardHeaders` 收紧至禁用脚本与表单提交（`sandbox; default-src 'none'`）。

## 旧标准变更

由于 `assetHandler` 默认要求通过 `options.getConnection()` 验证 Host 会话（缺失连接服务 fail-closed 返回 `503 host auth unavailable`），原用于验证密钥未加载阶段返回 `503 viewer key not ready` 的测试需要传入已放行的测试连接上下文，`plugins/plugins/omnimux-viewer/tests/asset-route.test.ts` 中以下既有测试同步更新测试注入参数：

- `plugins/plugins/omnimux-viewer/tests/asset-route.test.ts` :: `the route answers 503 rather than serving anything while the key is still loading`

## 验收与回归测试

- `Sec-Fetch-Site: same-site`（含无 `Origin`/`Referer`）、跨端口 `Origin`/`Referer` 或非 HTTP 协议头访问选品与工作流受保护路由时稳定返回 `403`；
- `omnimux-viewer` 未鉴权请求返回 `401`/`403`、缺失 `connection` 返回 `503`、Tunnel `peer` 放行、签名符号链接返回 `404`，响应带 `Cross-Origin-Resource-Policy: same-origin` 且 HTML CSP 不含 `allow-scripts`/`allow-forms`。
