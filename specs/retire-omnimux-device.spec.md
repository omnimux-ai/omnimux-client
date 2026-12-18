# Spec: 归档下线旧 `omnimux-device` 侧栏入口并统一至 `omnimux-social`

- 任务：`retire-omnimux-device`
- Issue：`#1070`
- 风险：低到中（清理历史幽灵入口注册与外部 Alpha 名单，纳入 `tiers.retired` 并自动收编残留页签；不涉及业务后端数据迁移，须同步更新既有用例与旧标准变更声明）

## 背景

1. 本地 iOS 真机设备发现、投屏控制、独占租约、扫码绑定登录与设备辅助发布已经完整集成在 `omnimux-social`（「社媒运营」）中，供统一管理。
2. 仓库内 `plugins/plugins/` 并无 `omnimux-device` 实体包，但中枢 `plugins/plugins/omnimux` 仍在侧栏「更多」探索清单（`EXPLORE_MENU_ITEMS`）、外部 Alpha 集合（`EXTERNAL_ALPHA_PLUGINS`）、Stage 互斥映射（`STAGE_CSS_CLASS_MAP`）与工作台标题回退表中保留了「移动设备」（`omnimux-device`）入口；同时 `app/config/plugin-tiers.json` 的 `tiers.retired` 尚未登记 `omnimux-device`。
3. 左侧导航轨底部的手机图标对应「远程控制」（`@agents-anywhere/dsh-bridge-next`），与旧 `omnimux-device` 无关，本次保留不动。

## 目标

1. 将 `omnimux-device` 加入 `app/config/plugin-tiers.json` 的 `tiers.retired` 单一真源，联动 `OMNIMUX_RETIRED_BUNDLES`（桌面 Profile 迁移清理）与 `plugins/scripts/sync-stable.sh`（Dev 同步清理）。
2. 从 `plugins/plugins/omnimux/src/client/` 移除 `omnimux-device` 的全部注册项、外部 Alpha 标记、Stage 互斥样式、Tab 标题兜底及英文菜单映射；保留 `clip`（`视频剪辑`）上的 `dividerAfter: true` 以继续分隔内置创意工具与动态注册的 `omnimux-social` 等插件。
3. 在 `RETIRED_WORKBENCH_TAB_TYPES` 新增 `'omnimux-device:library'` 与 `'omnimux-device:workbench'`，在会话快照恢复时自动关闭残留空白页签，避免显示「插件未加载」。
4. 交付高保真交互对比 HTML 演示、完整单元测试、Dev/桌面 Profile 清理回归与端到端归档测试。

## 非目标

- 不改动 `NAV_RAIL_BOTTOM_ITEMS` 中的 `'remote-control'`（Agents Anywhere 远程控制）入口与交互。
- 不修改 `omnimux-social` 内部 iOS 设备管理能力与工具契约。
- 不执行正式发布或改动用户生产 Profile 目录。

## 研究依据

- `app/config/plugin-tiers.json` 与 `app/dsh-desktop-next/src/profile-identity.ts`：`OMNIMUX_RETIRED_BUNDLES` 直接消费 `tiers.retired`，驱动桌面迁移与 Dev 同步自动清理已退役插件。
- `plugins/plugins/omnimux/src/client/sidebar-explore-registry.js`：`EXPLORE_MENU_ITEMS` 与 `EXTERNAL_ALPHA_PLUGINS` 当前仍内置 `omnimux-device`；移除后内置白名单收敛为 `图像生成`、`视频剪辑`，其余由 `omnimux-social` 等插件在运行时通过 `registerExploreItem` 注册。
- `plugins/plugins/omnimux/src/client/workbench/sidebar-controller.js`：`RETIRED_WORKBENCH_TAB_TYPES` 在快照首次物化时幂等关闭已下架 Tab 类型。
- `ui-demo/retire-omnimux-device-demo.html`：亮/暗双主题、桌面/390px 窄屏对比演示归档前后左侧轨、「更多」菜单与历史固定项静默过滤行为。

## 验收标准

