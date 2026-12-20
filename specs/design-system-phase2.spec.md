# DESIGN.md v3.0 Phase 2：动态强调色、光学材质、原语与门禁升级

> 关联工单：#1089

本规格将根目录 [DESIGN.md](../DESIGN.md)（v3.0.0）§11.3 中列为规划中的 Phase 2 能力落地到 `plugins/packages/dsh-ui-kit` 与客户端静态门禁：

1. 在 `plugins/packages/dsh-ui-kit/src/theme/` 新增 `--omnimux-accent-*` 动态强调色层（默认 `indigo` 电光紫靛 Light `#4F46E5` / Dark `#B0B2FF`，含 `sky`、`mint`、`coral` 三套同标准预设与偏好持久化接缝）和 `--omnimux-surface-l1-*` 光学磨砂材质层（内置 `prefers-reduced-transparency` 降级）。
2. 在 `motion/tokens.ts` 与 `IconSwap.module.css` 接入 `--omnimux-motion-ease-spring`（CSS `linear()` 320ms）与统一减弱动效透明度过渡；升级 `Button`、`Tabs`、`Badge`、`PageHeader`、`ComposerCard`、`MediaCard` 以实现 Pill 主操作胶囊、Tonal 次级变体、暗房 `ink` 变体、无硬框语义徽章、可选 `surface="glass"` 与同心圆角托盘。
3. 升级 `plugins/scripts/guard-no-transparent-popover.mjs` 区分 L1 光学磨砂玻璃白名单与 L2 高可读浮层禁令（L2 容器即使携带 `data-omnimux-surface="l1-glass"` 也不可绕过），并同步对齐 `guard-ui-formatter.mjs`、`guard-ui-rules.mjs`、`scan-ui-gates.mjs` 到根目录 `DESIGN.md` 新章节号，清除 `UI05` 中指向退役 `--dsw-alias-bg-elevated` 的修复建议。
4. 同步更新 `DESIGN.md` 与 `plugins/packages/dsh-ui-kit/README.md`，补齐对比度与交互单测及真实无头 Chromium 端到端测试。

## 假设

1. **纯 CSS 双主题级联与零裸色约束可共存**：将 `--omnimux-accent-*` 与 `--omnimux-surface-l1-*` 的原始色值集中封装在 `src/theme/*.ts` 并经 `injectCss()` 注入，通过 `:root[data-omnimux-accent="<id>"] body[data-ds-dark-theme]` 等高优先级选择器覆盖，即可在零 JS 明暗分支、且满足 `kit-export.test.js`（`.module.css` 与 `.tsx` 零裸色）的前提下完成双主题动态切色。
2. **向后兼容的胶囊化与阻尼弹簧不会破坏现有组件契约**：为 `Button` 的 `primary`、`ink`、`tonal`、`danger` 及非复合 `ghost` 启用 `9999px` 与 `corner-shape: round`，保留 `secondary`、`outline`、`iconOnly` 既有几何与复合卡片 `.composite` 保护、保留 `Button.pressed.test.js` 精确选择器与 `Toolbar.layout.e2e.test.js` 的 48px 高度契约，可兼容全仓现有消费方与单测。
3. **L1/L2 门禁分离保持不可绕过**：在 `guard-no-transparent-popover.mjs` 中为 L1 悬浮导航 Chrome 建立独立显式白名单，并校验背景密度与 `prefers-reduced-transparency` 回退；只要选择器命中任何 L2 浮层词或画布卡片类，即使附加 L1 属性仍触发阻断性 `POPOVER_NO_BACKDROP_BLUR`。

## 证伪方式

