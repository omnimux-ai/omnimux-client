# Analytics cleanup, first batch (#843)

## Baseline and intent

[The social workspace migration](social-analytics-local-collection.spec.md) moved the dashboard in #602. The analytics client now registers dictionaries and a stage tracker. An in-memory esbuild dependency check at the baseline reached three client files and the stage event contract. The Host reached six source files. Neither graph reached the former dashboard. The separate social client uses all eight local dashboard files through SocialStage.

Remove only the retired dashboard and its exclusive fixtures. Keep exports, the legacy tab ID, dictionary registration, the Host event route and analytics tools. Preserve the difference between local social data and Hub metrics. Transfer meaningful checks to the active UI before removing old tests. A change in the telemetry bundle, a consumer of an old module, or an altered request, error or export blocks the deletion.

## Verification

- Compare the client bundle and Host exports before and after. Exercise the registered client with a synthetic stage event and dispose it. Verify the Hub tab guard, tool behavior, ingestion and queue error paths.
- Open Social, then Analytics. Compare filters, no accounts, no data, failure and retry, out-of-order results, sync failures, keyboard sorting, row order and CSV data. Keep the social page scroll guard. Use a synthetic store and test both themes and a narrow viewport.
- Run the two plugin suites, affected cross-package tests, workspace and quality gates. Count the second batch on the same baseline. [The table and CSV regression](fix-social-ui-audit-p0.spec.md) governs the follow-up.

## Frozen counts