- `app/config/plugin-tiers.json` 的 `tiers.retired` 包含 `omnimux-device`；`omnimux-social` 保持在 `tiers.beta`。
- `EXPLORE_MENU_ITEMS` 仅含 `图像生成`、`视频剪辑` 2 项，`isAlphaEntry('omnimux-device')` 返回 `false`，`STAGE_CSS_CLASS_MAP` 与 `WORKBENCH_TAB_TITLE_FALLBACKS*` 不含 `omnimux-device`。
- `sweepRetiredWorkbenchTabs()` 自动关闭 `omnimux-device:library` 与 `omnimux-device:workbench` 残留 Tab 且不误伤 `omnimux-social:workbench`。
- `resolvePinnedRailEntries()` 静默过滤历史 `localStorage` 中残留的 `device` 固定记录；`NAV_RAIL_BOTTOM_ITEMS` 保留 `remote-control`。
- 插件构建、`bundle.lock.json` 与工作区检查、`omnimux` 与 `omnimux-market` 单测与 E2E、桌面 `typecheck` 及 `prepare-payload.spec.ts` / `profiles.spec.ts`、全部静态门禁及 Dev 同步实测均通过。

## 假设

仓库内不存在独立消费 `omnimux-device` 运行时服务的活性插件包，所有真实的本地手机设备能力均已迁移并运行在 `omnimux-social` 内；旧版客户端遗留的 `device` 固定快捷方式与已打开标签页由 `resolvePinnedRailEntries` 与 `sweepRetiredWorkbenchTabs` 自动消化。

## 证伪方式

回退 `plugins/plugins/omnimux/src/client/sidebar-explore-registry.js`、`sidebar-controller.js` 与 `app/config/plugin-tiers.json` 对 `omnimux-device` 的归档改动并保留新增 `retire-omnimux-device.e2e.test.js` 后，运行 `node --test plugins/plugins/omnimux/src/client/retire-omnimux-device.e2e.test.js`，断言 `tiers.retired` 包含 `omnimux-device`、`EXPLORE_MENU_ITEMS` 不含 `device` 且 `sweepRetiredWorkbenchTabs` 关闭残留 `omnimux-device:*` 页签必须真实失败；恢复改动后所有测试与门禁全部通过。

## 旧标准变更

