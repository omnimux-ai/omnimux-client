# 修复浏览器插件一键授权链路（跨站 `403 forbidden` 与桌面端未登录浏览器 `401`）

关联工单：[#1446](https://github.com/omnimux-ai/omnimux-client/issues/1446)

## 假设

1. 浏览器扩展通过 `chrome.tabs.create({ url: approveUrl })` 或宿主浏览器跨站启动行为打开本机配对页时，当请求指向 `auth: 'required'` 的 `/ext/pair`，只要导航携带 `Sec-Fetch-Site: cross-site` / `same-site` 或非 HTTP(S) `Origin`，`dsh-client-connection` 会在认证前直接返回 `403 forbidden`。
2. 即使绕过来源拦截，`/ext/pair` 依赖 `SameSite=Strict` 会话 Cookie；纯桌面端用户若未在外部浏览器登录本机 Web 页面，访问 `/ext/pair` 仍会停留在裸 `401 unauthorized`，无法完成授权。
3. 通过新增只读、零密钥、仅限回环顶层文档导航的 `GET /ext/pair/start`（`auth: 'anonymous'`）作为统一入口跳板，并在桌面端宿主页面 `shell.overlay` 挂载轮询 `/ext/pair/pending`（`auth: 'required'`）的审批悬浮卡，同时保持 `/ext/pair`、`/ext/pair/approve`、`/ext/pair/cancel`、`/ext/bridge-status` 与 `/ext/pair/pending` 全部严格 `auth: 'required'` 且保留 `NextWebServer.permits` 桌面访问开关，即可在不降级 Issue #366 安全边界的前提下打通桌面端与已登录浏览器的双路径一键授权。
4. DSH `0.4.0-rc.1` 在跨插件作用域调用 `conn.admit(req)` 时会因 Cordis 代理未注入 `connection:authentication` 而抛错；`src/index.ts` 的 `authorizeHost` 优先调用公开事件契约 `ctx.bail(ctx.webServer, 'webserver/authorize', ..., 'required')` 并回退旧版 `conn.requestRejection(req)`（缺失或抛错仍记录非敏感告警并 fail-closed 返回 `503`），才能让匿名路由 `/ext/pair/start` 正确区分已登录与未登录状态。

## 证伪方式

1. 挂接真实 `@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-client-connection`、`connection.authentication.register` 与 `BridgeBrowser`，验证：
   - 跨站/同站顶层导航（`Sec-Fetch-Mode: navigate` + `Sec-Fetch-Dest: document`）访问 `/ext/pair/start?request=<id>` 返回 `200` 同源跳板页且零 `csrfToken`；若仍返回 `403` 或泄露 `csrfToken`，即证伪假设。
   - 跨站非导航 `fetch`/iframe、外部网页 `Origin`、`Origin: null`、DNS 重绑定 `Host` 与非回环 IP 访问 `/ext/pair/start` 必须返回 `403`；若任一放行即证伪。
   - 已登录浏览器经 `/ext/pair/start?request=<id>&hop=1` 返回 `303` 到达 `/ext/pair?request=<id>` 并完成 CSRF 审批；未登录浏览器返回 `200` 桌面核码指引页（无 `csrfToken`、无 `#approve`/`#cancel`）。
   - `/ext/pair/pending` 在未登录（`401`）、外站/扩展 `Origin`（`403`）、`cross-site`/`same-site`（`403`）与无认证服务（`503`）下全部拒绝；已登录同源 Host 可读取并完成一次审批，审批后立即变为 `{ pending: null }`。
2. 撤回核心修复（分别撤回 `extension-origin-auth.ts` 的 `/ext/pair/start` 放行与 `approveUrl` 切换，以及撤回 `pendingRoute` 和 `PairingApprovalOverlay`）重跑新增测试，确认业务断言真实失败；恢复后重跑全绿。
3. 使用真实已构建扩展 `extension/dist` 与真实无头 Chromium 跑端到端配对测试（纯桌面未登录浏览器 + 跨站已登录导航双场景），确认实际完成 WebSocket 连接、保存令牌并关闭授权标签页。
4. 同步到本机 Dev 环境后实测 `127.0.0.1:45120` 对应路由状态码与响应体。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：在不降级 Issue #366 配对鉴权/CSRF/防点击劫持不变量与 `NextWebServer.permits` 桌面端「浏览器访问」开关的前提下，消除 `omnimux-browser` 一键授权的跨站 `403 forbidden` 与纯桌面端未登录 `401 unauthorized` 阻断；可量化验收指标为：真实宿主跨站顶层导航放行率 100%、非法跨站/非导航/DNS 重绑定拦截率 100%、桌面端内建审批与已登录浏览器双路径 E2E 全部通过。

### 对标 1：deepseek-ai/deepseek-harness（`remote-connection` 设备配对与宿主浮层）

- 来源：deepseek-ai/deepseek-harness（本仓只读子模块 `app/deepseek-harness`）
- 固定版本：`dsh-v0.4.0-rc.1`（`a27af8b272`）
- 证据引用：`app/deepseek-harness/packages/client/remote-connection/src/pairing-routes.ts#L34-L140`、`app/deepseek-harness/packages/client/remote-connection/src/pairing-requests.ts#L69-L170`、`app/deepseek-harness/packages/client/remote-connection/src/client/index.ts#L165-L176`、`app/deepseek-harness/packages/client/remote-connection/src/client/PairingRequests.tsx#L28-L100`、`app/deepseek-harness/packages/host/authentication-token/src/browser-auth.ts#L250-L256`
- 证据等级：source-read
- 许可证核验：MIT；仅参考架构与交互模式，未复制代码或视觉资产。
- 借鉴点：将匿名握手入口与宿主鉴权审批入口解耦；通过 `shell.overlay` 在已鉴权宿主界面承接待审批提示与状态反馈；保留 `SameSite=Strict` 会话 Cookie 不放宽。
- 不采用及原因：不采用 `webserver/request` 提前截获请求，因为会绕过 `dsh-desktop-next` 的 `NextWebServer.permits` 桌面访问开关；不直接复用 `remote-connection` 配对链路，因为其客户端在 `dshDesktop` 环境下显式跳过挂载且强耦合 `deviceHub` 完整目录。
- 反面样本或已知限制：`remote-connection/src/client/index.ts` 在桌面壳环境提前 `return`，导致桌面端本身无法通过它展示或审批配对请求，需要插件自带轻量 `shell.overlay` 审批卡。

### 对标 2：omdsh-dev/dsh-browser 本仓基线与 RFC 8628（OAuth 2.0 Device Authorization Grant）

- 来源：omdsh-dev/dsh-browser（本仓既有 `plugins/plugins/omnimux-browser` 基线）与 IETF RFC 8628
- 固定版本：本仓提交 `29fc2c34e` / `bed1d2076` 与 RFC 8628（Published August 2019）
- 证据引用：`plugins/plugins/omnimux-browser/src/pairing-routes.ts#L140-L335`、`plugins/plugins/omnimux-browser/src/extension-origin-auth.ts#L22-L136`、https://datatracker.ietf.org/doc/html/rfc8628#section-3.3
- 证据等级：source-read
- 许可证核验：MIT / IETF RFC；原创实现新增跳板路由与宿主悬浮卡。
- 借鉴点：沿用 RFC 8628 §3.3 的设备授权分离原则——申请方持随机请求标识轮询，用户在可信已鉴权终端（此处为 OmniMux 桌面端或已登录浏览器同源页面）核对短码后确认，令牌单次下发即消费。
- 不采用及原因：不采用上游早期将 `/ext/pair` 与 `/ext/pair/approve` 设为匿名放行的做法，因为会重开 Issue #366 的本机跨站/未鉴权提权风险；也不采用让用户手动粘贴 64 位桥接令牌作为默认流程。
- 反面样本或已知限制：Issue #366 将 `/ext/pair*` 改为 `auth: 'required'` 后，既有 E2E 用 `authorizeHost: () => undefined` 的裸 `http.createServer` 绕过了真实的 `WebServer` 与 `HostConnectionService`，导致跨站导航 `403` 与桌面端未登录 `401` 长期未被测试暴露。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在 `/ext/pair` 放宽 `cross-site`） | 改动面最小 | 仍受 `SameSite=Strict` 剥离 Cookie 影响且未解决纯桌面端浏览器未登录 `401`，还扩大含 CSRF 页面的暴露面 | 外部浏览器首次从跨站导航打开时无 Cookie 直接 `401`；纯桌面用户无外部浏览器会话仍无法授权 | 放弃 |
| 方案 B（回退 `/ext/pair*` 为 `anonymous`） | 跳过浏览器登录态 | 直接重开 Issue #366 本机未鉴权授权风险，违反安全契约 | 恶意本机进程或未认证访问者可直接读取 CSRF Token 并授权接管扩展桥接 | 放弃 |
| 方案 C（推荐方案：无密钥 `/ext/pair/start` 同源跳板 + 桌面端 `shell.overlay` 审批 + `/ext/pair/pending`） | 完整保留全部 `auth: 'required'` 与桌面开关；同时覆盖跨站已登录导航与纯桌面未登录浏览器双场景；旧扩展读取 `approveUrl` 即刻受益 | 新增 1 条只读匿名路由、1 条鉴权只读路由和 1 个轻量宿主浮层组件 | 若桌面端关闭「浏览器访问」，`/ext/pair/start` 与 `/ext/pair/request` 均会被 `NextWebServer` 拒绝（属预期安全门禁，扩展侧补齐引导提示） | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实 Chromium 打开 `/ext/pair/start` 仍返回 `403`/`401`，或恶意跨站/非导航/DNS 重绑定请求能穿过 `/ext/pair/start` 或 `/ext/pair/pending`，或 `OmniMux Dev` 实际运行中 `shell.overlay` 未渲染审批卡，即说明当前方案失效需回退重议。
- 最小实验：先在工作树完成 `pairing-start-and-overlay.spec.ts` 与 `pairing-real-host.e2e.spec.ts`，以真实 `WebServer` + `HostConnectionService` + `extension/dist` 跑通双路径并完成撤回证伪。
- 原创与许可证声明：全部新增代码为原创实现，未复制第三方代码或视觉资产；延续 `omnimux-browser` 既有 MIT 声明与全仓 AGPL-3.0 协议。

## 回归验证

### 跨站导航进入授权页返回 403 与纯桌面端未登录返回 401

- 输入范围：挂接真实 `@deepseek-ai/dsh-host-webserver` 与 `@deepseek-ai/dsh-client-connection`，覆盖 `Sec-Fetch-Site` 为 `cross-site`、`same-site`、`same-origin`、`none` 与缺失，交叉 `Sec-Fetch-Mode: navigate`/`cors`、`Sec-Fetch-Dest: document`/`iframe`/`empty`、有无 `chrome-extension://` 或外站/`null` `Origin`、DNS 重绑定 `Host`、非回环 IP 及已登录/未登录宿主会话状态。
- 性质：跨站与同站顶层文档导航经 `/ext/pair/start` 返回 `200` 零密钥同源跳板页且严格转义防开放重定向；非导航/iframe/外站/DNS 重绑定/非回环一律返回 `403`；已登录经 `hop=1` `303` 至 `/ext/pair`，未登录返回 `200` 桌面核码指引页（无 `csrfToken`、无审批按钮），直接访问 `/ext/pair` 仍返回 `401`。
- 属性用例：`plugins/plugins/omnimux-browser/tests/pairing-start-and-overlay.spec.ts`
- 撤回后失败：撤回 `src/extension-origin-auth.ts` 的 `/ext/pair/start` 放行后运行 `npx vitest run tests/pairing-start-and-overlay.spec.ts -t "points approveUrl"`，退出码 `1`，业务断言失败：`AssertionError: expected 403 to be 200 // Object.is equality`。
- 恢复后通过：恢复后同一命令退出码 `0`（`1 passed | 5 skipped`）；全量运行 `pairing-start-and-overlay.spec.ts` 与 `tests/e2e/pairing-real-host.e2e.spec.ts` 均全绿通过（真实宿主双场景 E2E `2 passed`）。

### 桌面端审批浮层与 `/ext/pair/pending` 鉴权轮询

- 输入范围：挂接真实 `WebServer` 与 `ClientConnection`，覆盖未登录、扩展 `Origin`、外站 `Origin`、`cross-site`/`same-site` 与已登录同源调用 `/ext/pair/pending`；在 JSDOM 中挂载真实 `src/client.js` 注册的 `shell.overlay`（`PairingApprovalOverlay`），覆盖轮询、首次 `500` 失败恢复重试、CSRF 提交与卸载清理。
- 性质：`/ext/pair/pending` 严格执行 `auth: 'required'`、回环同源与零 CORS，审批后立即返回 `{ pending: null }`；`PairingApprovalOverlay` 位于 `settings.general.item` 之前，失败时恢复双按钮供重试，成功携带 `same-origin` 与绑定 `csrfToken`，样式零裸 Hex、零 `backdrop-filter`、零中点。
- 属性用例：`plugins/plugins/omnimux-browser/tests/pairing-start-and-overlay.spec.ts`
- 撤回后失败：将 `src/pairing-routes.ts` 的 `pendingRoute` 返回改为 `pending: null` 后运行 `npx vitest run tests/pairing-start-and-overlay.spec.ts -t "enforces fail-closed auth"`，退出码 `1`，业务断言失败：`AssertionError: expected null not to be null`。
- 恢复后通过：恢复后同一命令退出码 `0`（`1 passed | 5 skipped`）；`omnimux-browser` 全部 30 个 Vitest 文件（421/421）与 68/68 Node 测试均通过。

### 桌面端关闭浏览器访问时的扩展错误提示

- 输入范围：`POST /ext/pair/request` 返回 HTTP `403` 且响应体为 `Browser access is disabled`。
- 性质：扩展返回面向用户的可操作指引文案（提示在桌面端「设置 > 远程访问」开启「浏览器访问」后重试），不误报为“连不上本机实例”。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/pairing-browser-access-disabled.spec.ts`
- 撤回后失败：禁用 `extension/src/background/pairing.ts` 中的 `response.status === 403` 分支后运行 `corepack pnpm --dir extension exec vitest run tests/pairing-browser-access-disabled.spec.ts`，退出码 `1`，业务断言失败：`AssertionError: expected 'Cannot reach the local instance on po…' to match /Browser access is disabled|浏览器访问/u`。
- 恢复后通过：恢复后同一命令退出码 `0`（`1 passed`）；扩展全部 194 个测试文件（1966 passed, 1 expected fail）均通过。
