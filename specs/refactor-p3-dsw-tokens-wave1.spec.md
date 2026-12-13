# Refactor Spec: Phase 3 Batch 3.2a — 一级页滚动契约去 `--dsw-bg` 矛盾与非 `workflow` 7 插件未定义 DSW Token 清零

Part of #875

## 1. 背景与目标

1. 消除 `plugins/scripts/verify-stage-scroll-contract.mjs` 与 `plugins/scripts/verify-dsw-tokens.mjs` 之间的规则自相矛盾：
   - 将 `CANONICAL_STICKY` 真源的 `background:var(--dsw-alias-bg-base, var(--dsw-bg, #111215));` 收敛为 `background:var(--dsw-alias-bg-base, #111215);`；
   - 同步更新全部 7 个登记一级页（`omnimux-assets`、`omnimux-market`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-social`、`omnimux-workflow/src/client/styles.js`、`omnimux-influencer`）与 `omnimux-products` 的 `.omx-stage-sticky` 声明，并移除不再需要的局部 `--dsw-bg: var(--dsw-alias-bg-base)` 变通赋值。
2. 基于 `plugins/scripts/dsw-token-allowlist.json`（453 个上游运行时合法 `--dsw-*` Token 真源），逐一清理非 `omnimux-workflow` 7 个插件（`omnimux` 7 文件 47 处、`omnimux-assets` 2 文件 17 处、`omnimux-clip` 3 文件 11 处、`omnimux-inspiration` 3 文件 32 处、`omnimux-market` 2 文件 51 处、`omnimux-products` 1 文件 8 处、`omnimux-viewer` 2 文件 16 处）全部 182 处未定义 `--dsw-*` 引用：
   - 严格区分值类型：将完整 `box-shadow` 复合令牌 `--dsw-shadow-lv1` / `--dsw-shadow-lv2` / `--dsw-shadow-lv3` 整体替换 `box-shadow` 值（不拼偏移量），代码字体改用 `--dsw-font-markdown-code-font-family`；
   - 语义别名对齐 `--dsw-alias-bg-base` / `--dsw-alias-bg-layer-{1,2,3}` / `--dsw-alias-border-{l1,l2,l3,selected}` / `--dsw-alias-interactive-bg-{hover,active}` / `--dsw-alias-bg-mask-3` / `--dsw-alias-label-{primary,secondary,on-color}` / `--dsw-alias-state-{error,warn,success,business}-primary`；
   - `omnimux-clip/src/client/store/timelineTypes.js` 视频花字默认预设色直接保留 `#ffe566` / `#ff4d6d` 并按 UI03/UI10 注释标识。
3. 通过 `node plugins/scripts/verify-dsw-tokens.mjs --update-baseline` 将 `plugins/scripts/dsw-token-baseline.json` 由 `370`（8 个包）压降至 **`187`（仅余 `omnimux-workflow` 1 个包，Batch 3.2b 跟进；其余 18 个插件与共享包全清零）**，并同步重打 `build:all` 与 `bundle.lock.json`。

## 2. 验证与门禁计划

