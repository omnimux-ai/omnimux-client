# Refactor Spec: 消除全仓运行时循环依赖并安装 CI 零环门禁 (Refs #875)

## 问题背景与重构边界

1. 基线静态依赖扫描（`plugins/plugins`、`plugins/packages`、`app/dsh-desktop-next/src`）共检出 9 组运行时强连通分量（SCC > 1）：
   - `omnimux` 目录/服务分层：`catalog/serving/channel-groups.js` ↔ `catalog/serving/id-universe.js`
   - `omnimux` 契约索引与提交守卫：`catalog/contract/index.js` → `submit-guard/index.js` → `submit-guard/guard.js` → `catalog/contract/index.js`
   - `omnimux` 客户端侧栏：`client/sidebar-coordinator.js` ↔ `client/sidebar-toggle-topbar.js`（提取 `dom-click.js`）
   - `omnimux` 工作台焦点态：`client/workbench/focus-state.js` ↔ `client/workbench/geometry.js`（提取 `focus-store.js`）
   - `omnimux-assets` 云素材视图与行卡片：`CloudAssetsView.jsx` ↔ `CloudCategoryRow.jsx`（提取 `CloudAssetCard.jsx` 并在 `CloudAssetsView.jsx` 保留兼容重导出）
   - `omnimux-video` 能力表与任务引擎：`engine/job.js` ↔ `engine/video.js`（提取 `engine/capabilities/registry.js`）
   - `omnimux-workflow` 导演模型导入与清单：`directorHost.ts` / `modelManifest.ts` / `modelImport.ts`（提取 `directorErrors.ts` 与 `modelValidation.ts`）
   - `dsh-desktop-next` Profile 标识与恢复：`profiles.ts` ↔ `recovery.ts`（提取 `profile-identity.ts` 并将 `recovery.ts` 对 `NextProfiles` 的引用改为 `import type`）
   - `omnimux-browser/extension` 媒体悬停载荷与分类：`media-hover/payload.ts` ↔ `media-hover/classifier.ts`
2. 同步新增自动化防回归门禁 `plugins/scripts/verify-no-cycles.mjs` 及其单测 `plugins/scripts/verify-no-cycles.test.mjs`，并接入 `plugins/package.json`、`plugins/scripts/governance-manifest.json` 与 `.github/workflows/quality-gate.yml`，确保后续合入强制维持 0 运行时循环依赖。
3. **保留边界**：遵循 ADR-004，不修改 `omnimux-clip/src/client/openreel/`、不拆包 `omnimux-workflow`、不变更 3 个插件市场与浏览器扩展既有协议及交互体验。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `swaps the glyph and the label when the row is saved`

原断言与变更说明：`CloudAssetsView.test.js` 第 590 行原本通过单条正则检查 `CloudAssetsView.jsx` 顶部的 `import { Button, EmptyState, IconButton } from 'dsh-ui-kit'`。因将 `CloudAssetCard` 与 `CloudTileMedia` 拆分至 `CloudAssetCard.jsx` 以消除 `CloudAssetsView.jsx` ↔ `CloudCategoryRow.jsx` 循环依赖，`IconButton` 导入迁移至 `CloudAssetCard.jsx`，`CloudAssetsView.jsx` 保留 `Button` 与 `EmptyState` 导入，故该断言等价拆分为 `viewOnlyJsx`（`Button, EmptyState`）与 `cardJsx`（`IconButton`）两条导入检查；文件中其余所有控件、布局、tooltip 与无障碍正则断言均原封不动保留并在组合源码上通过校验。