- `app/dsh-desktop-next/tests/prepare-payload.spec.ts` :: `keeps the Host and More menu on the same channel for $hostChannel`
  - 原断言：开发渠道 `alphaEntries` 断言内置菜单返回的 Alpha 插件列表为 `['omnimux-device']`。
  - 必须改的理由：`omnimux-device` 已归档移除，内置白名单 `EXPLORE_MENU_ITEMS` 不再包含任何 Alpha 项，改用仍在 `plugin-lifecycle.json` 中的 Alpha 插件 `analytics`（`omnimux-analytics:library`）通过 `registerExploreItemRecord` 验证正式包隐藏 Alpha、开发包保留 Alpha 的渠道一致性，并同时断言内置 Alpha 项为空。
  - 新期望证据：正式载荷返回 `builtinAlpha: []`、`runtimeAlpha: []`，开发载荷返回 `builtinAlpha: []`、`runtimeAlpha: ['analytics']`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `发布渠道过滤：开发版保留全部入口，正式版只过滤 Alpha 测试版`
  - 原断言：`filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'development')` 返回 `['图像生成', '视频剪辑', '移动设备']`，且本地数组里 `{ id: 'device', tabId: 'omnimux-device:workbench' }` 的 `isAlphaExploreItem` 为 `true`。
  - 必须改的理由：`omnimux-device`（「移动设备」）已从 `EXPLORE_MENU_ITEMS` 与 `EXTERNAL_ALPHA_PLUGINS` 归档移除，内置白名单只剩 `图像生成` 与 `视频剪辑`；Alpha 项过滤样本改用仍在 `plugin-lifecycle.json` 的 `analytics`（`omnimux-analytics:library`），同时补充断言已归档 `device` 不再被视作 Alpha。
  - 新期望证据：开发版内置白名单断言 `['图像生成', '视频剪辑']`，`localItems` 中 `analytics` 命中 Alpha 过滤并保留 `social`/`tiktok-selection`/`omnimux-clip`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `正式版渠道：Alpha 行注册不创建元素、不进收敛集合，菜单只剩非 Alpha 项`
  - 原断言：`alphaNames` 数组包含 `'device'`（`['analytics', 'device', 'avatar']`）。
  - 必须改的理由：`omnimux-device` 已归档移除 Alpha 名单，正式版不再将其作为 Alpha 入口处理。
  - 新期望证据：`alphaNames` 更新为 `['analytics', 'avatar']`，正式版 Alpha 行仍不创建元素且菜单仅余 `['图像生成', '视频剪辑']`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `侧栏全局 seam 暴露 Alpha 判定与统一说明，供插件自注册菜单复用`
  - 原断言：`api.isAlphaEntry('omnimux-device')` 与 `api.isAlphaEntry('omnimux-device-entry')` 返回 `true`。
  - 必须改的理由：`omnimux-device` 已从 `EXTERNAL_ALPHA_PLUGINS` 移除归档，不应继续返回 `true`。
  - 新期望证据：两处断言更新为 `false`，且活跃 Alpha 插件 `omnimux-analytics` 与 `omnimux-avatar` 仍返回 `true`，测试通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator-modules.test.js` :: `validates, deduplicates, filters by channel, and resets explore registry records`
  - 原断言：`registry.isAlphaEntry('omnimux-device')` 与 `registry.isAlphaEntry('omnimux-device-entry')` 返回 `true`，`devItems.some((item) => item.id === 'device')` 为 `true`。
  - 必须改的理由：`omnimux-device` 已从探索清单与外部 Alpha 名单移除归档，渠道过滤验证改由运行时注册的 `analytics`（`omnimux-analytics:library`）承担。
  - 新期望证据：`omnimux-device` 判定返回 `false`、`devItems` 不含 `device` 且包含动态注册的 `analytics`，`prodItems` 过滤 `analytics` 并保留 `partner-plugin`，测试通过。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `Alpha 内测项带行内标识，非 Alpha 项保持纯字符串文案（Issue #3823）`
  - 原断言：内置菜单期望 `alphaLabels` 为 `['移动设备']`。
  - 必须改的理由：内置菜单移除 `移动设备` 后仅保留 2 个非 Alpha 创意工具；行内 `Alpha` 角标渲染改为同时在同用例内通过运行时注册 `analytics` 验证。
  - 新期望证据：内置 `TRUTH` 断言 `alphaLabels` 为 `[]`、`plainLabels` 为 `['图像生成', '视频剪辑']`，动态注册 `analytics` 渲染 1 个带 `ALPHA_DESCRIPTION` 的 `.omnimux-explore-more-alpha` 且无 `device` 项，测试通过。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `localizeMoreLabel 属性测试：en 语言前缀下图像生成与视频剪辑稳定映射 Golden 契约英文标签`
  - 原断言：`fc.constantFrom(...)` 测试样本包含 `{ id: 'device', zhLabel: '移动设备', expectedEn: 'Devices' }`。
  - 必须改的理由：`EN_MORE_ITEM_LABELS_BY_ID` 已随 `omnimux-device` 归档移除 `device` 映射。
  - 新期望证据：属性测试在 `image-generation`、`clip` 与 `custom-tool` 上继续全部通过。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `固定「更多」菜单入口至左侧栏：条件显示分隔线、一键直达、互斥高亮、异步插件、渠道过滤与右键取消固定`
  - 原断言：使用内置 Alpha 项 `device` 检验 `production` 渠道下固定入口过滤与 `localStorage` 保留。
  - 必须改的理由：`device` 已从内置清单移除，无法再作为有效固定入口在开发版中渲染；改用运行时注册的 Alpha 项 `analytics` 继续覆盖完全一致的固定与渠道过滤行为。
  - 新期望证据：开发版渲染 `['clip', 'async-tool', 'panel:schedules', 'analytics']`，切换 `production` 后隐藏 `analytics` 且 `localStorage` 保留记录，测试通过。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `menu and pinned entries open the selected business tab with GUI focus`
  - 原断言：属性测试在 `clip` 与 `{ id: 'device', tabId: 'omnimux-device:workbench' }` 间采样点击打开业务 Tab。
  - 必须改的理由：`device` 入口已归档，改由通过 `registerExploreItem` 注册的统一业务入口 `{ id: 'social', tabId: 'omnimux-social:workbench', dynamic: true }` 覆盖菜单与固定入口双路径。
  - 新期望证据：`clip` 与 `social` 均成功打开目标 `tabId` 并设置 `focus: 'gui'`，测试通过。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `restored pinned preferences render only supported entries in saved order`
  - 原断言：`livePins` 包含 `'device'`，仅向持久化数组中插入已下架 `'apps'`。
  - 必须改的理由：`device` 现亦为已归档入口，须被 `resolvePinnedRailEntries` 静默忽略而非渲染。
  - 新期望证据：`livePins` 收敛为 `['clip', 'image-generation']` 并混入 `'apps'` 与 `'device'`，最终渲染顺序与存活子集完全一致，测试通过。
