# 浏览器助手悬浮球按站点克制显示、快捷隐藏与侧边栏快捷键

关联 Issue：#1861

## 背景

浏览器助手（`omnimux-browser` 扩展）当前在 `http://*/*` 和 `https://*/*` 所有网页右下角常驻 55×55 悬浮球。媒体悬停采集栏与 TikTok 场景按钮已经限制在支持的社媒站点内，但悬浮球依然覆盖普通文档、后台管理系统、电商和办公页面，容易遮挡客服入口、表单提交、翻页与播放器控件；同时设置页仅提供全网布尔开关，全屏观看视频时悬浮球也不隐身，且缺少一键呼出原生侧边栏的全局快捷键。

本次改造在不破坏页面上下文感知、表单回填与图片悬停「加入对话」底层通道的前提下，收敛默认打扰面，提供按页/按站快捷隐藏与全屏自动隐身，并补齐 Chrome/Firefox 原生侧边栏快捷键。

## 假设

1. **默认显示范围收口至 X 与 TikTok**：`extension/src/content/surfaces/registry.ts` 是 `brand-fab` 默认准入的单一真源，仅 `twitter`（`x.com` / `twitter.com` 及其子域）和 `tiktok`（`tiktok.com` 及其子域）默认允许显示悬浮球；`zhihu`、`wechat`、`generic` 及未登记站点默认返回空表面列表 `{ kinds: [] }`。
2. **隐藏悬浮球不断开底层通道**：无论当前站点是否展示悬浮球，内容脚本依然挂载零尺寸宿主 `#omnimux-companion-root`、懒加载 `about:blank` 工作台 iframe、`__dshBrowserWorkstation` 句柄、SPA 上下文感知及 `runtimeMessageListener`（`EXTRACT_PAGE_CONTEXT`、`GET_PAGE_CONTEXT`、`FILL_HOST_DOM`、`FILL_STRUCTURED_DRAFT`）。
3. **三档模式与旧开关无缝迁移**：引入 `omnimux_fab_visibility_mode`（`supported` | `all` | `off`，默认 `supported`）与 `omnimux_fab_hidden_hosts`（归一化主机名数组，上限 200）。读取时若新键缺失且旧键 `omnimux_fab_enabled` 为 `false` 或 `'false'`，映射为 `off`，绝不重新打开用户已关闭的悬浮球；写入新模式时同步写入 `omnimux_fab_enabled: mode !== 'off'` 维持兼容。
4. **快捷隐藏与全屏隐身**：悬停或聚焦悬浮球时在右上角渐显不透明 `×` 按钮，点击 `×` 或右键悬浮球弹出不透明轻菜单（零 `backdrop-filter`，避免 L2 浮层透底），提供「本次隐藏」（仅当前页内存态，刷新恢复）与「在此网站隐藏」（只写 `chrome.storage.local`，禁止污染宿主网页 `localStorage`，并跨标签页实时收敛）。页面处于全屏态（`fullscreenchange` / `webkitfullscreenchange`）时自动隐藏悬浮球并关闭轻菜单，退出全屏按规则恢复。
5. **全局快捷键走浏览器原生 Commands API**：Chrome `manifest.json` 声明 `commands._execute_action`（`Alt+Shift+O`，macOS 同为 `Alt+Shift+O`），配合既有 `openPanelOnActionClick: true` 开关侧边栏，不新增权限；Firefox `manifest.firefox.json` 声明 `commands._execute_sidebar_action`（`Alt+Shift+O`）。设置页通过 `chrome.commands.getAll()` 读取真实绑定值（未设置时诚实显示「未设置」，窗口聚焦时自动刷新），Chrome 提供「修改」入口打开 `chrome://extensions/shortcuts`。

## 证伪方式

1. 在普通站点（如 `example.com`、`zhihu.com`、`mp.weixin.qq.com` 或 `localhost`）默认配置下，如果 `#omnimux-fab-btn` 的计算样式不是 `display: none`，或通过 `notx.com` / `nottiktok.com` 绕过了点边界主机匹配，则默认白名单假设失败。
2. 在普通站点默认隐藏悬浮球后，如果 `GET_PAGE_CONTEXT`、`FILL_HOST_DOM` 或 `__dshBrowserWorkstation.openWithMedia` 失效，则底层通道保活假设失败。
3. 如果 `chrome.storage.local` 仅存在旧值 `{ omnimux_fab_enabled: false }` 且新键缺失时，读取模式不是 `'off'` 或 X/TikTok 上悬浮球重新可见，则兼容迁移假设失败。
4. 如果页面进入全屏后悬浮球或轻菜单仍可见，或点击「在此网站隐藏」写入了宿主网页 `window.localStorage`，或轻菜单样式包含 `backdrop-filter` / UI 文案包含中点 `\u00b7`，则隐私隔离、视觉门禁或无干扰假设失败。
5. 如果 Chrome `manifest.json` 缺少 `commands._execute_action`、Firefox `manifest.firefox.json` 缺少 `commands._execute_sidebar_action`、三语 `messages.json` 缺少 `commandOpenPanel`，或设置页未通过 `chrome.commands.getAll()` 诚实呈现空绑定状态，则快捷键假设失败。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅调整 `omnimux-browser` 扩展的悬浮球默认显示范围、三档设置、页内快捷隐藏菜单、全屏隐身与原生侧边栏快捷键；不改后端桥接协议、不新增运行时依赖、不扩大扩展权限。

