# 清理共享包与核心插件零生产引用死代码与孤儿文件（Issue #500）

## 背景与目标

清理全仓零生产引用的 7 处死代码与孤儿文件，并同步收紧关联测试与基线文件：
1. `plugins/packages/dsh-ui-kit/src/stage/StageHeader.module.css`（`StageHeader.tsx` 已透传 `PageHeader`，全仓零导入）。
2. `plugins/plugins/omnimux-assets/src/asset-hub/AssetHubCard.jsx`（已切换至 `UnifiedLibraryGrid`，同步更新 `plugin-boundaries-baseline.json` 与 `verify-ci-gates.test.mjs` 棘轮夹具路径）。
3. `plugins/plugins/omnimux/src/client/hero-brand.jsx`（全仓零引用）。
4. `plugins/plugins/omnimux/src/client/composer-mode/styles.js`（`ComposerModeTabs.jsx` 已固定返回 `null`，同步移除 `composer-mode.test.js` 对已删 `styles.js` 的断言并收紧 `dsw-token-baseline.json`）。
5. `plugins/plugins/omnimux/src/client/index.js` 空 `ctx.inject(['betterSidebar', 'sessions', 'uiConversation'], ...)` 块与 `DshPluginsSection.jsx` 未使用样式常量 `page`/`muted`/`row`（同步收紧 `dsw-token-baseline.json`）。
6. `plugins/plugins/omnimux-market/src/client/plaza/index.js`（零引用孤儿 barrel）。
7. `plugins/plugins/omnimux-market/src/self-update.ts`、`src/tests/self-update.test.ts` 与 `lib/self-update.js`（生产零引用，同步清理 `package.json` 的 `test:coverage` include 项）。

## 验收与验证

- `corepack pnpm --dir plugins run build:all` 构建通过；
- `node scripts/workspace-check.mjs --check` 通过；
- 受影响静态与合同门禁通过（`verify:dsw-tokens`、`check:boundaries`、`verify:product-baseline`、`check:package-files`、`verify:licenses`、`test:licenses`、`verify:tools`、`test:agent-tools`、`verify:stages`、`verify:slots`、`verify:dsh-lockfile`、`test:gates`、`presets:verify`、`verify:plugin-load`）；
- `corepack pnpm --filter dsh-ui-kit --filter omnimux --filter omnimux-assets --filter omnimux-market test` 全部通过；
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main` 与 `git diff --check` 通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/composer-mode/composer-mode.test.js` :: `ComposerMode Contract: 插槽与组件联动架构校验`
  - 原断言：除校验 `ComposerModeTabs` 始终返回 `null`、`AttachmentSubmitBridge` 与 `SkillPickerButton` 外，额外读取 `./styles.js` 并断言其包含 `[data-phase='active'] .omnimux-composer-mode-wrap`。
  - 变更理由：Issue #500 删除零生产引用的废弃样式文件 `composer-mode/styles.js`，原文件读取与 CSS 文本断言已无对应产物。
  - 新期望与证据：保留该用例中全部在用契约断言（`index.js` 插槽注册、废弃 preset Triggers/Chips 不存在、`AttachmentSubmitBridge`、`ComposerModeTabs` 返回 `null` 及 `SkillPickerButton`），并通过 `omnimux` 测试套验证。
- `plugins/plugins/omnimux-market/src/tests/self-update.test.ts` :: `*`
  - 原断言：测试已废弃的 GitHub `skillhub` 自更新模块 `src/self-update.ts` 的标签解析、版本比较、状态探测及 `runCommand` 重导出。
  - 变更理由：Issue #500 移除生产零引用的 `src/self-update.ts`（其复用的 `dsh-cli.ts` 能力仍由 `src/tests/dsh-cli.test.ts` 与 `plugin-market.test.ts` 独立覆盖）。
  - 新期望与证据：`omnimux-market` 全套单测、覆盖率配置及全量构建均通过。
