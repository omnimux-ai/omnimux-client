# Refactor Spec: Phase 3 Batch 3.1a — 跨包边界债第一波治理（`omnimux-viewer` 归零、`dsh-ui-kit/masonry-layout`、`@omnimux/client-shared` 与 `omnimux-assets` host→client 倒挂修复）

Part of #875

## 1. 背景与目标

1. 打破 `omnimux-assets/src/library.js` 反向导入 `./client/format.js` 的宿主→客户端倒挂，并将 `ASSET_HUB_TAB_ID` 收归 `omnimux-assets` 自身声明。
2. 将零 DOM/零业务依赖的瀑布流核心算法 `masonry-layout.js` 从 `omnimux` 私有目录抽入公共组件包 `dsh-ui-kit/masonry-layout`，消除 `omnimux-assets` 与 `omnimux-inspiration` 的跨插件私有导入。
3. 依据 ADR-006 新建工作区私有包 `plugins/packages/client-shared`（`@omnimux/client-shared`，仅作为消费方 `devDependencies` 由 esbuild 构建期打包），承载 `media-viewer-store` 与 `composer-prefill` 跨束单例状态契约，并更新 `client-window-seams.md`。
4. 彻底清零 `omnimux-viewer` 对 `omnimux` 的全部 8 处跨插件私有导入：
   - 修复 `MediaViewerTab.jsx` 对 `omnimux/src/client/workbench/{host-adapter,context}.js` 的 split-brain 缺陷，统一改走 `window.__omnimuxWorkbench` 公开接缝；
   - 将视觉工作台专属的 `image-canvas-stage.js` 及其单测迁入 `omnimux-viewer`；
   - 将 `media-viewer/styles.js` 拆分为 Hub 聊天气泡尾部样式（`omnimux/src/client/attachments/chat-media-tail-styles.js`）与查看器自身样式（`omnimux-viewer/src/media-viewer/styles.js`），并将迁出后暴露的两处仅 `omnimux` 局部重映射过的未定义别名替换为等价宿主标准 Token（`--dsw-alias-accent-primary` → `--dsw-alias-label-primary`，`--dsw-alias-brand` → `--dsw-alias-brand-primary`），维持 `verify-dsw-tokens` 基线 `390` 零回退；
   - 将 5 份原本放在 `omnimux/` 却验证 `omnimux-viewer` 能力的测试文件等量迁至 `omnimux-viewer/`，并解除 `omnimux/scripts/run-tests.mjs` 对 `mv-thumbs-rail-scroll.test.js` 的排除，使之在 `omnimux-viewer` 套件真实执行。
5. 将 `plugins/scripts/plugin-boundaries-baseline.json` 由 78 处压降至 67 处（`omnimux-viewer` 8 → 0）。

## 2. 验证与门禁计划

