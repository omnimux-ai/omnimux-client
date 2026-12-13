# 修复固定左轨「远程控制」按钮在未启用时误触发账号设置菜单

关联 Issue：#870

## 1. 背景与根因

固定左侧导航轨（`plugins/plugins/omnimux/src/client/nav-rail.js`）底部包含「应用更新」「远程控制」「账号设置」三个全局入口。桌面端默认 Profile 配置（`app/dsh-desktop-next/src/profiles.ts`）中 `DEFAULT_FEATURES = { remoteControl: false, market: false }`，即 `@agents-anywhere/dsh-bridge-next` 默认处于未启用状态：

1. 未启用远程控制时，`[data-slot="sidebar.footer.action"]` 中不会挂载 `@agents-anywhere/dsh-bridge-next` 的弹窗按钮，`findRemoteControlTrigger(doc)` 返回 `null`。
2. `handleRemoteControlClick()` 随后执行了回退分支 `const settingsBtn = findSettingsTrigger(doc); if (settingsBtn) triggerClick(settingsBtn)`。
3. 在 DSH 0.2+/0.3 中，账号菜单入口由 `[data-slot="settings.launcher"] button` 接管，`findSettingsTrigger(doc)` 命中的是账号头像菜单按钮；结果点击「远程控制」反而弹出未锚定定位的账号设置菜单（或打开不再包含远程控制开关的桌面设置弹窗）。
4. 此外，`findRemoteControlTrigger(doc)` 尚未优先匹配 DSH 0.3 `sidebar.footer.action` 插槽项的语言无关容器属性 `[data-plugin="@agents-anywhere/dsh-bridge-next"]`，且未过滤与侧栏抽屉无关的嵌套对话框内的同名按钮。

## 2. 兄弟路径排查

- `handleUpdatesClick`（`nav-rail.js`）：对应 `NextUpdateSettings`（位于桌面设置弹窗的「桌面设置」页签），打开设置并切换至「桌面设置」页签符合预期。
- `handleSettingsClick`（`nav-rail.js`）：用于打开账号菜单（带 `data-omnimux-rail-anchored="settings"` 锚定）或直接打开设置弹窗，符合预期。
- `RemoteControlSettings.openPanel`（`app/dsh-desktop-next/src/client/plugin-controls.tsx`）：其「打开面板」按钮在 `!row?.enabled` 时已经禁用，不会走入未启用回退路径。

## 3. 预期契约与方案

本改动仅调整点击路由与触发器识别逻辑，不涉及视觉样式或 DOM 布局变更。

1. **懒解析可选服务 `pluginNavigation`**：
   - 在 `plugins/plugins/omnimux/src/client/workbench/host-adapter.js` 增加 `getPluginNavigation` 绑定与 `getWorkbenchPluginNavigation()`。
   - 在 `plugins/plugins/omnimux/src/client/chrome.js` 通过 `ctx.get('pluginNavigation')` 懒读取并注册到 `bindWorkbenchDeps`，绝不写入顶层 `inject`（受限 Peer 无 `pluginManager/listBundles` 权限时不会提供该服务）。
2. **精确匹配已挂载的远程控制按钮**：
   - `findRemoteControlTrigger(doc)` 优先匹配 `[data-slot="sidebar.footer.action"] [data-plugin="@agents-anywhere/dsh-bridge-next"] button[aria-haspopup="dialog"]` 与 `[data-slot="sidebar.footer.action"] [data-plugin="@agents-anywhere/dsh-bridge-next"] button`，再保留既有多语言 `aria-label` 与文本正则匹配。
   - 复用侧栏安全校验（排除 `[role="dialog"]:not([data-shortcut-modal="sidebar"])` 内的嵌套按钮），兼容窄屏侧栏抽屉而不误点其他模态框内部按钮。
3. **未启用时直达插件管理页并禁止回退账号设置**：
   - 当 `findRemoteControlTrigger(doc)` 为空时，依次尝试：
     1. `getWorkbenchPluginNavigation()?.()?.openBundle('@agents-anywhere/dsh-bridge-next')`（直达远程控制插件详情页，打开开关或查看说明）；
     2. `getWorkbenchLayout()?.selectPanel('plugins')`；
     3. 点击官方侧栏 `plugins` 面板行触发器（`findOfficialPanelTrigger(doc, 'plugins')`）。
   - 仅当上述导航之一成功时才调用 `clearHomeExitTransition(doc)` 与 `releaseCurrentProductStage()`，并刷新导航轨状态。
   - 绝不再回退调用 `findSettingsTrigger(doc)`。

## 回归验证

### 固定轨「远程控制」按钮点击路由与触发器过滤

- 输入范围：确定性穷举全部 96 种有限组合，覆盖 `远程控制` 触发器挂载位置（未挂载 / 挂载于普通侧栏 `[data-plugin="@agents-anywhere/dsh-bridge-next"]` 且含非中英文 `aria-label` / 挂载于窄屏 `[data-shortcut-modal="sidebar"]` 抽屉 / 误置于无关嵌套 `[role="dialog"]`）、导航服务可用性（`pluginNavigation.openBundle` 可用 / 缺失或抛错、`layout.selectPanel('plugins')` 可用 / 缺失或抛错、官方 `plugins` 面板行存在 / 缺失）、激活中的 `data-dsh-product-stage`（无 / 激活）以及设置控件形态（`settings.launcher` / 真实嵌套 `<button><span data-slot="settings.trigger"/></button>`）。
- 性质：触发器有效时直接点击该远程控制按钮并同步 `aria-expanded`（不调用 `openBundle` 或设置按钮）；触发器缺失或仅存在于无关嵌套对话框时按 `openBundle('@agents-anywhere/dsh-bridge-next')` → `layout.selectPanel('plugins')` → 官方 `plugins` 面板行顺序导航，导航成功才释放旧产品舞台，且在所有分支下 `settings.launcher` / `settings.trigger` 点击次数恒为 0。
- 属性用例：`plugins/plugins/omnimux/src/client/nav-rail.test.js`
- 撤回后失败：临时撤回 `plugins/plugins/omnimux/src/client/nav-rail.js` 核心修复后运行 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js`，全穷举属性用例在第 1 种组合失败并报 `AssertionError [ERR_ASSERTION]: absent/openBundle/launcher-only: 禁止回退点击账号菜单 launcher (1 !== 0)`。
- 恢复后通过：恢复核心修复后重跑 `node --test plugins/plugins/omnimux/src/client/nav-rail.test.js` 与 `node --test plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js`，96/96 有限状态组合及全部 E2E 用例（共 45/45）全部通过，exit 0。