### 对标 1：仓内媒体悬浮条白名单与页面表面注册表

- 来源：`plugins/plugins/omnimux-browser/extension/src/content/media-hover/classifier.ts` 与 `plugins/plugins/omnimux-browser/extension/src/content/surfaces/registry.ts`
- 固定版本：`0969a0c194f5613631866298a8156ba9ad333ee5`
- 证据引用：`plugins/plugins/omnimux-browser/extension/src/content/surfaces/registry.ts:1`（`surfaceAllowanceFor`、`BRAND_ONLY_PLATFORMS`）与 `plugins/plugins/omnimux-browser/extension/src/content/media-hover/classifier.ts:318`（`SOCIAL_PLATFORM_HOSTS` 点边界匹配）
- 证据等级：source-read
- 借鉴点：复用既有 `platformForHost`（点边界匹配）与 `surfaces/registry.ts` 作为表面准入单一真源，避免在 `fab-companion.ts` 中维护第二套硬编码域名列表；复用 `media-hover` 的 `chrome.storage.local` 跨世界监听和零宿主 `localStorage` 污染契约。
- 不采用及原因：不复用 `SOCIAL_PLATFORM_HOSTS` 的全部 18 个社媒域名作为默认悬浮球白名单，因为用户明确要求默认仅在深度适配站 X 和 TikTok 显示，其他站点保持零打扰。
- 反面样本或已知限制：此前 `BRAND_BASELINE` 对所有未知平台无条件放行 `brand-fab`，直接导致全网网页右下角被遮挡。

### 对标 2：Chrome 与 Firefox MV3 Commands API

- 来源：`https://developer.chrome.com/docs/extensions/reference/api/commands` 与 `https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/commands`
- 固定版本：`2027-01-02`
- 证据引用：`https://developer.chrome.com/docs/extensions/reference/api/commands`（保留命令 `_execute_action` 配合 `sidePanel.setPanelBehavior` 触发工具栏动作）与 `https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/commands`（保留命令 `_execute_sidebar_action` 触发侧边栏）
- 证据等级：official-doc
- 借鉴点：使用浏览器内置保留命令免去 `commands.onCommand` 额外监听与额外权限申请，允许用户在浏览器原生快捷键设置页自由改键与去冲突，并通过 `chrome.commands.getAll()` 如实反映实际绑定键。
- 不采用及原因：不在内容脚本中自行监听 `window.keydown` 实现全局快捷键，因为会被宿主页面拦截、在 `chrome://` 或新标签页失效，也容易与网页自身快捷键冲突。
- 反面样本或已知限制：若建议按键与其他扩展或系统快捷键冲突，浏览器可能留空绑定，因此设置页必须读取实际返回值并在为空时诚实展示「未设置」。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（保持现状，仅保留全网布尔开关） | 零代码改动 | 95% 日常网页仍被悬浮球遮挡，全屏观看视频依然挡屏，单站关闭需要关掉全局 | 文档/后台/电商页面右下角控件被遮挡，用户被迫彻底关闭悬浮球 | 放弃 |
| 方案 B（仅 X/TikTok 默认显示 + 三档模式 + 快捷/全屏隐藏 + 原生快捷键） | 彻底收敛普通网页打扰，保留旧开关兼容与全网底层能力，浏览器原生快捷键零额外权限 | 初次在普通网页使用且未固定扩展图标的用户需要按快捷键或从扩展菜单展开侧栏 | 用户在 X/TikTok 窄屏或新布局下仍可能遇局部遮挡，由「本次隐藏 / 在此网站隐藏」兜底；默认快捷键冲突时在设置页诚实提示并引导修改 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在目标 Chromium 版本上 `commands._execute_action` 配合 `openPanelOnActionClick: true` 无法开合原生侧边栏，或默认隐藏普通站悬浮球后导致任何既有图片悬停采集 / 侧栏读取上下文链路失败，则回退并重新评估对应设计。
- 最小实验：构建未打包扩展并在隔离 Chromium 中依次验证普通站点默认隐藏、X/TikTok 默认显示、`×`/右键菜单隐藏与恢复、全屏隐藏与退出恢复、设置页三档切换与 `chrome.commands.getAll()` 读取。
- 原创与许可证声明：全部改动为本仓原创实现，未复制任何第三方扩展代码或视觉资产。