- `verify-stage-scroll-contract.mjs` 与 `verify-stage-scroll-contract.test.mjs` 通过；
- `verify-dsw-tokens.mjs` 扫描 19 个包达到 `187/187`（仅 `omnimux-workflow` 1 包，其余全 `0`）；
- `build:all`（15/15）、`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`verify-plugin-boundaries.mjs`（`0/0`）、`verify-no-cycles.mjs`（`0`）、`scan-ui-gates.mjs`（`0`）、`guard-no-transparent-popover.mjs`（`0`）、`verify-plugin-load.mjs`（15/15）、`verify-stage-contracts.mjs`（7/7）、`verify-package-files.mjs`（15/15）、`verify-test-standard-declarations.mjs`、`auto-qa-gate.mjs --diff`、`release-check.mjs --all --allow-published`、`gitleaks` 全部通过；
- 全部 10 个受影响插件单测/E2E 套件、两项 TS `typecheck`（`omnimux-market`、`omnimux-viewer`）及更新的独立 spec 全部通过。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `carries one of the five restrained dark washes, chosen from the row id`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `inverts both corner plates on hover, with no brand hue anywhere in the cluster`
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `paints the bar with label tokens only: no brand hue, no literal colour`
- `plugins/plugins/omnimux-assets/src/client/CloudCategoryRow.test.js` :: `styles single row layout strictly using design tokens without raw hex or rgba literals`
- `plugins/plugins/omnimux-inspiration/src/client/sticky-background.e2e.test.js` :: `sticky navigation keeps an opaque default and honors both theme layers`
- `plugins/plugins/omnimux-inspiration/src/client/styles.test.js` :: `floats at the top of the window instead of taking a row in the content area`
- `plugins/plugins/omnimux-market/tests/e2e/skill-chip-compact.spec.js` :: `E2E icon 档悬停手感优化：图标切换为移除叉号并提供直观反馈`
- `plugins/plugins/omnimux-products/tests/e2e/product-media-preview-zoom.spec.js` :: `AC-103: styles.js declares all required styles with official design tokens`
- `plugins/plugins/omnimux-social/src/client/ui-audit-p0.test.js` :: `maintains zh/en locale parity, removes banned jargon, and enforces CSS P0 foundation contracts`
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 图像生成浮层面板取消透明效果并具备不透明实体底色 (AC-1 & AC-2)`
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `契约验证: 底部胶囊条触发按钮与激活态选项卡具备实体兜底底色 (AC-2)`
- `plugins/plugins/omnimux-viewer/src/media-viewer/cascade-panel-opaque.e2e.test.js` :: `防御性安全门禁: 全量检查 styles.js 中无裸用未兜底的 var(--dsw-alias-bg-elevated)`
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-config-controls.e2e.test.js` :: `Step 3: 分段控制器（Track & Pill）对齐 design.md §2.2`
- `plugins/plugins/omnimux/src/client/composer-quick-shortcuts/styles.test.js` :: `样式表引用的宿主主题 Token 必须真实存在（防宿主升级后静默改名）`
- `plugins/plugins/omnimux/tests/e2e/composer-shortcut-model-picker.e2e.test.mjs` :: `AC-2 & AC-3: 接入方案 B 模型选择器：默认显示立体「模型」按钮，点击弹出浮层面板`

原断言与变更说明：
1. `CloudAssetsView.test.js`（3 条）与 `CloudCategoryRow.test.js`（1 条）：原有 `var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-layer-2))` 与 `var(--dsw-alias-border)` 均为冗余未定义包装/旧边框名；清除未定义别名后统一校验上游真实 Token `var(--dsw-alias-bg-layer-2)` 与 `var(--dsw-alias-border-l2)`，同时保留无裸色、无品牌色与结构交互全部断言。
2. `sticky-background.e2e.test.js`（1 条）与 `ui-audit-p0.test.js`（1 条）：随 `CANONICAL_STICKY` 从 `var(--dsw-alias-bg-base, var(--dsw-bg, #111215))` 收敛为 `var(--dsw-alias-bg-base, #111215)`，更新对应契约断言并验证暗/亮两层 `--dsw-alias-bg-base` 计算样式及整表零 `--dsw-bg` 残留，校验严格度只增不减。
3. `omnimux-inspiration/src/client/styles.test.js`（1 条）、`skill-chip-compact.spec.js`（1 条）、`product-media-preview-zoom.spec.js`（1 条）、`media-config-controls.e2e.test.js`（1 条）与 `composer-shortcut-model-picker.e2e.test.mjs`（1 条）：随样式表把未定义的 `--dsw-alias-bg-elevated`、`--dsw-alias-label-danger`、`--dsw-alias-state-success` 替换为上游真源 `--dsw-alias-bg-layer-2`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-success-primary`，同步更新字符串/正则校验。
4. `cascade-panel-opaque.e2e.test.js`（3 条）：随 `omnimux-viewer/src/media-viewer/styles.js` 将 7 处浮层规则的 `var(--dsw-alias-bg-elevated, #1c1c1f)` 改为 `var(--dsw-alias-bg-layer-2, #1c1c1f)`，将原全文件 `--dsw-alias-bg-elevated` 正则重命名为明确禁止 `--dsw-alias-bg-elevated` 残留并逐条校验全部 7 个浮层/触发器/胶囊规则带 `#1c1c1f` 实体兜底（避免误伤同文件中本已使用无兜底 `--dsw-alias-bg-layer-2` 的常规非浮层浅色兼容规则）。
5. `composer-quick-shortcuts/styles.test.js`（1 条）：原用例因样式表尚含 `--dsw-alias-state-success` 与 `--dsw-alias-bg-elevated` 而内置 `ALLOWED_SEMANTIC_TOKENS` 白名单豁免；本次消除两项未定义 Token 后直接删除白名单，要求全部引用 Token 100% 命中上游宿主真源，校验显著收紧。
