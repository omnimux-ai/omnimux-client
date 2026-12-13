# Refactor Spec: Phase 3 Batch 3.2b — `omnimux-workflow` 剩余 187 处未定义 DSW Token 清零与全仓基线归零

Part of #875

## 1. 背景与目标

1. 在 Batch 3.2a 将非 `omnimux-workflow` 的 18 个插件与共享包未定义 `--dsw-*` 引用全部清零后，本批次基于 `plugins/scripts/dsw-token-allowlist.json`（453 个上游运行时合法 `--dsw-*` Token 真源，含 `design-platform.css` 亮暗两层定义），消除 `plugins/plugins/omnimux-workflow` 存量最后 **187 处（11 个源文件、40 个去重未定义 Token）** 未定义 `--dsw-*` 引用，以及 Director 构建/探针链中的同根兄弟引用：
   - 画布主题层（`src/canvas/theme/workbench-theme.css`、`src/canvas/theme/components.css`、`src/canvas/theme/comfyPage.css`）：将 `--dsw-alias-bg-{primary,secondary,tertiary,layer-0}`、`--dsw-alias-border{,-subtle,-hover,-strong,-focus}`、`--dsw-alias-{primary,control-primary,label-brand,on-accent,on-primary}`、`--dsw-alias-brand-purple` 及各类状态色与危险语义别名统一收口至上游真源 `--dsw-alias-bg-{base,module-platform,layer-1,layer-2,layer-3}`、`--dsw-alias-card-fill`、`--dsw-alias-border-{l1,l2,l3,l4,selected}`、`--dsw-alias-interactive-bg-hover{-solid}`、`--dsw-alias-brand-primary`、`--dsw-alias-label-{on-color,primary-foreground}`、`--dsw-alias-state-{done,error,success,warn}-primary` 与 `--dsw-alias-state-warn-label`；保持本地显式定义的 `--dsw-alias-bg-elevated` 合同不变。
   - 文本舞台（`src/canvas/components/text-stage/text-stage.css`）：主按钮对比组对齐 `--dsw-alias-button-primary-fill` / `--dsw-alias-button-primary-hover`（确保亮暗两层与 `--dsw-alias-label-primary-inverted` 对比度），行内代码前景色改用 `--dsw-alias-state-done-primary`（避开背景色 `--dsw-alias-markdown-inline-code`），悬停链接改用 `--dsw-alias-button-info-hover`。
   - 节点配置面板（`ConfigPanel/index.tsx`、`ConfigPanel/ModelCascadeMenu.tsx`）与工作流客户端页面（`src/client/styles.js`、`src/client/projects/promptNewProjectName.js`、`src/client/projects/folderStyles.js`）：统一至 `--dsw-alias-label-primary`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-done-primary`、`--dsw-alias-border-{l2,l3,l4}`、`--dsw-alias-bg-{base,layer-2}`；音频暗房封面与波形艺术色使用 `--dsw-alias-bg-presentation-stage` 与 `--dsw-static-violet-400`（保留 `exempt-ui03` 注释）。
   - Director 子模块及其构建/测量同源同步（`src/director/controls.css`、`src/director/services.ts`、`src/director/vendor/components/director-sequencer.tsx`、`scripts/build-director.mjs`、`plugins/scripts/director-acceptance-3289.mjs`）：将已删除的 `--dsw-alias-border` 与 `--dsw-alias-label-success` 同步迁至 `--dsw-alias-border-l2` 与 `--dsw-alias-state-success-primary`，确保生产 CSS 注入、Tailwind 色值收敛规则与真机边框探针使用同一规范边框 Token。
2. 通过 `node plugins/scripts/verify-dsw-tokens.mjs --update-baseline` 将 `plugins/scripts/dsw-token-baseline.json` 由 `187`（1 个包）压降至 **`0`（`entries: {}`，全仓 19 个插件与共享包均为 `0`）**，并在 `plugins/scripts/verify-dsw-tokens.test.mjs` 增加 `totalUndefined === 0` 与 `packagesWithBaselineUsage === 0` 防回归断言，同步重打 `build:all` 与 `bundle.lock.json`。

## 2. 验证与门禁计划

- `verify-dsw-tokens.mjs` 扫描 19 个包达到 `0/0`（`totalUndefined: 0`、`packagesWithBaselineUsage: 0`、`uiKitUndefined: 0`）且 `verify-dsw-tokens.test.mjs` 全绿；
- `build:all`（15/15）、`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`omnimux-workflow` 三项 `tsc --noEmit` 与全量单测/E2E 套件全部通过；
- `verify-stage-scroll-contract.mjs`、`verify-plugin-boundaries.mjs`（`0/0`）、`verify-no-cycles.mjs`（`0`）、`scan-ui-gates.mjs`、`guard-no-transparent-popover.mjs`、`verify-plugin-load.mjs`（15/15）、`verify-stage-contracts.mjs`（7/7）、`verify-package-files.mjs`、`verify-test-standard-declarations.mjs`、`auto-qa-gate.mjs --diff`、`release-check.mjs --all --allow-published`、`gitleaks`、`git diff --check` 全部通过；
- 无头 Chromium 注入真实上游 `design-platform.css` 验证迁移选择器在亮/暗双主题下计算色值非空、非透明且具备可读对比度。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/client/canvasLoadingState.test.mjs` :: `workbench-theme.css：同一套动效与排版，颜色走 --wb-* token`
- `plugins/plugins/omnimux-workflow/src/canvas/theme/selectionTheme.test.mjs` :: `REQ-WF-SELECTION-MARQUEE-PURPLE: 鼠标框选声明品牌视觉紫色 Token 且在深浅主题中自适应`
- `plugins/plugins/omnimux-workflow/src/canvas/theme/voicePickerTheme.test.mjs` :: `REQ-WF-VOICE-MODAL-SURFACE: 弹窗复用实体表面，外框和正文使用宿主语义 token`
- `plugins/plugins/omnimux-workflow/src/canvas/theme/voicePickerTheme.test.mjs` :: `REQ-WF-VOICE-MODAL-PORTAL-SCOPED: portal 下拉保留 CustomSelect 的实体表面`
- `plugins/plugins/omnimux-workflow/src/canvas/components/text-stage/textStageContract.test.mjs` :: `TextStage CSS 设计系统契约: 100% 消费 --dsw-* Token, 0 裸色硬编码, 32px 控件高基准`

原断言与变更说明：
1. `canvasLoadingState.test.mjs`（1 条）与 `selectionTheme.test.mjs`（1 条）：随 `workbench-theme.css` 将未定义的 `--dsw-alias-brand-purple` 迁移至上游真实紫色语义令牌 `--dsw-alias-state-done-primary`，同步更新对应 Token 正则断言，同时完整保留 `#cfc7ff` / `#7961f2` / `#978fd8` 回退值及全部动效/单色选中框约束。
2. `voicePickerTheme.test.mjs`（2 条）：`BORDER_CHAIN` 从已废弃未定义回退链 `var(--dsw-alias-border, var(--dsw-alias-border-l2))` 收敛为上游真实 Token `var(--dsw-alias-border-l2)`，并更新外框提示文案；其余结构、无裸色、无半透明浮层断言全数保留。
3. `textStageContract.test.mjs`（1 条）：随 `text-stage.css` 将未定义 `--dsw-alias-primary` 迁至上游真源 `--dsw-alias-brand-primary`（按钮底色改用 `--dsw-alias-button-primary-fill`），同步更新 `includes('--dsw-alias-brand-primary')` 检查，仍强制零 `--omx-*` 与零无保护裸色硬编码。
