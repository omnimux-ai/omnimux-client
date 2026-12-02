# Issue #555 — `omnimux-browser` 可选 Chrome DevTools 调试工具与断连能力回收（PR 3）

## 目标与范围

本规范覆盖对上游 `v0.1.5`-`v0.1.7` 及待合并 PR `#149` 剩余高权限能力的收敛接入（PR 3，接续 #543 与 #550）：

1. **9 项 Chrome DevTools 模型工具（默认关闭 `devtoolsEnabled: false`）**：
   - `browser_devtools_elements`、`browser_devtools_set_element_style`、`browser_devtools_set_element_attribute`
   - `browser_console_eval`、`browser_console_logs`
   - `browser_devtools_network`、`browser_devtools_list_requests`、`browser_devtools_get_request`、`browser_devtools_request_body`
2. **动态能力注册与断连即时回收（#240 + PR #149）**：
   - 新增扩展到宿主的认证通道内能力刷新帧 `caps.update`；设置页开启或关闭「启用浏览器开发者工具」时原地更新注册工具面（18 <-> 27），不引发侧边栏连接闪断。
   - 当扩展连接关闭或被替换时，`BridgeServer` 通过 `onCapsChange(undefined)` 通知宿主即时注销全部 DevTools 工具（0 项）并清理后台 `'devtools'` 调试器租约。
3. **共享调试会话与纵深防御**：
   - 复用 PR #550 引入的引用计数 `DebuggerBroker`（`'devtools'` 与 `'input'` 共存于同一 CDP 连接）。
   - `devtoolsEnabled === false` 时在后台入口直接返回 `devtools-disabled`，绝不触碰 `chrome.debugger`；即使在 `devtoolsEnabled === true` 且开启「完全控制浏览器」或「永久免确认域名」时，DevTools 工具仍严格受侧栏审批（「仅允许这一次」「本次会话允许开发者工具」「拒绝」）门控；会话信任随开关关闭、侧栏全部关闭、断连或 worker 重启自动失效。
   - 页面派生结果经过 `wrapUntrustedContent` nonce 边界封装；敏感请求头与鉴权网址正文默认输出 `[redacted]`；界面及工具输出严格保持黑白单色、清单 27 项对齐且无任何中点字符。

## 验收与证伪设计

- 服务端单测（`tests/devtools-tools.spec.ts`）：证明无 `devTools: true` 时 0 注册、经 `caps.update` 切换开启/关闭分别触发 9 项注册/注销、断连通过 `onCapsChange(undefined)` 即时注销。
- 扩展单测（`extension/tests/devtools-controller.spec.ts`、`extension/tests/devtools-policy.spec.ts`）：证明 `'input'` 与 `'devtools'` 共享 `DebuggerBroker`、敏感头/鉴权正文脱敏、禁止写入 `srcdoc`/`on*`/`src`/`href`、任意 DevTools 工具永不命中持久化域名白名单且不包含中点字符。
- 实机无头 Chromium 端到端测试：验证默认 18 项且调用返回 `devtools-disabled` -> 设置切换开关（亮色 400px / 暗色 320px 无溢出无中点）后无断连升至 27 项 -> 开启「完全控制」下调用 `browser_console_eval` 仍弹出无域名豁免的审批框并成功执行页面脚本与元素/网络检查 -> 关开关回落至 18 项 -> 断开连接回收至 0 项。
