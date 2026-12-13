# Refactor Spec: Phase 3 Batch 3.1d — 清零最后 17 处跨插件边界与样式/预设双消费真源收口

Part of #875

## 1. 背景与目标

1. 消除 `plugins/scripts/plugin-boundaries-baseline.json` 最后 17 处跨插件私有导入（`17 -> 0`），实现全仓跨插件零私有导入：
   - 向 `@omnimux/client-shared`（`plugins/packages/client-shared`）新增 17 项子路径导出与严格 `types/**/*.d.ts` 声明，保持零 `peerDependencies` 以确保 pnpm 工作区实时符号链接生效：
     - `./inspiration-row`：从 `omnimux/.../inspiration-picker/picker-model.js` 抽离零依赖纯映射与媒体地址重写函数并转导出；
     - `./product-attachment-sync`、`./featured-apps-data`、`./templates/{locale,client,data}`、`./asset-hub-data`、`./library-stage-model`、`./session-guide-styles`、`./library-flow{,/card,/columns}`、`./presets{,/catalog,/compiler,/store,/media-resolver}`；
   - 以 `Symbol.for('omnimux.creativeTemplatesClientState')` 与 `Symbol.for('omnimux.creativePresetsStore')` 收口 `creative-templates-client.js` 与 `presets-store.js` 的跨客户端包状态单例（附跨束共享单测）；
   - 在 `omnimux/scripts/build-client.mjs` 为 Host 端生成无外部依赖的 `lib/featured-apps-data.js` 与 `lib/presets-catalog.js` 单真源构建产物（同步更新 `package.json` `"files"`、`sync-stable.sh` 与 `.gitattributes`），消除 `src/presets/tools.js` 对 `src/client/` 的目录倒挂并保持不向运行时泄漏 `devDependencies`。
2. 顺手清零迁移样式中全部 17 处未定义 DSW Token（`session-guide/styles.js` 14 处 + `presets/styles.js` 3 处，切换至上游 `dsw-token-allowlist.json` 已定义实体层与阴影 Token），将 `plugins/scripts/dsw-token-baseline.json` 压降至 `370` 且保持 `dsh-ui-kit` 与 `client-shared` 为 `0`。
3. 清理 `omnimux-inspiration/src/explore/templates/featured-apps-data.js` 跨插件薄壳与全部旧目录/路径引用，同步迁移调用方、测试与 QA/门禁脚本（保留 `session-guide/styles.js` 与 `presets/catalog.js` 相对路径段以延续 UI 规则门禁）。

## 2. 验证与门禁计划

- `@omnimux/client-shared` `tsc --noEmit` 与全部单元测试通过；
- `build:all`（15/15）、`bundle-lock.mjs` 二次构建确定性、`workspace-check.mjs --check` 与 `verify-public-boundaries.mjs` 通过；
- `verify-plugin-boundaries.mjs` 达到 `0/0`（5,700+ 文件零基线残留）；`verify-dsw-tokens.mjs` 下降至 `370/370`（`client-shared: 0`、`dsh-ui-kit: 0`）；`verify-no-cycles.mjs` 维持 `0`；
- `verify-test-standard-declarations.mjs`、`verify-fix-regression-test.mjs`、`auto-qa-gate.mjs --diff`、`release-check.mjs --all --allow-published`、`gitleaks` 与受影响插件及脚本测试全绿。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/explore/trending/trending.test.js` :: `trending: 下拉浮层底色不得依赖未定义 Token（透明菜单回归护栏）`
- `plugins/plugins/omnimux-inspiration/src/explore/trending/trending-sticky-styles.test.js` :: `styles: 卡片双按钮遵循跨主题 token/state 合同并保留紧凑几何`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `首次请求：同域相对路径、featured-first 合并、记录规范化、数组只读`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `失败不缓存：显式再次调用发起新请求并可成功`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `单调用者取消：仅自身 AbortError，不取消其他调用者与底层请求`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `代次交错：取消后重入是新请求，旧响应/失败/finally 不污染新代次`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `旧代次迟到失败不变成新调用者的错误`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `卸载：中止 in-flight、清空缓存、旧响应不写回`
- `plugins/plugins/omnimux-inspiration/src/explore/templates/creative-templates-client.test.js` :: `卸载清空已建立的成功缓存`
- `plugins/plugins/omnimux/src/client/composer-add/library-picker-direct.e2e.test.js` :: `没有可用会话时给出提示，不打开整页`
- `plugins/plugins/omnimux/src/client/presets/compiler.test.js` :: `*`

原断言与变更说明：
1. `trending.test.js` 与 `trending-sticky-styles.test.js`：由于 `session-guide/styles.js` 已彻底移除宿主未定义的 `--dsw-alias-bg-elevated` 并统一改用上游真实 Token `--dsw-alias-bg-layer-2` / `--dsw-alias-bg-layer-3`，对应字符串断言同步更新为直接校验该实体层 Token 链，同时保留并强化全文件零 `var(--dsw-alias-bg-elevated` 回归阻断断言，校验粒度只增不减。
2. `creative-templates-client.test.js`（7 条）与 `library-picker-direct.e2e.test.js`（1 条）：随共享模块迁入 `@omnimux/client-shared` 更新 `import` 路径后，将原有数组/对象计算下标读取等义改写为 `.at(...)` / `Map.get(...)`，业务断言完全不变。
3. `omnimux/src/client/presets/compiler.test.js`：随所属实现 `presets/compiler.js` 整体迁入 `@omnimux/client-shared` 更名为 `plugins/packages/client-shared/test/presets-compiler.test.mjs`，原有 4 条编译器单测断言原文完整保留。
