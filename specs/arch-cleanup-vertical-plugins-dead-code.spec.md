# 清理 5 个垂类业务插件死代码、死样式与死词条（Issue #1348）

## 背景
对 `omnimux-analytics`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-products` 与 `omnimux-social` 的纵深核查确认存在一批零生产引用的注入依赖、孤儿文件、死样式、死词条与死导出。本任务仅移除经全仓复核确认零生产调用（且无跨插件复用或冲突风险）的条目。

## 假设
- H1：`omnimux-analytics` 在转为无界面遥测后，`src/client/locales.js` 的 125 条看板词条及 `slots`/`locale` 注入均零消费者，仅保留 `ANALYTICS_TAB_ID` 与 `installStageTracker`。
- H2：`omnimux-inspiration` 的 `use-overlay-scroll-reveal.{js,test.js}`、48 条 `styles.js` 零引用规则、4 条 `rival-styles.js` 空态规则、5 个 `collection-locales.js` 键、约 100 个 `locales.js` 零引用键及 16 个零引用导出无生产或测试依赖（保留全部动态 `t(...)` 模板键、测试专用键、`.omnimux-inspiration-gate`/`.omnimux-inspiration-error` 与被测试引用的选择器）。
- H3：`omnimux-tiktok-selection` 的 6 个死常量、`.omnimux-ttsel-thumb-empty`、8 个死词条、`ENTRY_SELECTOR` 与 `/state` 路由别名无生产引用（保留 `/overview`）。
- H4：`omnimux-products` 仅移除 3 条零引用样式（`.omnimux-products-body`、`.omnimux-products-form-footer-hint`、`.omnimux-products-cover-badge`）、`RefreshIcon` 与 20 个零引用词条（保留 `omnimux-assets`/`omnimux` 复用的 `.omnimux-products-{stage,list-view,selection,selection-actions}`、动态 `url-import-status-*` 与守卫脚本要求的 `.omnimux-products-{action-row,stage-toolbar,form-footer}`）。
- H5：`omnimux-social` 的 `COLLECTION_OPERATIONS`、`formatProxyLineForImport`、`buildTopPostsCsv` 与 `profileOverridesTitle`（与并发 PR #1341 零行重叠）零生产调用，移除后不影响 `/data/*` 公开路由与兼容垫片。

## 证伪方式
- 运行 `omnimux-analytics`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-products` 与 `omnimux-social` 全部单元测试通过。
- 运行 `corepack pnpm --dir plugins run build:all` 与 `corepack pnpm prepush:check` 退出码为 0。

## 免调研声明
L1 死代码清理，范围由 Issue #1348 与当前分支全仓引用核查确定，不涉及新选型、架构变更、持久化 Schema 或跨仓协议变更。

## 明确保留
- `omnimux-analytics`：`ANALYTICS_TAB_ID` 与 `installStageTracker`。
- `omnimux-inspiration`：动态 `t(...)` 模板键、测试专用键与导出、`src/client/sidebar-entry.js`、`.omnimux-inspiration-gate` / `.omnimux-inspiration-error`、`.omnimux-inspiration-badge-status` / `.omnimux-inspiration-card-meta-sep` / `.omnimux-inspiration-check` / `.omnimux-inspiration-scroll-loader`。
- `omnimux-tiktok-selection`：`GET /overview`。
- `omnimux-products`：`.omnimux-products-{stage,list-view,selection,selection-actions}`、动态 `.omnimux-products-url-import-status-{success,error}`、`.omnimux-products-{action-row,stage-toolbar,form-footer}` 与 `'stage.title'`。
- `omnimux-social`：`/data/*` 公开路由与 `usesLegacySingleExecute`。

## 旧标准变更
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `client keeps the legacy tab ID and tracks stage changes without mounting a sidebar or overlay`
  - 原断言：`inject` 含 `['slots', 'locale']` 且 `index.js` 调用 `locale.register(NS, { zh, en })`。
  - 必须改的理由：`omnimux-analytics` 无界面且不再消费任何字典词条，已移除 `slots`/`locale` 注入与词条注册。
  - 新期望证据：断言 `inject` 为 `[]` 且 `index.js` 不再调用 `locale.register`，保留 `ANALYTICS_TAB_ID` 与 `installStageTracker` 断言。
- `plugins/plugins/omnimux-analytics/src/client/workbench-seat.test.js` :: `registered analytics dictionaries keep titles, labels and both languages aligned`
  - 原断言：校验已退役看板 `locales.js` 中英词条对齐。
  - 必须改的理由：`src/client/locales.js` 已删除。
  - 新期望证据：`omnimux-analytics` 全量测试通过。
- `plugins/plugins/omnimux-inspiration/src/client/use-overlay-scroll-reveal.test.js` :: `reveals the thumb class while scrolling and drops it after dwell`
  - 原断言：测试孤儿 hook `useOverlayScrollReveal`。
  - 必须改的理由：`use-overlay-scroll-reveal.js` 全仓零生产引用，已与对应单测一并删除。
  - 新期望证据：`omnimux-inspiration` 全量测试通过。
- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `ships a badge label in both locales`
  - 原断言：校验零生产引用词条 `detail.coverBadge` 在中英文存在。
  - 必须改的理由：`detail.coverBadge` 已从 `omnimux-products/src/client/locales.js` 删除。
  - 新期望证据：`omnimux-products` 全量测试通过。
- `plugins/plugins/omnimux-social/src/engine/proxy-parser.test.js` :: `parses curl snippets, URIs, compact host:port:user:pass, @ passwords, IPv6, and KV blocks`
  - 原断言：结尾附加校验零生产引用函数 `formatProxyLineForImport`。
  - 必须改的理由：`formatProxyLineForImport` 已删除。
  - 新期望证据：保留同用例内全部解析断言并全部通过。
- `plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js` :: `exports raw unformatted numeric CSV values matching active table sort without # comment lines`
  - 原断言：附加调用零生产引用函数 `buildTopPostsCsv`。
  - 必须改的理由：`buildTopPostsCsv` 已删除。
  - 新期望证据：保留同用例内 `buildAnalyticsCsv` 全部排序与原始数值断言并全部通过。
- `plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js` :: `retains platform fallback, raw percentages, custom columns and standalone post sorting`
  - 原断言：校验 `buildTopPostsCsv` 自定义列与独立排序。
  - 必须改的理由：`buildTopPostsCsv` 已删除。
  - 新期望证据：重命名为 `retains platform fallback and raw percentages`，保留 `buildAnalyticsCsv` 全部断言并全部通过。
