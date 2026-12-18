# Spec: 修复 `omnimux-social` 本地 iOS 设备 CoreDevice 隧道、WDA 端口自动发现与投屏弹窗缺陷

## 一、背景与根因

用户通过「社媒运营 -> 本地 iOS 设备」接入 iOS 物理设备并使用投屏控制时，即使真机 WebDriverAgent (WDA) 已运行，仍频繁卡在「画面服务未就绪（设备已连接，但 WebDriverAgent 未就绪）」且投屏弹窗存在界面裁切、按钮崩溃及回退命令失败问题。经代码核查与实测确认 6 项根因：

1. **CoreDevice `*.coredevice.local` IPv6 ULA 隧道解析与 URL 括注缺失**：`xcrun devicectl` 对 iOS 17+ 设备返回 `*.coredevice.local` 与 RFC 4193 IPv6 ULA `tunnelIPAddress`（如 `fd...::1`），但 `ios-discovery.js` 中 `resolvePrivateLanHost` 仅查 IPv4（`family: 4`），导致无 IPv4 记录时直接报错或被本机 TUN 代理 Fake-IP（`198.18.0.0/15`）阻断；`parseDevicectlDevicesPayload` 未提取 `tunnelIPAddress`，且 `ios-wda-client.js` 未给 IPv6 主机拼装方括号（`http://[fd...]:port`）。
2. **WDA 端口固定 `8100` 无探测**：`ios-driver.js` `getHealth()` 仅请求已登记 `wdaPort`（默认 `8100`），当真机 WDA 运行在常见备用端口（`8101` / `8200`）时无法自动发现与持久化。
3. **`devicectl` 回退参数错误**：`captureWithDevicectl` 缺少 `--destination` 标志；`pasteboard` 回退调用了不存在的 `devicectl device pasteboard set --text=...`，应改用 `devicectl device pasteboard copy --device <target> --file <tmpPath>`。
4. **WDA `/wda/screen` 嵌套 `screenSize` 解析错位**：`getScreenInfo()` 与 `DeviceScreenModal` 仅读取顶层 `width` / `height`，漏掉了真实 WDA 返回的 `screenSize: { width, height }`。
5. **`DeviceScreenModal` 点击「打开 App」崩溃**：`handleLaunchApp` 引用了未定义变量 `setActiveApp(res.bundleId)`，触发 `ReferenceError`。
6. **`DeviceScreenModal` 弹窗高度溢出与输入行挤压**：`ModalDialog size="lg"` 正文上限 `480px`，原 `280px` 宽 + `9/19.5` 手机框高度达 `606px` 导致底部被裁切，且左列占宽过大挤压右侧输入控件。

## 二、修改方案

- **`plugins/plugins/omnimux-social/src/devices/ios-discovery.js`**：新增严格 8 组 IPv6 解析器与 `isAllowedCoreDeviceIpv6Ula`（仅放行 RFC 4193 `fc00::/7`，拒绝 `::1`、`fe80::/10`、公网 `2000::/3`、IPv4 嵌入与 zone id）；导出 `formatUrlHost`；`resolvePrivateLanHost` 对 `*.coredevice.local` 优先查询 `family: 6` 再回退 `family: 4` 并对全部返回 IP 执行 fail-closed 检验；`parseDevicectlDevicesPayload` 提取合法 `tunnelIpAddress` 并合并 `localHostnames`。
- **`plugins/plugins/omnimux-social/src/devices/ios-wda-client.js`**：`resolveEndpoints` 使用 `formatUrlHost`；导出 `isLikelyWdaStatus` 严格识别真实 WDA 状态响应；`getScreenInfo` 兼容 `screenSize: { width, height }`。
- **`plugins/plugins/omnimux-social/src/devices/ios-driver.js` & `store.js`**：`getHealth` 在主端口失败时对本设备常见 WDA 端口 `[8100, 8101, 8200]`（及 DNS 解析失败时的同设备 `tunnelIpAddress`）执行 `isLikelyWdaStatus` 校验的并发探测，命中后同步更新并持久化 `wdaPort` / `deviceWdaPort` / `host`；修复 `devicectl` 截图 `--destination` 与临时文件 `pasteboard copy --file` 回退。
- **`plugins/plugins/omnimux-social/src/client/DeviceScreenModal.jsx`、`styles.js`、`locales.js` & `ui-demo/social-ios-device-demo.html`**：移除 `setActiveApp` 崩溃调用；兼容 `screenSize`；添加首屏加载中 `onError` 竞态防抖；调整投屏框高度为 `min(46vh, 396px)` 且左列收敛至 `minmax(188px, 212px)`，保障完整可见与右列输入不截断。