- `plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js` :: `Chromium E2E：「更多」菜单固定按钮对齐/分隔线保留、左侧栏快捷图标一键激活与窄高不挤出底部按钮`
  - 原断言：点击固定 `['panel:schedules', 'image-generation', 'clip', 'device']` 共 4 项验证左侧栏固定区渲染与滚动。
  - 必须改的理由：`device` 行已从「更多」菜单移除，改为在官方白名单 `entries` 同时提供 `plugins` 与 `schedules` 两个官方面板项，固定 `['panel:plugins', 'panel:schedules', 'image-generation', 'clip']` 并断言 `device` 行不存在。
  - 新期望证据：`hasRetiredDeviceRow` 为 `false`，`pinnedCount >= 4` 与窄高滚动几何检查全部通过。
- `plugins/plugins/omnimux/src/client/stage-mutual-exclusion.test.js` :: `declares all known first-level product stage classes in STAGE_CSS_CLASS_MAP`
  - 原断言：`assert.equal(STAGE_CSS_CLASS_MAP['omnimux-device'], 'omnimux-device-stage')`。
  - 必须改的理由：已从 `STAGE_CSS_CLASS_MAP` 移除退役插件键 `'omnimux-device'`。
  - 新期望证据：断言 `Object.hasOwn(STAGE_CSS_CLASS_MAP, 'omnimux-device') === false`，其余 9 个 stage 类与互斥规则继续通过。
- `plugins/plugins/omnimux/tests/e2e/retire-legacy-social-plugins.e2e.test.js` :: `E2E: retired legacy social plugins have zero active entries while omnimux-social & analytics hub /omnimux/accounts bridge remain intact`
  - 原断言：开发版 `filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'development')` 标签期望为 `['图像生成', '视频剪辑', '移动设备']`。
  - 必须改的理由：`EXPLORE_MENU_ITEMS` 已归档移除 `移动设备`，仅保留 `['图像生成', '视频剪辑']`。
  - 新期望证据：断言开发版内置清单为 `['图像生成', '视频剪辑']` 且不含 `omnimux-device`，测试通过。
- `plugins/plugins/omnimux/tests/e2e/retire-forms-social-harvest.e2e.test.js` :: `E2E: retired plugins have zero active UI/runtime entry while session-prefill stays operational`
  - 原断言：开发版 `filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'development')` 标签期望为 `['图像生成', '视频剪辑', '移动设备']`。
  - 必须改的理由：`EXPLORE_MENU_ITEMS` 已归档移除 `移动设备`，仅保留 `['图像生成', '视频剪辑']`。
  - 新期望证据：断言开发版内置清单为 `['图像生成', '视频剪辑']` 且不含 `omnimux-device`，测试通过。
