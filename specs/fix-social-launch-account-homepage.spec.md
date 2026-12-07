# fix(omnimux-social): 打开窗口默认跳转对应平台账号主页

## 背景与根因

- 账号矩阵点击“打开窗口”（`manageAccount({ action: 'launch_browser' })`）与运行环境启动容器（`manageRuntime({ action: 'launch_profile' })`）此前仅调用 `driver.launchProfile({ id })`，未传入初始网址且未调用 `driver.openUrl` 导航，导致新开窗口停留在空白页。
- 同步排查兄弟路径后，确认 `start_login` 与发布或采集流程均显式调用 `driver.openUrl`；除 `launch_browser` 外，仅 `manageRuntime({ action: 'launch_profile' })` 在启动已绑定账号且无自定义 `start_urls` 的容器时存在同类缺口，已一并修复。

## 方案摘要

1. 新增 [`profile-url.js`](../plugins/plugins/omnimux-social/src/accounts/profile-url.js) 集中维护 10 平台默认主页映射（`PLATFORM_HOME_URLS`）、账号主页地址解析（`resolveAccountProfileUrl`，自动过滤占位 handle、邮箱、非法路径字符并支持可用 UID 拼装）与显式网址安全校验（`validateNavigationUrl`，仅允许 `http:` / `https:`）。
2. [`dispatcher.js`](../plugins/plugins/omnimux-social/src/dispatcher.js) 新增 `launchInteractiveWindow` 辅助方法，`launch_browser` 与已绑定非归档账号且无自定义 `start_urls` 的 `launch_profile` 默认通过非阻塞 `driver.openUrl({ background: false, waitUntilLoad: false, reuseIfRunning: true })` 跳转账号主页，并在复用已运行容器时调用 `driver.focusProfile` 将窗口前置；缺少 `openUrl` 的最小 mock 驱动回退传参至 `driver.launchProfile`。
3. [`index.js`](../plugins/plugins/omnimux-social/src/index.js) 与[工具契约清单](../plugins/docs/contracts/plugin-agent-tools-inventory.md)补充 `launch_browser` / `launch_profile` 可选 `url` 契约说明。

## 回归验证

### 打开窗口未跳转账号主页

- 输入范围：10 个支持平台（`tiktok`、`x`、`youtube`、`instagram`、`facebook`、`douyin`、`xhs`、`kuaishou`、`wechat-channels`、`bilibili`）及别名，结合 `fast-check` 生成的有效用户名（seed 737）、占位用户名或非法路径字符（seed 738）、`platformUid`、显式 `http(s)` 与危险协议 URL，以及通过 `SocialDispatcher` / HTTP 路由发起 `launch_browser` 与 `launch_profile`。
- 性质：所有合法账号输入均解析为安全且可到达的 `https://` 平台主页并过滤占位符与路径注入，`launch_browser` 及无自定义 `start_urls` 的已绑定 `launch_profile` 通过 `driver.openUrl` 打开对应主页并支持显式合法 `url` 覆盖，复用容器时触发 `focusProfile`，自定义 `start_urls` 与未绑定独立容器保持原有 `launchProfile` 行为。
- 属性用例：`plugins/plugins/omnimux-social/src/accounts/profile-url.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-social/src/accounts/profile-url.test.js` 仅将 `dispatcher.js` 撤回至 `origin/main` 基线，2 条用例中 1 通过 / 1 失败（退出码 1），`POST /omnimux/social/accounts/:id/launch` 响应 `url` 为 `undefined`（期望 `https://www.tiktok.com/@demo_creator`）。
- 恢复后通过：恢复 `dispatcher.js` 后同一命令重新执行，2/2 全部通过（退出码 0）。