## 三、假设与证伪方式

- **假设**：放行 RFC 4193 IPv6 ULA 隧道并按 `*.coredevice.local` 优先查 IPv6、结合真实 `/status` 特征探测 `[8100, 8101, 8200]` 端口及修复 `devicectl` 回退参数与弹窗尺寸后，可在保持严格 SSRF 边界的前提下打通本地 iOS 设备连接、投屏与控制全链路。
- **证伪方式**：在单元、UI 与 E2E 测试中分别验证非 ULA IPv6/Fake-IP 拒绝、IPv6 ULA URL 拼装、非 WDA HTTP 200 误判拒识、备用端口自动发现与持久化、`devicectl` 参数与临时文件清理、`Open App` 无异常及 `screenSize` 坐标等比映射，并对核心修复执行撤回失败验证。

## 回归验证

### Fix 1：CoreDevice `*.coredevice.local` IPv6 ULA 隧道解析与 SSRF 边界

- 输入范围：`*.coredevice.local` 主机名在 A 记录返回 TUN Fake-IP（`198.18.0.10`）且 AAAA 返回 RFC 4193 ULA（`fd00:1234:5678::1`）的解析场景，以及公网 IPv6（`2001:4860:4860::8888`）、链路本地（`fe80::1`）、环回（`::1`）、区域标识与内嵌 IPv4 地址等非法样本。
- 性质：`resolvePrivateLanHost` 对 `*.coredevice.local` 必须优先解析 `family: 6` 且仅放行 RFC 4193 `fc00::/7` IPv6 ULA 与私有 IPv4，任何非法地址必须 fail-closed 抛出 `invalid-input`。
- 属性用例：`plugins/plugins/omnimux-social/src/devices/ios-discovery.test.js`
- 撤回后失败：在 `ios-discovery.js` 将 `resolvePrivateLanHost` 的 `families` 临时撤回为仅 `[4]` 后运行 `node --test src/devices/ios-discovery.test.js` 失败（`4 pass, 1 fail`，exit 1）：`Error [SocialError]: Resolved IP "198.18.0.10" for "test-iphone.coredevice.local" is outside private LAN ranges (code: 'invalid-input')`。
- 恢复后通过：恢复 `const families = host.endsWith('.coredevice.local') ? [6, 4] : [4, 6]` 后重跑 `node --test src/devices/ios-discovery.test.js` 全部通过（`5 pass, 0 fail`，exit 0）。

### Fix 2：WDA 备用端口自动探测（`8100`/`8101`/`8200`）与非 WDA 服务隔离

- 输入范围：已登记 `wdaPort: 8100` 的 IPv6 CoreDevice 设备，其中 `8100` 拒绝连接、`8200` 返回非 WDA 的普通 HTTP 200 JSON、真实 WDA 运行在 `8101` 并返回嵌套 `screenSize: { width: 430, height: 932 }`。
- 性质：`getHealth` / `connect` 必须拒绝非 WDA 响应并自动探测命中 `8101`、持久化新端口 `wdaPort: 8101`、使用方括号 IPv6 URL 读取 `/wda/screen` 与 MJPEG 流。
- 属性用例：`plugins/plugins/omnimux-social/src/devices/ios-driver.test.js`
- 撤回后失败：在 `ios-driver.js` 临时禁用 `!wdaStatus` 自动端口探测分支后运行 `node --test src/devices/ios-driver.test.js` 失败（`2 pass, 1 fail`，exit 1）：`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: false !== true`（`health.wdaReady` 保持 `false`）。
- 恢复后通过：恢复 `!wdaStatus` 自动探测逻辑后重跑 `node --test src/devices/ios-driver.test.js` 全部通过（`3 pass, 0 fail`，exit 0）。

