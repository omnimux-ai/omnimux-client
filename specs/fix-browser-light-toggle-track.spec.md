# 修复设置页开关轨道在跟随系统浅色模式下丢失底色与边框

关联 Issue：#1865

## 背景

`omnimux-browser` 扩展面板样式表 `extension/src/panel/styles.css` 遵循「`:root` 默认浅色，深色通过 `@media (prefers-color-scheme: dark)` 加 `:root:not([data-theme="light"])` 以及 `:root[data-theme="dark"]` 覆盖」的约定，且面板在默认「跟随系统（自适应）」模式下会移除 `data-theme` 属性。

然而 `.setting-toggle-control` 规则把基础配色写死为深色，仅通过 `:root[data-theme="light"]` 提供浅色覆盖。因此在默认的「跟随系统」且操作系统为浅色时，开启态开关（如图片悬浮栏、X 热度角标等）渲染为纯白轨道与纯白边框叠在白色卡片上，仅剩一颗悬空黑圆点；关闭态开关也显示深灰轨道而非浅色轨道。

## 假设

1. 将 `.setting-toggle-control`、`.setting-toggle-control > span`、`.setting-toggle-input:checked + .setting-toggle-control` 与 `.setting-toggle-input:checked + .setting-toggle-control > span` 四条基础规则统一改为浅色配色，使默认「跟随系统 + 系统浅色」与显式 `data-theme="light"` 共享同一套浅色真源。
2. 深色配色通过 `@media (prefers-color-scheme: dark)` 内 `:where(:root:not([data-theme="light"]))` 与显式 `:where(:root[data-theme="dark"])` 两条路径覆盖，使用 `:where(...)` 保持选择器特异性与基础规则及 `:focus-visible` 一致，避免深色激活态的聚焦外框被覆盖失效。
3. 保留既有 `panel-feature-switches.spec.ts` 所校验的 `.setting-toggle-control`、`.setting-toggle-control > span` 与 `.setting-toggle-input:checked + .setting-toggle-control > span` 声明与动画属性不变。

## 证伪方式

1. 在隔离 Chromium 加载 `extension/dist` 后，若在 `auto`（无 `data-theme`）+ `prefers-color-scheme: light` 下开启态开关的计算背景色或边框色不是 `rgb(9, 9, 11)`（或滑块不是 `rgb(255, 255, 255)`），或关闭态槽底不是 `rgb(226, 232, 240)`、边框不是 `rgb(203, 213, 225)`，则修复失败。
2. 若在 `auto` + `prefers-color-scheme: dark`、显式 `data-theme="light"` + 系统深色、显式 `data-theme="dark"` + 系统浅色任意一组中计算色值偏离对应主题预期，或开启态聚焦框失效，则主题覆盖假设失败。
3. 若既有 `panel-feature-switches.spec.ts`、`guard:popover` 或 `verify:dsw-tokens` 报错，则兼容性假设失败。

## 回归验证

### 跟随系统浅色模式下开关轨道丢边框与色值反转

- 输入范围：`auto`（无 `data-theme`）+ 系统浅色、`auto` + 系统深色、显式 `data-theme="light"` + 系统深色、显式 `data-theme="dark"` + 系统浅色四组组合，分别覆盖开启态（如图片悬浮栏）与关闭态（如 X 热度角标）开关。
- 性质：基础规则必须为浅色配色（关闭态槽底 `#e2e8f0` 边框 `#cbd5e1` 滑块 `#ffffff`，开启态槽底与边框 `#09090b` 滑块 `#ffffff`），深色配色仅在 `@media (prefers-color-scheme: dark)` 与 `:root[data-theme="dark"]` 下通过 `:where(...)` 覆盖，并保留 `:focus-visible` 聚焦框在深色覆盖之后。
- 属性用例：`plugins/plugins/omnimux-browser/extension/tests/panel-toggle-light-theme.spec.ts`
- 撤回后失败：将 `extension/src/panel/styles.css` 撤回至修复前提交运行 `vitest run tests/panel-toggle-light-theme.spec.ts`，退出码 1，3 项断言均失败（基础规则不匹配 `border: 1px solid #cbd5e1`、缺少 `:where(...)` 深色覆盖）；重建后运行真浏览器 E2E `toggle-light-theme.e2e.spec.ts` 退出码 1，断言 `auto + light` 关闭态实际为 `rgb(39, 39, 42)` 而非 `rgb(226, 232, 240)`。
- 恢复后通过：恢复 `styles.css` 并重建 Chrome/Firefox 扩展后，运行 `vitest run tests/panel-toggle-light-theme.spec.ts` 全部 3/3 通过（退出码 0），运行 `toggle-light-theme.e2e.spec.ts` 全部 1/1 通过（退出码 0）。
