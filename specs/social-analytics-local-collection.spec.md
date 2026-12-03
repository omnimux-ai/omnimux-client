# Issue #597: Absorb Analytics Dashboard & 10-Platform In-Browser Local Collection into `omnimux-social` + Auto-Prune Retired Plugins

- **Related Issue**: #597
- **Follow-up to**: #566 (`omnimux-social` unified stage), #593 (`10-platform` headless login & CDP publishing)

## 1. Problem & Product Convergence

1. Analytics in `omnimux-analytics` depended on external cloud gateway APIs (`omnimuxAnalytics` seam / Zernio) and required cloud login, sitting isolated from the local multi-platform accounts and fingerprint browser runtime consolidated into `omnimux-social`.
2. Users switching between `社媒运营` (`omnimux-social`) and standalone `数据分析` (`omnimux-analytics`) experienced split entrypoints and cloud auth blockers even when accounts were already logged in locally inside fingerprint browser profiles.
3. Full Dev sync (`plugins/scripts/sync-stable.sh`) only pruned a fixed legacy list and did not prune `tiers.retired` from `app/config/plugin-tiers.json` (`omnimux-pibrowse`, `omnimux-accounts`, `omnimux-publish`), allowing previously materialized retired snapshots in Dev profiles to keep registering old entries such as "指纹浏览器".

## 2. Clean-Room Architecture & Deliverables

1. **In-Browser CDP Network & DOM Collection Engine (`plugins/plugins/omnimux-social/src/`)**:
   - Extend `engine/cdp-session.js` with unsolicited CDP event subscription (`onEvent`), bounded `Network` response capture (`Network.enable` / `Network.responseReceived` / `Network.loadingFinished` / `Network.getResponseBody` without ever calling `Runtime.enable`), and `scrollWindow`.
   - Store normalized per-account published works (`analytics-works.json`) and daily per-account follower/work/engagement snapshots (`analytics-snapshots.json`) atomically with `0o600` permissions in `analytics/store.js`.
   - Implement clean-room original JS browser collectors under `analytics/collectors/` across all 10 platforms (`tiktok`, `x`, `youtube`, `instagram`, `facebook`, `douyin`, `xhs`, `kuaishou`, `wechat-channels`, `bilibili`) using Network JSON interception + SSR state parsing + isolated-world DOM fallback.
   - Respect `RiskController` exit-IP circuit breakers, single-flight sync locks, human-auth/CAPTCHA halts (`needs_human_auth` without bypass), and `autoClose` browser cleanup in `finally`.
2. **Local Aggregator, Triggers & `social_analytics` Tool (`analytics/aggregator.js`, `analytics/service.js`)**:
   - Compute KPI grid, 2x2 platform/time basic charts, multi-metric engagement time series, 7x24 posting heatmap + top slots, multi-platform follower evolution, 10-platform breakdown table, top posts table, posting cadence & content decay strategy, and CSV export strictly from local collected data with zero external API calls and zero fake historical points (`—` for missing metrics, honest day-1 baseline state when `< 2` daily snapshot days).
   - Triggers: manual UI sync button / HTTP `/omnimux/social/analytics/sync` / Agent tool `social_analytics` (`dashboard`, `sync`, `works`, `snapshots`) + non-blocking best-effort post-publish refresh after `status === 'published'`.
3. **Unified 5-Workspace UI (`SocialStage.jsx`, `client/analytics/`)**:
   - Absorb full analytics dashboard UI as the 5th tab (`数据分析`) inside `omnimux-social`, using `@omnimux/dsh-ui-kit` controls, `--dsw-alias-*` tokens, `dsh-ui-kit/social-platforms` metadata, and zero middots (`·`).
4. **Headless Telemetry Preservation (`omnimux-analytics`)**:
   - Preserve Umami tool/session tracking hooks, host ingest routes, and `installStageTracker` in `omnimux-analytics`, while removing its duplicate sidebar row, More-menu entry, and standalone workbench tab.
5. **Retired Plugin Auto-Pruning (`plugins/scripts/sync-stable.sh`)**:
   - Read `tiers.retired` from `app/config/plugin-tiers.json` during full sync (`pruneLegacy === '1'`) so retired packages are pruned from profile `package.json`, `.materialize-snapshots/plugins/`, and `node_modules/`.

## 旧标准变更

以下既有测试断言因本任务（Issue #597）将「数据分析」界面吸收并入 `omnimux-social` 成为第 5 个工作区并移除 `omnimux-analytics` 独立侧栏/更多菜单/Workbench Tab 入口而同步更新：

- `plugins/plugins/omnimux-social/src/client/social-stage.e2e.test.js` :: `runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher`
  原断言校验 `SOCIAL_TOOL_NAMES.length === 8`；因新增同源浏览器采集工具 `social_analytics`，更新为 `9` 并显式校验包含 `social_analytics`。
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `client apply mounts the sidebar with a null product stage and registers tab`
  原断言匹配旧独立入口调用 `mountSidebarEntry(...)` 与 `registerAnalyticsTab`；因 `omnimux-analytics` 客户端已按方案 A 转为无界面 Umami 遥测（保留 `installStageTracker`），更新为断言保留 `installStageTracker` 且不再挂载侧栏行或独立 Tab。
- `plugins/plugins/omnimux/src/client/explore-more-menu.test.js` :: `Alpha 内测项带行内标识，非 Alpha 项保持纯字符串文案（Issue #3823）`
  原断言校验内置「更多」菜单中的 Alpha 项为 `['移动设备', '数据分析']`；因 `数据分析` 已退出「更多」菜单内置清单并并入 `社媒运营`，更新为 `['移动设备']`。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `发布渠道过滤：开发版保留全部入口，正式版只过滤 Alpha 测试版`
  原断言校验开发版内置菜单项为 `['图像生成', '视频剪辑', '移动设备', '数据分析']`；移除重复 `数据分析` 入口后更新为 `['图像生成', '视频剪辑', '移动设备']`。
- `plugins/plugins/omnimux/src/client/nav-rail.test.js` :: `固定「更多」菜单入口至左侧栏：条件显示分隔线、一键直达、互斥高亮、异步插件、渠道过滤与右键取消固定`
  原断言借用内置 Alpha 项 `analytics` 验证正式版固定项过滤；改为使用仍位于「更多」菜单内置清单中的 Alpha 项 `device`，测试覆盖语义不变。
- `plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js` :: `Chromium E2E：「更多」菜单固定按钮对齐/分隔线保留、左侧栏快捷图标一键激活与窄高不挤出底部按钮`
  原循环中含已退役/移除 id；更新为当前 4 个真实菜单可固定项 `['panel:schedules', 'image-generation', 'clip', 'device']`，保持 `pinnedCount >= 4` 与窄高滚动验证有效。
- `plugins/plugins/omnimux/tests/e2e/retire-legacy-social-plugins.e2e.test.js` :: `E2E: retired legacy social plugins have zero active entries while omnimux-social & analytics hub /omnimux/accounts bridge remain intact`
  原断言校验开发版内置菜单项含 `数据分析`；因已并入 `omnimux-social`，更新为 `['图像生成', '视频剪辑', '移动设备']`。
- `plugins/plugins/omnimux/tests/e2e/retire-forms-social-harvest.e2e.test.js` :: `E2E: retired plugins have zero active UI/runtime entry while session-prefill stays operational`
  原断言校验开发版内置菜单项含 `数据分析`；因已并入 `omnimux-social`，更新为 `['图像生成', '视频剪辑', '移动设备']`。