## 验收

- `ui-demo/browser-fab-visibility-shortcut-demo.html` 在隔离 Chromium 中通过亮/暗双主题与 360px 窄栏交互检查并人工实看截图。
- 隔离 Chromium 加载工作树编译后的 `extension/dist/` 实测通过全部 P0 + P1 场景，结构化报告写入 `docs/evidence/browser-fab-visibility-shortcut-qa.json`（截图仅存 `.workbuddy/evidence/`，不进 Git）。
- `cd plugins/plugins/omnimux-browser/extension && corepack pnpm typecheck && corepack pnpm test && node scripts/build.mjs && node scripts/build.mjs --firefox`
- `corepack pnpm --dir plugins --filter omnimux-browser build:server && corepack pnpm --dir plugins --filter omnimux-browser test`
- `OMNIMUX_REQUIRE_BROWSER_E2E=1 corepack pnpm --dir plugins --filter omnimux-browser exec vitest run --config vitest.e2e.config.ts tests/e2e/fab-visibility.e2e.spec.ts`
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run verify:dsw-tokens`
- `node plugins/scripts/verify-decision-research.mjs . origin/main`
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`
- `corepack pnpm prepush:check`

## 旧标准变更

- `plugins/plugins/omnimux-browser/extension/tests/surface-registry.spec.ts` :: `其他平台只有悬浮球`
  - 新产品标准将悬浮球默认准入收窄为仅深度适配站 X（`twitter`）与 TikTok（`tiktok`），`zhihu`、`wechat`、`generic` 默认返回空表面列表 `{ kinds: [] }`；用例同步断言 `twitter` 为 `['brand-fab']`，其余平台为空。
- `plugins/plugins/omnimux-browser/extension/tests/fab-lazy-load.spec.ts` :: `初始挂载时，浮标正常渲染，但 iframe 窗口地址必须为 about:blank，严禁填入真实插件地址`
  - jsdom 默认主机名为 `localhost`，按新默认范围不可见；用例改为在 `x.com` 主机名下保留全部既有懒加载与可见断言，并补充 `localhost` 默认隐藏且保持 `about:blank` 懒加载的断言。
- `plugins/plugins/omnimux-browser/extension/tests/media-feature-switches.spec.ts` :: `shows the ball by default`
  - jsdom 默认主机名为 `localhost`；用例改为在 `x.com` 上验证默认显示，同时新增普通站默认隐藏与 `all` 模式显示的双向验证。
- `plugins/plugins/omnimux-browser/extension/tests/media-feature-switches.spec.ts` :: `takes the ball off screen when the stored switch is off`
  - 保留旧键 `omnimux_fab_enabled: false` 兼容验证，并将测试主机设为 `x.com` 以确证确实是被旧开关关闭而非默认站点规则隐藏。
- `plugins/plugins/omnimux-browser/extension/tests/media-feature-switches.spec.ts` :: `takes the ball off screen on a storage change and brings it back`
  - 测试主机设为 `x.com`，验证存储切换旧开关或新模式均可实时隐藏并恢复悬浮球。
- `plugins/plugins/omnimux-browser/extension/tests/media-feature-switches.spec.ts` :: `ignores a switch change that belongs to another feature`
  - 测试主机设为 `x.com`，继续验证其他功能开关变更不影响悬浮球显隐。
- `plugins/plugins/omnimux-browser/extension/tests/media-feature-switches.spec.ts` :: `keeps the ball on where the extension offers no switch channel`
  - 测试主机设为 `x.com`，验证无存储通道时支持站仍默认显示悬浮球。
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `titles both cards and labels both switches in the user's language`
  - 悬浮球从布尔「全局悬浮球」开关升级为三档模式（支持网站 / 所有网站 / 始终隐藏）并新增快捷键说明文案，同步更新文案契约断言。
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `renders a floating-ball card bound to the floating-ball switch`
  - 悬浮球设置行从复选框改为 `role="radiogroup"` 三档分段控件并绑定 `updateFabVisibilityMode`，同步更新控件结构与绑定断言。
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `starts both switches from the stored value, which defaults to on`
  - 悬浮球状态改为 `readFabVisibilityModeSync()` 默认 `'supported'`，图片悬浮栏保持原有布尔默认 `true` 断言不变。
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `persists a toggle and tells the active tab about it`
  - 悬浮球写入与通知走 `updateFabVisibilityMode` / `writeFabVisibilityMode` / `notifyFabVisibility`，图片悬浮栏及其他开关仍走 `updateFeatureFlag` / `writeFlag` / `notifyFeatureFlag`。