Use [the existing classification](lean-video-params.spec.md#counting-scope) at `ba7b686c1ec18eda0fa7fef085a6612564e738d3`. Count physical lines and include new or moved implementations. Report per-PR additions and deletions from Git numstat, with unrelated main changes excluded. Hash sorted repository paths with a trailing LF. The target is at most 3,136 production lines in the combined scope, without reducing behavioral coverage.

| Class | Files | Lines | Path SHA-256 |
| --- | ---: | ---: | --- |
| Production | 42 | 6,273 | `57f14715581084cd4cbf024b542ab3f32eccd68dc2aa962f508f07cf7bf336a4` |
| Test | 34 | 5,194 | `f66f02f1058195145981d75bc4c81b5e2bac76640a564c83cf5a976a33c8d009` |
| All production | 4018 | 1,140,867 | `b8ebd9a85d53354740e7e05494f3a99eb7cd5e2844b47de9a00b0860ee82ee7b` |
| All tests | 2675 | 636,001 | `29fd11de44e5118fa115d2d7123e489192490f71f96035f1ae1856af5fae849c` |

### Production files

- `plugins/plugins/omnimux-analytics/src/client/AnalyticsStage.jsx`
- `plugins/plugins/omnimux-analytics/src/client/api.js`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.js`
- `plugins/plugins/omnimux-analytics/src/client/components/ActionNavRow.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/BasicCharts.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/EmptyState.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/EngagementChart.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/FilterBar.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/FollowerEvolution.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/HeatmapChart.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/KpiGrid.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/PlatformTable.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/StrategyCharts.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/SvgChart.jsx`
- `plugins/plugins/omnimux-analytics/src/client/components/TopPostsTable.jsx`
- `plugins/plugins/omnimux-analytics/src/client/constants.js`
- `plugins/plugins/omnimux-analytics/src/client/csv.js`
- `plugins/plugins/omnimux-analytics/src/client/defaults.js`
- `plugins/plugins/omnimux-analytics/src/client/format.js`
- `plugins/plugins/omnimux-analytics/src/client/index.js`
- `plugins/plugins/omnimux-analytics/src/client/locales.js`
- `plugins/plugins/omnimux-analytics/src/client/query.js`
- `plugins/plugins/omnimux-analytics/src/client/sidebar-entry.js`
- `plugins/plugins/omnimux-analytics/src/client/sort.js`
- `plugins/plugins/omnimux-analytics/src/client/stage-tracker.js`
- `plugins/plugins/omnimux-analytics/src/client/store.js`
- `plugins/plugins/omnimux-analytics/src/client/styles.js`
- `plugins/plugins/omnimux-analytics/src/config.js`
- `plugins/plugins/omnimux-analytics/src/http-routes.js`
- `plugins/plugins/omnimux-analytics/src/index.js`
- `plugins/plugins/omnimux-analytics/src/mapper.js`
- `plugins/plugins/omnimux-analytics/src/queue.js`
- `plugins/plugins/omnimux-analytics/src/stage-events.js`
- `plugins/plugins/omnimux-social/src/client/SocialStage.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/AnalyticsChartsSection.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/AnalyticsKpiGrid.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/AnalyticsTab.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/AnalyticsTablesSection.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/SvgChart.jsx`
- `plugins/plugins/omnimux-social/src/client/analytics/csv.js`
- `plugins/plugins/omnimux-social/src/client/analytics/format.js`
- `plugins/plugins/omnimux-social/src/client/analytics/sort.js`

### Test files

- `plugins/plugins/omnimux-analytics/src/client/analytics-header-divider.e2e.test.js`
- `plugins/plugins/omnimux-analytics/src/client/analytics-login-action.test.js`
- `plugins/plugins/omnimux-analytics/src/client/analytics-session-filter.test.js`
- `plugins/plugins/omnimux-analytics/src/client/analytics-stage-divider.test.js`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js`
- `plugins/plugins/omnimux-analytics/src/client/csv.test.js`
- `plugins/plugins/omnimux-analytics/src/client/dashboard.test.js`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js`
- `plugins/plugins/omnimux-analytics/src/client/mock/validate-fixture.mjs`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js`
- `plugins/plugins/omnimux-analytics/src/client/stage-tracker.test.js`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js`
- `plugins/plugins/omnimux-analytics/src/client/styles.test.js`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js`
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js`
- `plugins/plugins/omnimux-analytics/src/config.test.js`
- `plugins/plugins/omnimux-analytics/src/http-routes.test.js`
- `plugins/plugins/omnimux-analytics/src/index.test.js`
- `plugins/plugins/omnimux-analytics/src/ingest-integration.test.js`
- `plugins/plugins/omnimux-analytics/src/mapper.test.js`
- `plugins/plugins/omnimux-analytics/src/queue.test.js`
- `plugins/plugins/omnimux-analytics/src/stage-events.test.js`
- `plugins/plugins/omnimux-analytics/src/tools.test.js`
- `plugins/plugins/omnimux-analytics/tests/fixtures/probe-skip.mjs`
- `plugins/plugins/omnimux-products/src/client/all-plugins-stage-spacing.test.js`
- `plugins/plugins/omnimux-social/src/analytics/analytics-store-aggregator.test.js`
- `plugins/plugins/omnimux-social/src/client/analytics-tab.e2e.test.js`
- `plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js`
- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js`
- `plugins/scripts/live-qa.test.mjs`
- `plugins/scripts/ui-audit.behavior.test.mjs`
- `plugins/scripts/verify-stage-scroll-contract.test.mjs`

## 旧标准变更

The groups below list the old expectations by file and case. A file-level entry covers shared assertions in the original browser or session helper. The fixture validator and skip probe existed only for the removed examples. The two cross-plugin sorting checks now exercise both tables together through AnalyticsTab, including independent state, keyboard focus, aria-sort, mouse toggling and visible row order. The isolated build resolves UI Kit subpaths from its package exports.

### analytics-header-divider.e2e

Both browser cases measured a header separator and the absence of a second filter separator in AnalyticsStage. That DOM and its probe are gone. The Social stage spacing test and narrow viewport run cover the shared toolbar and scroll owner.

- `plugins/plugins/omnimux-analytics/src/client/analytics-header-divider.e2e.test.js` :: `*`

### analytics-login-action

Explicit and automatic login both refreshed the retired upstream dashboard. Social analytics reads the local store and uses Open Accounts. Exercise that action and the retry flow in ui-simplify. Hub authentication remains in the Hub suites.

- `plugins/plugins/omnimux-analytics/src/client/analytics-login-action.test.js` :: `*`

### analytics-session-filter

The two tests counted filter and reopen requests and rejected stale account responses in the old session store. The Social lifecycle tests now count actual requests for consecutive filters and reject both stale results and stale errors. Check reopening through the Social tabs.

- `plugins/plugins/omnimux-analytics/src/client/analytics-session-filter.test.js` :: `*`

### analytics-stage-divider

The independent header, action row and 1px divider no longer render. The shared Social stage owns scrolling and tabs. Check its sticky row and wrapping FilterBar in all-plugins-stage-spacing and the browser.

- `plugins/plugins/omnimux-analytics/src/client/analytics-stage-divider.test.js` :: `analytics stage header divider placement`
- `plugins/plugins/omnimux-analytics/src/client/analytics-stage-divider.test.js` :: `leaves no divider between the tab row and the filter bar`
- `plugins/plugins/omnimux-analytics/src/client/analytics-stage-divider.test.js` :: `places the divider between the page header and the tab row`
- `plugins/plugins/omnimux-analytics/src/client/analytics-stage-divider.test.js` :: `renders exactly one horizontal divider in the stage`

### api

These routes, login, quota preflight and replay rules belonged to the removed renderer adapter. Social uses local reads and explicit sync. Retain Hub analytics, aggregation and HTTP route tests for partial sources and upstream failures. Cover local load, retry and partial sync in ui-simplify.

- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `HOST_PATHS`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `applies searchQuery against topPosts only`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `authGuard`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `checks once before loading the four dashboard sections`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `discards login prompts and quota notices from an earlier account dashboard read`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `fetchDashboard mock`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `keeps available charts and reports a quota refusal from inside an insights response`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `keeps login and quota denials distinct for the dashboard and manual sync`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `keeps the Host route names so the mock can flip without renaming`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `notifies a quota refusal when listing filter accounts without prechecking the balance`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `opens login after a rejected sync without replaying the write on success or cancel`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `passes a non-401 through and replays once after login`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `retains independent sections when part or all of overview is refused for quota`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `returns a complete Phase-1 payload with 9 series and 168 heatmap cells`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `syncNow mock`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `verifies the session after a sync 401 before choosing the login window`
- `plugins/plugins/omnimux-analytics/src/client/api.test.js` :: `waits ~800ms then stamps lastSyncedAt to now`

### charts-math

Only the old SVG components imported this geometry. Retire the path, tick and fixture-coordinate expectations. The active charts render data from the Social aggregator in analytics-tab.e2e.

- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `barLayout`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `builds a dual-friendly path and skips nulls`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `chartPointsForMetric`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `closes an area path against the baseline`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `emits 0..max inclusive`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `lifts ER ratios onto percent points the way the prototype chart does`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `lineLayout / polylinePath`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `places fixture posts-over-time bars inside the plot box`
- `plugins/plugins/omnimux-analytics/src/client/charts-math.test.js` :: `ticks`

### csv

The old two-table report no longer has an export action. Test the active post download and platform-only fallback in analytics-tab.e2e and ui-audit-p0, including column order, empty values, raw numbers and escaping.

- `plugins/plugins/omnimux-analytics/src/client/csv.test.js` :: `buildDashboardCsv`
- `plugins/plugins/omnimux-analytics/src/client/csv.test.js` :: `emits platform and top-post tables with dash fallbacks`
- `plugins/plugins/omnimux-analytics/src/client/csv.test.js` :: `returns headers only when the payload is empty`

### dashboard

These tests fixed sample card values and ranking to the retired fixture. Exercise the current KPI, Day 1 state and real row ordering through SocialStage, with daily snapshots covered by analytics-store-aggregator.

- `plugins/plugins/omnimux-analytics/src/client/dashboard.test.js` :: `dashboard fixture as the Phase-3 visual source of truth`
- `plugins/plugins/omnimux-analytics/src/client/dashboard.test.js` :: `formats the five KPI cards the way the prototype does`
- `plugins/plugins/omnimux-analytics/src/client/dashboard.test.js` :: `keeps nine engagement series with the contracted default visibility`
- `plugins/plugins/omnimux-analytics/src/client/dashboard.test.js` :: `ranks top posts by ER then views, matching the contract default`

### format

Remove expectations on the unused chart scale, time, percentage and compact formatters. Social tests keep the active compact, signed, percent, null/zero and raw CSV formats. No active formatter changes here.

- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `compresses thousands and millions to one decimal`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `does not multiply cadence points by 100`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formatAxisTick / formatPercentTick`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formatCount`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formatEr`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formatPercentPoints`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formatSignedCount`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formats non-integer ticks with at most one decimal and percent suffix`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `formats whole numbers cleanly without trailing zeros`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `getHeatmapLevel`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `lifts a raw max onto a 1/2/5 axis`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `maps scores onto the five contracted green bands`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `minutesBetween / niceMax`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `prefixes a plus on gains and hides missing`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `prints two-decimal percents from a ratio and never fabricates 0%`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `renders missing as dash and keeps a meaningful zero`
- `plugins/plugins/omnimux-analytics/src/client/format.test.js` :: `rounds a 14-minute gap the way the prototype copy does`

### query

This client filtered fixtures and cached upstream requests. Social forwards search and filters to its local aggregator. Exercise consecutive platform requests and clearing filters in ui-simplify. The old fixture timestamps and cache keys have no consumer.

- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `always returns 168 slots indexed day*24+hour`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `applyDashboardQuery`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `cacheKey`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `does not slice KPI or platform tables client-side (Host owns that filter)`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `ensureHeatmapCells`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `filters topPosts by search without dropping KPI totals`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `ignores searchQuery and tab so typing in the search box does not bust TTL`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `materializeFixture`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `patchNeedsFetch`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `rewrites frozen timestamps onto a live 14 / 46 minute window`
- `plugins/plugins/omnimux-analytics/src/client/query.test.js` :: `treats search as client-side and platform/range as a refetch`

### sort

Social sorts by views initially. Check both directions, null placement, stable rows, independent platform sorting, keyboard controls and downloaded order in analytics-tab.e2e and ui-audit.behavior. No consumer of the legacy ER-first ranking remains.

- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `compareNullable`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `compareNullable strings`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `compares platform labels without treating them as numbers`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `filterTopPosts`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `matches title or id case-insensitively and ignores blank queries`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `orders by ER desc then views desc, matching the fixture ranking`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `sinks null in both directions so missing never sorts as zero`
- `plugins/plugins/omnimux-analytics/src/client/sort.test.js` :: `sortTopPostsDefault`

### store

The standalone subscription, TTL, query object identity, refresh schedule and debounce are unused. Exercise active filter requests, stale results, failure, retry, empty states and sync recovery in ui-simplify.

- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `CACHE_TTL_MS contract`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `analytics store cache + debounce`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `applies search immediately against the snapshot without waiting for TTL`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `debounces filter patches by 300ms before refetching`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `exposes the contracted 5s / 300ms constants`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `marks only an explicit dashboard retry as a user-initiated quota check`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `marks syncing then restores a fresh lastSyncedAt`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `query object identity (React #185 guard)`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `refresh keeps the same query object reference when fields are unchanged`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `serves a 5s TTL hit without a second fetch of a different object`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `setQuery with identical values reuses the existing query object`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `syncNow scheduler`
- `plugins/plugins/omnimux-analytics/src/client/store.test.js` :: `uses one dashboard read when a retry follows a pending filter`

### styles

Only the retired stylesheet used these selectors and color fallbacks. Drop their token allowance. Keep dictionary parity, key presence and localized labels in workbench-seat, and layout checks on Social.

- `plugins/plugins/omnimux-analytics/src/client/styles.test.js` :: `analytics styles tokens`
- `plugins/plugins/omnimux-analytics/src/client/styles.test.js` :: `keeps zh/en key sets aligned for every surface string`
- `plugins/plugins/omnimux-analytics/src/client/styles.test.js` :: `locale dictionaries`
- `plugins/plugins/omnimux-analytics/src/client/styles.test.js` :: `scopes every rule under the analytics prefix and names the style node`
- `plugins/plugins/omnimux-analytics/src/client/styles.test.js` :: `wraps heatmap and metric colors in CSS variables with fallbacks`

### ux-overhaul-analytics

The old gateway banners and cadence fixture are retired with the stage. Dictionary parity and wording remain in workbench-seat. Exercise the current account action, error, retry, status and export availability in ui-simplify and analytics-tab.e2e.

- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `AnalyticsStage navigates to Accounts when EmptyState or Banner fires open_accounts or reauth`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `hides FilterBar, disables Export, and blocks body copy without leaking raw errors on fetch_failed and unauthorized`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `keeps zh and en locales aligned and removes middle-dot separators and dev jargon`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `localizes StrategyCharts cadence brackets cleanly in English and strips middle dots/emoji symbols`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `omnimux-analytics UX overhaul (Issue #432)`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `property #532: all legacy analytics cadence brackets follow the selected locale in chart order`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `property #532: legacy analytics uses localized recovery messages for empty states and warning banners regardless of backend detail`
- `plugins/plugins/omnimux-analytics/src/client/ux-overhaul-analytics.test.js` :: `property #532: the legacy analytics stage disables export for blocked reports and disables sync without a signed-in account`

### workbench-seat

The client no longer registers a workbench row. Check the historical ID, tracker, dictionaries and absence of mounts. Social owns the stage and filter requests, covered by the stage guard and ui-simplify.

- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `analytics workbench seat (sidebar must not claim overlay)`
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `client apply mounts the sidebar with a null product stage and registers tab`
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `sidebar entry uses the workbench store, not the product stage`
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `stage component has no in-tab FocusBar and does not claim overlay`
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `stage visibility refresh is independent of dashboard filter changes`

### all-plugins-stage-spacing

There is no standalone fixed-height Analytics bar. The active Social FilterBar shares page scroll and wraps on small screens. Check both CSS rules and the actual caller.

- `plugins/plugins/omnimux-products/src/client/all-plugins-stage-spacing.test.js` :: `omnimux-analytics defines standard 44px FilterBar height`

### ui-simplify

Keep the failure-title assertion and require the title to appear inside a real alert. Also check the busy marker clears before retry.

- `plugins/plugins/omnimux-social/src/client/ui-simplify.test.js` :: `renders Analytics loading skeleton/retry and enforces RiskGuard cooldowns, {ok:false} probe error, unlock confirm & warming override default`

### live-qa

The deleted EmptyState cannot signal a visible stage. Probe the Social selector with its actual busy and alert roles, verified on the rendered tab in ui-simplify. Check that valid empty and reconnect states remain distinct.

- `plugins/scripts/live-qa.test.mjs` :: `stage-specific loading and failure markers cannot pass as valid empty content`