- `dsh-ui-kit` 类型、构建与单测通过（含新增 `masonry-layout.test.js`）；
- `@omnimux/client-shared` 单测通过；
- `omnimux-viewer` `tsconfig.json` / `tsconfig.client.json` 类型检查、单元套件、新增 `workbench-seam.test.js` 与迁移后的浏览器/JSDOM E2E 测试通过；
- `omnimux`、`omnimux-assets`、`omnimux-inspiration` 全量单元与集成测试通过；
- 全量构建 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify-plugin-boundaries.mjs`（67/67）、`verify-dsw-tokens.mjs`、`verify-no-cycles.mjs`、`guard-no-transparent-popover.mjs`、`scan-ui-gates.mjs`、`verify-host-kit-bundles.mjs`、`verify-plugin-load.mjs`、`verify-package-files.mjs`、`verify-license-consistency.mjs`、`verify-product-baseline.mjs`、`verify-public-boundaries.mjs`、`verify-test-standard-declarations.mjs`（0 违规）、`auto-qa-gate.mjs --diff`、`release-check.mjs --allow-published` 与 `gitleaks` 全绿。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `存在活动媒体时声明画布身份`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `没有活动媒体时不声明画布身份`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `缺省状态按非画布处理`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `单图可见时写入画布身份与可见标识`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `没有活动媒体时清除画布身份`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `画布身份存在但舞台不可见时标记不可见`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `重复同步是幂等的`
- `plugins/plugins/omnimux/src/client/media-viewer/image-canvas-stage.test.js` :: `失效节点不抛错（组件卸载后同步安全）`
- `plugins/plugins/omnimux/src/client/media-viewer/mv-thumbs-rail-scroll.test.js` :: `AC-1: 栏贴画布左缘从顶到底`
- `plugins/plugins/omnimux/src/client/media-viewer/mv-thumbs-rail-scroll.test.js` :: `AC-2: 无胶囊外壳`
- `plugins/plugins/omnimux/src/client/media-viewer/mv-thumbs-rail-scroll.test.js` :: `AC-3: 自身可纵向滚动且滚轮不外泄`
- `plugins/plugins/omnimux/src/client/media-viewer/mv-thumbs-rail-scroll.test.js` :: `AC-4: stage wheel 监听放行栏内滚轮`
- `plugins/plugins/omnimux/src/client/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 图像生成浮层面板取消透明效果并具备不透明实体底色 (AC-1 & AC-2)`
- `plugins/plugins/omnimux/src/client/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 底部胶囊条触发按钮与激活态选项卡具备实体兜底底色 (AC-2)`
- `plugins/plugins/omnimux/src/client/media-viewer/cascade-panel-opaque.e2e.test.js` :: `防御性安全门禁: 全量检查 styles.js 中无裸用未兜底的 var(--dsw-alias-bg-elevated)`
- `plugins/plugins/omnimux/src/client/media-viewer/media-composer-clean-border.e2e.test.js` :: `图像生成输入框及其编辑聚焦状态下消除内部边框与轮廓`
- `plugins/plugins/omnimux/tests/e2e/canvas-annotation.spec.js` :: `e2e: canvas image annotations, consecutive numbering, and dual-channel model context protocol`
- `plugins/plugins/omnimux/src/client/index.test.js` :: `client entry regression fails without the getGlobalMediaViewerStore import`
- `plugins/plugins/omnimux/src/client/media-viewer/composer-prefill.test.js` :: `填入请求只被取走一次，空内容不入队`
- `plugins/plugins/omnimux/src/client/media-viewer/composer-prefill.test.js` :: `两个插件各打一份模块时，写入方与读取方仍共用同一个队列（Issue #2999）`
- `plugins/plugins/omnimux/src/client/media-viewer/composer-prefill.test.js` :: `一个订阅者出错时，其余订阅者仍收到通知（Issue #3013）`

原断言与变更说明：
1. 前 5 个测试文件（共 17 条用例）随所属 `image-canvas-stage.js` 与视觉工作台 `styles.js` 的所有权从 `plugins/plugins/omnimux/` 等量整体迁至真实归属插件 `plugins/plugins/omnimux-viewer/`（分别对应 `src/media-viewer/{image-canvas-stage.test.js,mv-thumbs-rail-scroll.test.js,cascade-panel-opaque.e2e.test.js,media-composer-clean-border.e2e.test.js}` 与 `tests/e2e/canvas-annotation.spec.js`），全部测试逻辑与业务断言原样保留，仅更新路径指向新归属模块及 `@omnimux/client-shared` 私有包，且 `mv-thumbs-rail-scroll.test.js` 从 `omnimux` 排除列表中移出并在 `omnimux-viewer` 主测试套件中实际执行。
2. `omnimux/src/client/index.test.js` 的 `withoutImport(ENTRY_SOURCE, 'getGlobalMediaViewerStore', ...)` 原断言导入路径 `./media-viewer/media-viewer-store.js`；因该 Store 抽入 `@omnimux/client-shared`，现改为断言 `@omnimux/client-shared/media-viewer-store`（回归拦截语义完全等价）。
3. `omnimux/src/client/media-viewer/composer-prefill.test.js` 的全部 3 条用例因所属源码迁入 `@omnimux/client-shared`，已等量合并至 `plugins/packages/client-shared/test/composer-prefill.test.mjs`（并改为静态 query 导入模拟多份打包副本），删除 `omnimux` 侧重复测试副本；全部测试断言原样保留并在 `@omnimux/client-shared` 单测套件中执行。