1. 若 `accent.test.js` 测得任意预设在 Light 或 Dark 下 `solid/onSolid` 或合成后 `onContainer` 对比度低于 `4.5:1`，或真实 Chromium 中切换 `data-omnimux-accent` 在 `body[data-ds-dark-theme]` 下未返回预期暗色 RGB，则假设 1 被推翻。
2. 若 `dsh-ui-kit` 全量单测/E2E（含 `Button.layout.e2e.test.js`、`Button.pressed.test.js`、`Toolbar.layout.e2e.test.js`、`phase2-primitives.e2e.test.js`）或跨包 `build:all`、`typecheck`、`verify:dsw-tokens` 出现回归失败，则假设 2 被推翻。
3. 若 `guard-no-transparent-popover.test.mjs` 中给 `.omnimux-sample-menu[data-omnimux-surface="l1-glass"]` 或 `.wf-video-param-popover[data-omnimux-surface="l1-glass"]` 附加 `backdrop-filter` 未被 `FATAL` 拦截，或无降级回退的裸 L1 模糊规则被放行，则假设 3 被推翻。
4. 可执行验证命令：`corepack pnpm --dir plugins --filter dsh-ui-kit run check`、`corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins run typecheck`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run test:popover`、`corepack pnpm --dir plugins run test:ui`、`node --test plugins/scripts/guard-ui-design.test.mjs plugins/scripts/scan-ui-gates.test.mjs plugins/scripts/verify-agents-md.test.mjs plugins/scripts/verify-anti-slop.test.mjs`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract, ux-paradigm
- 决策边界：在不修改只读上游 `app/deepseek-harness` 且不新增运行时 `--dsw-*` 幽灵 Token 的前提下，为 `plugins/packages/dsh-ui-kit` 扩展 `--omnimux-accent-*`、`--omnimux-surface-l1-*`、`--omnimux-motion-ease-spring` 与光学/胶囊原语接口，并同步调整客户端 UI 门禁规则，确保全量测试与公开仓边界门禁通过。

### 对标 1：VoltAgent/awesome-design-md

- 来源：VoltAgent/awesome-design-md
- 固定版本：f263c872e7ca1d41581cfee762df0017ce9018cc
- 证据引用：https://github.com/VoltAgent/awesome-design-md/blob/f263c872e7ca1d41581cfee762df0017ce9018cc/design-md/apple/DESIGN.md
- 证据等级：source-read
- 许可证核验：MIT（仅吸收分层规范与材质语义组织方式，零第三方代码或视觉资产复制）
- 借鉴点：采用中性实体画布、磨砂悬浮导航与高可读浮层三级材质分离，并把强调色限制在主行动、选中态与焦点环等低面积交互角色。
- 不采用及原因：不照搬面向营销展示页的大字号海报版式或全屏背景光斑；本仓为高密度桌面生产力工作台，需维持 32px 控件高度与单行工具栏。
- 反面样本或已知限制：纯文档方法论未覆盖静态代码门禁与 `prefers-reduced-transparency` 回退校验，须由本仓 `guard-no-transparent-popover.mjs` 与 `materials.ts` 补齐机检守卫。

### 对标 2：DeepSeek Harness ui-theme

- 来源：app/deepseek-harness/packages/client/ui-theme
- 固定版本：741a7ae1a55f760398cf93ae3fd9dbd97cb07e90
- 证据引用：app/deepseek-harness/packages/client/ui-theme/src/styles/corner-shape.css
- 证据等级：source-read
- 许可证核验：本仓上游只读子模块（直接消费运行时 453 个 --dsw-* Token 与 body[data-ds-dark-theme] 级联，不改上游源码）
- 借鉴点：复用宿主注入的 `corner-shape: superellipse(1.5)` 全局连续曲率与 `body[data-ds-dark-theme]` 暗色属性选择器，并对 `9999px` 胶囊与 `50%` 正圆显式声明 `corner-shape: round`。
- 不采用及原因：不通过 `ctx.theme.overrideTokens()` 或私有 CSS 劫持改写上游 `--dsw-*` 变量，避免升级子模块时出现令牌漂移或破坏对话主区可读性。
- 反面样本或已知限制：上游浅色模式下 `--dsw-alias-bg-layer-1/2/3` 计算值均为 `#ffffff`，直接使用会造成白叠白，须在 `dsh-ui-kit` 托盘与分段轨道中显式改用 `--dsw-alias-card-fill` 与 `--dsw-alias-bg-module-platform`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保持现有 8px 圆角与静态 `--dsw-*` 颜色，零导出面变更 | 无法落实已确认的电光紫靛动态强调色、L1 光学磨砂导航与阻尼弹簧交互，且 `UI05` 仍提示已退役幽灵 Token | 业务插件会继续各自手写裸色与临时磨砂样式，绕过门禁造成明暗对比度退化 | 放弃 |
| 方案 B（dsh-ui-kit --omnimux-* 语义层与门禁双轨升级） | 单一真源收口动态强调色、L1 材质与弹簧动效；严格区分 L1/L2 门禁并保持向后兼容 | 触及 `dsh-ui-kit/src/index.ts` 公共导出面与门禁脚本，需补齐跨包构建、对比度与 Chromium E2E 回归 | 若将 L1 白名单过宽或漏判暗色选择器优先级，会导致浮层透底或切色失效；通过故障注入与真实浏览器矩阵封堵 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一动态预设在 Light/Dark 任一宿主底面上不满足 WCAG AA `4.5:1`，或 `Button`/`Tabs` 既有布局契约回归失败，或 L2 浮层可通过附加 `data-omnimux-surface="l1-glass"` 绕过 `POPOVER_NO_BACKDROP_BLUR`。
- 最小实验：先完成 `dsh-ui-kit` 构建与 `accent.test.js`、`guard-no-transparent-popover.test.mjs`、`phase2-primitives.e2e.test.js` 验证，再执行全插件 `build:all`、`typecheck` 与无头浏览器截图巡检。
- 原创与许可证声明：全部新增代码与样式均为本仓原创实现，未复制第三方源码或视觉资产；无新增第三方依赖。

## 旧标准变更

- `plugins/scripts/guard-ui-design.test.mjs` :: `UI01: 拦截原生 <button> 控件并附带 design.md 修复引导`
  - 原断言：用例标题及断言要求 `out.permissionReason` 包含旧小写引用 `[design.md](design.md)`。
  - 变更理由：Phase 1（PR #1087）已在仓库根目录落地权威设计真源 `DESIGN.md`（v3.0.0），Phase 2 同步将门禁诊断与修复引导从旧小写 `design.md` 更新为 `[DESIGN.md](DESIGN.md)`，用例标题与断言同步对齐。
  - 新期望证据：同文件改写为 `UI01: 拦截原生 <button> 控件并附带 DESIGN.md 修复引导`，断言 `out.permissionReason.includes('[DESIGN.md](DESIGN.md)')` 且拦截决策仍为 `deny`（本地 `node --test plugins/scripts/guard-ui-design.test.mjs` 通过）。

- `plugins/scripts/guard-ui-design.test.mjs` :: `UI02: 拦截内联业务样式属性`
  - 原断言：断言 `out.permissionReason` 包含旧小写引用 `[design.md](design.md)`。
  - 变更理由：根目录设计真源已更名为 `DESIGN.md`（v3.0.0），诊断引导须指向真实存在的文件路径。
  - 新期望证据：保持 `permissionDecision === 'deny'` 与 `UI02` 规则码断言，引用断言更新为 `out.permissionReason.includes('[DESIGN.md](DESIGN.md)')`（本地 `node --test plugins/scripts/guard-ui-design.test.mjs` 通过）。