### Fix 3：`devicectl` 截图 `--destination` 与剪贴板 `pasteboard copy --file` 回退参数

- 输入范围：WDA 暂不可达时调用 `getScreenshot` 与 `performAction({ action: 'pasteboard', text: '--evil-flag' })`。
- 性质：`captureWithDevicectl` 必须携带 `--destination <pngPath>`；`pasteboard` 回退必须将内容写入临时文件并调用 `xcrun devicectl device pasteboard copy --device <target> --file <tmpPath>` 且清理临时目录，严禁将文本作为裸 CLI 参数传递。
- 属性用例：`plugins/plugins/omnimux-social/src/devices/ios-driver.test.js`
- 撤回后失败：在 `ios-driver.js` 将 `captureWithDevicectl` 参数临时撤回为缺少 `--destination` 后运行 `node --test src/devices/ios-driver.test.js` 失败（`2 pass, 1 fail`，exit 1）：`Error [SocialError]: WDA transient error (code: 'wda-unavailable')`（`devicectl` 回退未能生成截图文件导致穿透抛出 WDA 错误）。
- 恢复后通过：恢复 `--destination` 参数后重跑 `node --test src/devices/ios-driver.test.js` 全部通过（`3 pass, 0 fail`，exit 0）。

### Fix 4：`DeviceScreenModal` 移除未定义 `setActiveApp` 崩溃与嵌套 `screenSize` 坐标映射

- 输入范围：`DeviceScreenModal` 在挂载状态下点击「打开 App」（返回 `{ ok: true, bundleId: 'com.zhiliaoapp.musically' }`）以及接收 `{ screenSize: { width: 430, height: 932 } }` 并在 `215x466` 渲染框点击 `(100, 200)`。
- 性质：点击「打开 App」不得抛出 `ReferenceError` 或触发错误通知；点击坐标必须按真实 `430x932` 屏幕尺寸等比映射至 `(200, 400)`。
- 属性用例：`plugins/plugins/omnimux-social/src/client/ios-device-ui.test.js`
- 撤回后失败：在 `DeviceScreenModal.jsx` 临时恢复 `if (res?.bundleId) setActiveApp(res.bundleId)` 后运行 `node --test src/client/ios-device-ui.test.js` 失败（`8 pass, 1 fail`，exit 1）：`AssertionError [ERR_ASSERTION]: clicking Open App must not trigger an error notification: true !== false`。
- 恢复后通过：移除未定义的 `setActiveApp` 调用后重跑 `node --test src/client/ios-device-ui.test.js` 全部通过（`9 pass, 0 fail`，exit 0）。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/devices/device-permission-lease.test.js` :: `enforces single-flight USB tunnels, CLI flag-injection guards, and agent vs ui/publish lease protection in ios-driver`
  - 原断言：`pasteCall.args.some((a) => a.startsWith('--text='))` 与 `assert.equal(pasteCall.args.includes('--text=--evil-flag'), true)`。
  - 必须变更的理由：`xcrun devicectl device pasteboard` 并不支持虚构的 `set --text=...` 子命令；本次修复将其改为真实 Apple CoreDevice CLI 语法 `devicectl device pasteboard copy --device <target> --file <tmpPath>`，把剪贴板文本写入受限 `0o600` 临时文件传参并彻底隔离参数注入。
  - 新期望证据：断言 `pasteCall.args` 包含 `'copy'` 与 `'--file'` 且不包含 `'--evil-flag'`，且 `node --test src/devices/device-permission-lease.test.js` 与 `ios-driver.test.js` 中对临时文件内容与清理的校验全部通过。