- `plugins/plugins/omnimux-browser/extension/tests/panel-feature-switches.spec.ts` :: `reads both switches back from storage and follows changes made elsewhere`
  - 悬浮球改为读取 `readFabVisibilityMode()` / `readFabHiddenHosts()` 并订阅 `subscribeFabVisibility`，其余开关订阅保持不变。
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-switches-ui.spec.ts` :: `shows a floating-ball card and an image-toolbar card, both switched on`
  - 设置页首行现为三档单选「悬浮球」（默认选中「支持网站」），次行为快捷键展示行，随后是「图片悬浮栏」开关（默认开启）；同步更新真实渲染断言。
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-switches-ui.spec.ts` :: `persists the switch and tells the active tab when the floating ball is turned off`
  - 点击「始终隐藏」单选按钮后持久化 `omnimux_fab_visibility_mode: 'off'` 与兼容键 `omnimux_fab_enabled: false` 并向活跃标签页发送通知。
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-switches-ui.spec.ts` :: `persists the switch and tells the active tab when the image toolbar is turned off`
  - 图片悬浮栏仍保持开关行为，随设置页新增快捷键行后按 `#omnimux-media-hover-setting` 精确选择器定位而不依赖下标。
- `plugins/plugins/omnimux-browser/extension/tests/panel-settings-switches-ui.spec.ts` :: `opens on the stored decision rather than the default`
  - 同时验证图片悬浮栏读取已存储 `false` 且悬浮球在默认/兼容旧键 `omnimux_fab_enabled: false` 下正确还原为 `'off'`。

## 回归验证

### 内容脚本隔离宿主网页 localStorage 读取

- 输入范围：宿主网页预先写入 `localStorage` 中的 `omnimux_fab_visibility_mode = 'all'`、`omnimux_fab_enabled = 'false'` 与 `omnimux_fab_hidden_hosts = '["x.com"]'`，且 `chrome.storage.local` 均无对应键的普通站点（`example.com`）与支持站点（`x.com`）。
- 性质：内容脚本（`mirror: false`）不得信任或回退读取宿主网页 `localStorage`，`example.com` 保持默认隐藏，`x.com` 保持默认显示。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/fab-visibility.spec.ts`
- 撤回后失败：将 `src/fab-visibility.ts` 中 `const allowMirror = options.mirror !== false` 撤回为 `const allowMirror = true`，运行 `vitest run tests/fab-visibility.spec.ts -t "ignores untrusted host-page localStorage inside content script reads"`，退出码 1，断言 `expected '' to be 'none'`。
- 恢复后通过：恢复源码后运行 `vitest run tests/fab-visibility.spec.ts`，全部 18 项通过，退出码 0。

### 隐藏站点读取失败中止写入防清空

- 输入范围：`chrome.storage.local` 已存 `omnimux_fab_hidden_hosts = ['tiktok.com']`，本次 `addFabHiddenHost('x.com', { mirror: false })` 触发前 `local.get` 抛出瞬态读取错误。
- 性质：读取失败时必须中止写入并返回 `null`，不得以空数组兜底调用 `local.set` 覆盖清空既有已隐藏站点。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/fab-visibility.spec.ts`
- 撤回后失败：将 `readStoredHiddenHostsOnly()` 错误分支的 `return null` 撤回为 `return []`，运行 `vitest run tests/fab-visibility.spec.ts -t "aborts addFabHiddenHost without wiping existing hosts when storage read fails"`，退出码 1，断言 `expected [ 'x.com' ] to be null`。
- 恢复后通过：恢复源码后运行 `vitest run tests/fab-visibility.spec.ts`，全部 18 项通过，退出码 0。

### 初始异步读取不覆盖更新的隐藏决策

- 输入范围：`x.com` 初次挂载时初始 `readFabHiddenHosts` 尚未返回，用户在等待期间通过右键菜单点击「在此网站隐藏」将悬浮球隐藏，随后旧异步读以空列表 `[]` 返回。
- 性质：较旧的初始异步读取受 `hiddenHostsEpoch` 代际守卫拦截，不得覆盖更新的隐藏状态导致悬浮球复活。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/fab-visibility.spec.ts`
- 撤回后失败：将 `src/content/fab-companion.ts` 中 `if (disposed || hiddenHostsEpoch !== initialHostsEpoch) return` 撤回为 `if (disposed) return`，运行 `vitest run tests/fab-visibility.spec.ts -t "does not let a stale initial storage read overwrite a newer hide update"`，退出码 1，断言 `expected '' to be 'none'`。
- 恢复后通过：恢复源码后运行 `vitest run tests/fab-visibility.spec.ts`，全部 18 项通过，退出码 0。
