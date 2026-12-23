# Fix Default `connectTimeout` and `keepAliveTimeout` in `@deepseek-ai/dsh-http-proxy`

Issue: #1120

## Root Cause

Electron's embedded Node runtime ships `undici` v7 while `@deepseek-ai/dsh-http-proxy@0.3.0-rc.4` installs an `undici` v8 global dispatcher. Cross-version calls through `Dispatcher1Wrapper` force `allowH2: false` (HTTP/1.1). Because `dsh-http-proxy` left `undici`'s timeout options unset:

1. `keepAliveTimeout` defaulted to `4_000ms`, closing idle HTTP/1.1 connections during ordinary multi-second tool calls and forcing a fresh TCP/TLS handshake on the next model turn.
2. `connectTimeout` defaulted to `10_000ms`, causing `UND_ERR_CONNECT_TIMEOUT` retries whenever a slow proxy or upstream TLS handshake exceeded 10 seconds, regardless of provider `timeoutMs`.
3. On direct policies (`policy.source === "none"`), `installGlobalProxy` kept an early no-op return when no prior policy was installed (and only replaced the built-in client for `undici < 8`), leaving direct requests without the configured timeout defaults.

## Patch Design

Updated `app/patches/dsh-http-proxy@0.3.0-rc.4.patch` (and refreshed the corresponding patch hash and checksum in `app/yarn.lock`):

- Defined `DEFAULT_CONNECT_TIMEOUT_MS = 30_000` and `DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 30_000` (leaving `keepAliveMaxTimeout` at undici's `600_000ms` default and continuing to honor server `Keep-Alive: timeout=...` response headers).
- Extended `DispatcherOptions` in `lib/types/install.d.ts` with optional `readonly connectTimeout?: number` and `readonly keepAliveTimeout?: number`.
- Replaced `h2Options(options)` with `dispatcherOptions(options = {})`. `allowH2` is spread only when explicitly provided (`options.allowH2 !== void 0`), never as `allowH2: undefined`, so `createPolicyDispatcher`'s factory spread does not overwrite `Dispatcher1Wrapper`'s per-dispatch `allowH2: false`.
- Removed the early no-op return from `installGlobalProxy` when `policy.source === "none"` so both direct and proxied runtimes install the bundled `undici` 8 dispatcher with the 30s defaults while preserving the existing `nodejs/undici#5360` fix.

## Sibling Path Audit

- Updated inside `app/patches/dsh-http-proxy@0.3.0-rc.4.patch`:
  - `createPolicyDispatcher`: outer `Agent`, proxied `ProxyAgent`, and bypassed `Pool`.
  - `installGlobalProxy`: direct `policy.source === "none"` `undici.Agent`.
  - `createRouteDispatcher`: direct `policy.source === "none"` `Agent` (proxied branch delegates to `createPolicyDispatcher`).
- Verified zero other `undici` imports or dispatcher constructors in `app/dsh-desktop-next/`, `app/dsh-community-market/`, `plugins/plugins/`, or `plugins/packages/`.
- Left `app/deepseek-harness/` unmodified (pinned upstream submodule).

## 免调研声明

本改动仅调整既有 Yarn 补丁 `app/patches/dsh-http-proxy@0.3.0-rc.4.patch` 中 `undici` 的默认 `connectTimeout` 与 `keepAliveTimeout` 数值并补充向后兼容的可选覆盖字段，不新增或替换运行时依赖、不改动跨包协议或安全边界，也不修改上游子模块。因此跳过外部开源对标调研，沿用既有补丁维护机制与 `system-proxy-egress.spec.ts` 端到端真实 socket 验证路径。

## 回归验证

### 默认 connectTimeout 提升至 30s 并支持显式覆盖

- 输入范围：本地 HTTP `CONNECT` 代理在返回 `200 Connection Established` 后挂起 TLS 握手（永久挂起配合 `connectTimeout: 150`，以及挂起 `10_600ms` 后断开配合未传选项的默认路径），覆盖 `installProxyFromEnvironment` 与 `createRouteDispatcher`。
- 性质：显式 `connectTimeout: 150` 在 `2_000ms` 内以 `UND_ERR_CONNECT_TIMEOUT`（消息含 `timeout: 150ms`）失败；未传选项的默认路径等待超过 `10_200ms` 且不因旧 `10_000ms` 建连超时触发 `UND_ERR_CONNECT_TIMEOUT`。
- 属性用例：`app/dsh-desktop-next/tests/shared/system-proxy-egress.spec.ts`
- 撤回后失败：仅将 `node_modules/@deepseek-ai/dsh-http-proxy/lib/index.js` 中的 `DEFAULT_CONNECT_TIMEOUT_MS` 退回 `10_000` 后运行 `corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts`（Node `v24.22.3`），退出码 `1`，用例 `waits past undici's 10s connectTimeout default on proxied TLS handshakes` 报 `AssertionError: expected 'UND_ERR_CONNECT_TIMEOUT' not to be 'UND_ERR_CONNECT_TIMEOUT'`。
- 恢复后通过：逐字节恢复 `DEFAULT_CONNECT_TIMEOUT_MS = 30_000`（SHA256 `c0aa410d8c568f010b87fa68bcd113d8ca92fd5b9d6b072ec06459306d70b8c7`）后运行同一命令与输入，全部 13 条用例通过（`corepack yarn check` 复跑亦通过），退出码 `0`。

### 默认 keepAliveTimeout 提升至 30s 并支持显式覆盖

- 输入范围：省略 `Keep-Alive` 响应头的本地 `net.createServer`（直连）与 `tls.createServer` + HTTP `CONNECT` 代理（HTTPS 隧道），覆盖未传选项的默认路径（两次请求间隔 `4_600ms`）及显式 `keepAliveTimeout: 150`（间隔 `350ms`），以及 `createRouteDispatcher` 直连覆盖路径；同时断言响应头 `keep-alive` 为 `null`。
- 性质：默认路径在超过旧 `4_000ms` 默认回收窗口的 `4_600ms` 空窗后仍复用同一条 TCP/TLS 连接（连接计数为 `1`）；显式 `keepAliveTimeout: 150` 在 `350ms` 后重建连接（连接计数为 `2`）。
- 属性用例：`app/dsh-desktop-next/tests/shared/system-proxy-egress.spec.ts`
- 撤回后失败：仅将 `node_modules/@deepseek-ai/dsh-http-proxy/lib/index.js` 中的 `DEFAULT_KEEP_ALIVE_TIMEOUT_MS` 退回 `4_000` 后运行 `corepack yarn workspace dsh-desktop-next vitest run tests/shared/system-proxy-egress.spec.ts`（Node `v24.22.3`），退出码 `1`：`keeps proxied HTTPS connections alive beyond undici's 4s default` 与 `keeps direct HTTP connections alive beyond undici's 4s default` 均报 `AssertionError: expected 2 to be 1`。
- 恢复后通过：逐字节恢复 `DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 30_000`（SHA256 `c0aa410d8c568f010b87fa68bcd113d8ca92fd5b9d6b072ec06459306d70b8c7`）后运行同一命令与输入，全部 13 条用例通过（`corepack yarn check` 复跑亦通过），退出码 `0`。
