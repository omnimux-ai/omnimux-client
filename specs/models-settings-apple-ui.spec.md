# 模型设置页 Apple macOS UI 规范精修与 dsh-ui-kit Switch 原语

- Issue：[#1216](https://github.com/omnimux-ai/omnimux-client/issues/1216)
- 目标：依据 Apple Human Interface Guidelines（Settings / Toggles / Lists and tables）与仓库 [DESIGN.md](../DESIGN.md)（v3.0.0），在 `plugins/packages/dsh-ui-kit` 新增可复用 `Switch` 原语，并将 `plugins/plugins/omnimux` 的模型设置页（`ModelsSettingsCard`、`CatalogSyncPanel`、`RuntimeModeSection` 及共享 `.omnimux-models-card` 样式）升级为统一的 macOS Inset Grouped 分组表单。
- 关联契约：[DESIGN.md](../DESIGN.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)、[dsh-ui-kit README](../plugins/packages/dsh-ui-kit/README.md)
- 交互演示：[models-settings-apple-ui-demo.html](../ui-demo/models-settings-apple-ui-demo.html)

## 假设

1. 在 `plugins/packages/dsh-ui-kit` 新增 `Switch`（`role="switch"`、`aria-checked`、`corner-shape: round`、轨道消费 `--omnimux-accent-solid`、滑块消费 `--omnimux-motion-ease-spring` 与 `--omnimux-motion-dur-spring`、`prefers-reduced-motion` 折叠过渡、`::after` 扩展纵向热区至 `>= 40px`）可消除「输入框可见模型」在分组卡片内嵌套 7 个带高亮白框 `SelectableTile` 的双重描边问题，同时满足 `DESIGN.md` §3.2 与 §7.1 对 Switch 的既定契约。
2. 将「输入框可见模型」行改为无边框行 + 内缩发丝线分隔（`inset-inline: 16px`）、模型名称左置 `<label htmlFor>` 与 `Switch` 右置对齐，将 `models.composerHint` 下沉至分组卡片下方作为脚注，并将 `models.composerKeepOne` 拆分为独立 `composerError`（`role="alert"`）紧跟该分组显示，可在保留既有全部可见模型与最少保留 1 项逻辑的前提下显著降低视觉噪声并保证就近反馈。
3. 将 `CatalogSyncPanel` 状态行纳入 `.omnimux-models-card__group-card`，左侧上下排布标签与 `tabular-nums` 时间戳、右侧放置自适应宽度的 `tonal` 小按钮（`立即同步`），并将 `.omnimux-models-card__group-card` 切换至 `--dsw-alias-card-fill`（保留 `--dsw-alias-bg-layer-2` 回退兼容既有测试夹具）、说明与分组标题提升至 `--dsw-alias-label-secondary`、分组间以 `28px` 留白替代全宽 `border-top`，可同步修复浅色模式白叠白、浅色文字对比度不足与按钮被拉伸的缺陷。
4. 将上方「模型服务」区的 Cloud 状态横幅、分段切换器、CLI 卡片壳与提供商表单统一对齐 `16px` Inset Grouped 圆角与 `--dsw-alias-card-fill` / `--omnimux-accent-*` 选中态语义，同时保留全部既有 class 名与 `data-*` 选择器（`.omx-cloud-banner`、`.omx-segmented-tabs`、`.omx-tab-btn`、`.omnimux-settings-savebar`、`data-section`、`data-unavailable-hint`），可在不破坏任何现有 E2E 契约的前提下实现整页一致的 macOS 设置质感。

## 证伪方式

1. 若 `corepack pnpm --dir plugins/packages/dsh-ui-kit run check`（`typecheck && build && test`）、`corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs` 或 `node scripts/workspace-check.mjs --check` 任一失败，则共享包导出、类型或工作区元数据假设不成立。
2. 若 `corepack pnpm --dir plugins --filter omnimux test`、`models-settings-default-mode.e2e.test.mjs` 或新增 `models-settings-apple-ui.e2e.test.js`（覆盖 Switch 渲染与切换、最少保留 1 项就近报错、同步卡片包裹与按钮宽度、亮/暗双主题及 `390px` 窄屏零溢出与零中点、零控制台报错）任一失败或出现未分类 skip，则行为与兼容假设不成立。
3. 若 `verify:dsw-tokens`（`dsh-ui-kit` 保持 0 未定义引用）、`guard:popover`、`test:ui`、`lint:i18n`、`verify:stages`、`check:boundaries` 或 `verify:decision-research` 任一失败，则规范与门禁假设不成立。
4. 若真实 Chromium 渲染截图（`ui-demo` 与打包后的 `ModelsSettingsCard`）在亮/暗主题或 `390px` 窄屏下出现横向溢出、对比度不足、控件裁切、嵌套白框或错位，则视觉假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：本次改动范围限定在 `plugins/packages/dsh-ui-kit` 新增 `Switch` 导出与文档、`plugins/plugins/omnimux/src/client/` 的 `ModelsSettingsCard.jsx`、`RuntimeModeSection.jsx`、`index.js`、`styles.js` 及关联测试与演示文档；不改动 `app/deepseek-harness` 子模块、Host 路由与配置 Schema，不引入新运行时依赖或二进制媒体。

### 对标 1：Apple Human Interface Guidelines（macOS Settings、Toggles、Lists and tables）

- 来源：Apple Developer Human Interface Guidelines
- 固定版本：Settings 2024-06-10 / Toggles 2024-03-29 / Lists and tables 2023-06-21
- 证据引用：https://developer.apple.com/design/human-interface-guidelines/settings ; https://developer.apple.com/design/human-interface-guidelines/toggles ; https://developer.apple.com/design/human-interface-guidelines/lists-and-tables
- 证据等级：official-doc
- 许可证核验：仅参考公开交互与信息层级准则，未复制任何代码、图标或视觉资产（本仓实现均为原创）。
- 借鉴点：macOS `GroupedFormStyle` 表单采用单一圆角容器包裹多行设置项，行间使用内缩发丝线而非嵌套独立方框；分组说明置于卡片下方作为脚注；成组布尔开关采用清晰左文右控件对齐、非仅靠颜色区分状态（滑块位移加轨道填色），并提供统一弹窗按钮右缘对齐基线。
- 不采用及原因：不照搬 macOS 原生 System Blue 固定配色、SF Symbols 图标或系统窗体工具栏chrome；按 `DESIGN.md` v3.0 权威优先级，强调色统一消费 `--omnimux-accent-*`（默认 `indigo`），组件遵循 `dsh-ui-kit` 与宿主 `--dsw-*` 变量级联。
- 反面样本或已知限制：Apple Guidelines 建议在已有 checkbox 的 macOS 界面中谨慎替换为 switch，但本页面当前并非原生复选框列表，而是将多行 `SelectableTile` 边框卡片误塞进分组容器；改用列表行 + 轻量 `Switch` 更符合分组表单行高一致与视觉减法原则。

### 对标 2：DeepSeek Harness 上游壳层原语与插件管理页

- 来源：app/deepseek-harness（固定子模块）
- 固定版本：42235f1263a2e7bd2e07617d27f498dcbb77a261
- 证据引用：app/deepseek-harness/packages/client/ui-primitives/src/client/Switch.tsx ; app/deepseek-harness/packages/client/ui-primitives/src/client/Switch.module.css ; app/deepseek-harness/packages/client/ui-plugin-manager/src/client/PluginManagerPage.module.css
- 证据等级：source-read
- 许可证核验：只读参考上游宿主契约与样式Token用法，未修改子模块或复制源码至 `dsh-ui-kit`。
- 借鉴点：参考宿主 `Switch` 的 `36px x 20px` 胶囊轨道、`16px` 圆形滑块、`corner-shape: round` 防压扁写法与基于 `aria-checked` 的纯属性样式驱动（保证读屏态与视觉态单一真源），以及 `--dsw-alias-switch-thumb` 等真实宿主令牌。
- 不采用及原因：不直接消费宿主内部 `Switch.tsx` 的黑白 `--dsw-alias-brand-primary` 与 `120ms ease` 过渡，因为 `DESIGN.md` v3.0 §3.2 与 §7.1 明确要求 `dsh-ui-kit` 开关轨道消费 `--omnimux-accent-solid`、滑块使用 `320ms ease-spring` 并支持 `::after` 扩展纵向热区与 `prefers-reduced-motion` 降级；同时不复写宿主插件管理页外壳。
- 反面样本或已知限制：宿主 `Switch` 未扩展不可见点击热区，在密集设置行内仅 `20px` 高，触控与快速点击容错偏小；且在深色模式下 `--dsw-alias-brand-primary` 为纯白，批量 7 行同屏会造成过强视觉刺激。

### 对标 3：omnimux-ai/omnimux-client 现有基线与 InsetGroup 先例

- 来源：omnimux-ai/omnimux-client
- 固定版本：4289d3faa / d45b12bf4
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux/src/client/ModelsSettingsCard.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/4289d3faa/plugins/plugins/omnimux/src/client/styles.js ; https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/PanelPrimitives.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d45b12bf4/plugins/plugins/omnimux-bots/src/client/styles.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0-only（本仓既有代码，原位增量改进）。
- 借鉴点：复用 PR #1204（`d45b12bf4`）在 `omnimux-bots` 已落地的 Inset Grouped 视觉语言（`--dsw-alias-card-fill` 托盘、`--dsw-alias-border-l1` 细边、`::before` 内缩 `inset-inline` 发丝线分隔行以及分组脚注）。
- 不采用及原因：不把 `omnimux-bots` 的 `PanelPrimitives.jsx` 强耦合进 Hub 或引入多余跨插件依赖，也不改写 `SelectableTile`（避免影响其他潜在复选卡片场景及其既有契约测试）。
- 反面样本或已知限制：既有 `styles.js` 的 `.omnimux-models-card__group-card` 使用 `--dsw-alias-bg-layer-2` 导致浅色模式 `#ffffff` 叠 `#ffffff`，且说明/分组标题使用 `--dsw-alias-label-tertiary`（浅色 `3.71:1` 低于 WCAG AA `4.5:1`）。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅调弱 `SelectableTile` 边框） | 无需新增共享包导出 | 仍保留 7 张独立内嵌圆角卡结构，无法解决浅色白叠白、对比度不足、未分组同步行与按钮拉伸，也违背 `DESIGN.md` 对 Switch 契约的规划 | 多模型列表（7 项以上）仍呈重复方块墙，且改 `SelectableTile` 可能破坏其卡片式选中契约 | 放弃 |
| 方案 B（推荐方案：`dsh-ui-kit` 新增 `Switch` + Apple Inset Grouped 表单重构） | 一次补齐共享组件库缺失的 `Switch` 原语；彻底消除卡片嵌套、浅色白叠白与文字对比度不足；统一目录同步与上方「模型服务」视觉层级并保留全部选择器契约 | `dsh-ui-kit` 增加 1 个公开导出，需走 `L2-Heavy` 调研、重新构建并刷新 `bundle.lock.json` 与同步现有测试桩 | 若忘记保留 `--dsw-alias-bg-layer-2` 回退或忘记调用 `ensureAccentTokens()`，旧测试夹具或首次挂载环境可能丢失底色或强调色变量 | 采用 |
| 方案 C（重写整个插件配置外壳与导航页签） | 可同时改造宿主层留白与页签交互 | 涉及宿主只读边界与跨包大量回归，超出本次单页 UI 优化目标 | 违背 `app/deepseek-harness` 只读约束与最小改动原则 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一 `dsh-ui-kit` 或 `omnimux` 构建/单测/E2E 失败、`verify:dsw-tokens` 报告未定义 Token、`guard:popover` / `test:ui` / `lint:i18n` / `verify:decision-research` 检出违规，或渲染截图在亮/暗主题、`390px` 窄屏出现溢出与对比度问题。
- 最小实验：先在 `ui-demo/models-settings-apple-ui-demo.html` 完成亮/暗双主题、`1440x900` 与 `390x844` 的 `ui-gate.mjs` + `copy-lint.mjs` 验证及截图实看，再实施 `dsh-ui-kit/src/switch/` 与 `ModelsSettingsCard` 改动并跑真实打包后的 Chromium E2E 探针。
- 原创与许可证声明：本规格、交互演示、`dsh-ui-kit/src/switch/*`（MIT）及 `plugins/plugins/omnimux` 改动（AGPL-3.0-only）均为本仓原创编写，未复制第三方源码或视觉资产。

## 回归验证

### 模型设置页样式修复（保存条不透明、下拉触发器表面、禁用单层透明与窄窗格换行）

- 输入范围：`ModelsSettingsCard` 在亮/暗双主题、桌面 `960px` / 窄桌面窗格 `420px` / 窄屏 `390px` 与只读 `writable: false` 模式下渲染，并包含脏草稿触发吸底保存条的状态。兄弟路径已排查 `FfmpegSettingsSection`、`ReferenceStorageSection`、`ScenarioSelection`（仅 `ModelsSettingsCard` 使用 `__row-main` / `__row-body`，`ScenarioSelection` 同步受益于 `[aria-haspopup="listbox"]` 选择器），并一并补齐 `.omx-tab-btn.active` 与 `.omx-agent-card.selected` 悬停/按压态优先级（`0,5,0` 覆盖 `dsh-ui-kit` ghost 按钮 `0,4,0`）。
- 性质：分组下拉框触发器（`[aria-haspopup="listbox"]`）在暗色为 `#2c2c2e`（`rgb(44, 44, 46)`）、亮色为 `#ffffff`（`rgb(255, 255, 255)`）；脏状态吸底保存条为不透明 `--dsw-alias-bg-layer-2`（暗色 `rgb(44, 44, 46)`）；只读禁用开关行外层保持 `opacity: 1`、标签 `0.48`、开关自身 `0.45`（不双重叠加）；`420px` 窄桌面窗格与 `390px` 窄屏下零横向溢出。
- 属性用例：`plugins/plugins/omnimux/src/client/models-settings-apple-ui.e2e.test.js`
- 撤回后失败：在提交 `bab8fcc67495` 隔离撤回 `plugins/plugins/omnimux/src/client/styles.js` 至 `b30b90dba` 后运行 `node --test plugins/plugins/omnimux/src/client/models-settings-apple-ui.e2e.test.js`，退出码 `1`（fail 1）：`AssertionError [ERR_ASSERTION]: dark mode listbox trigger must use --dsw-alias-bg-layer-2`，实际 `rgb(35, 35, 36)`，预期 `rgb(44, 44, 46)`。
- 恢复后通过：恢复 `HEAD` 的 `plugins/plugins/omnimux/src/client/styles.js` 后执行同一命令，退出码 `0`（tests 1, pass 1, fail 0, 1112.9ms）。

### dsh-ui-kit Switch sm 尺寸纵向热区不足 40px

- 输入范围：`plugins/packages/dsh-ui-kit/src/switch/Switch.module.css` 中 `size="default"`（`36x20`）与 `size="sm"`（`32x18`）两种开关规格及其伪元素点击热区与减弱动态规则。
- 性质：`Switch` 的 `size="sm"` 规格必须通过 `.sm::after { inset: -11px -4px; }` 将纵向可点击热区扩展至 `40px`（`18 + 22`），与 `README.md` 契约一致；同步精简 `prefers-reduced-motion` 下被覆盖的冗余 `translateX(0)` 选择器并重建 `lib/index.js`。
- 属性用例：`plugins/packages/dsh-ui-kit/src/switch/Switch.test.js`
- 撤回后失败：在提交 `bab8fcc67495` 隔离撤回 `plugins/packages/dsh-ui-kit/src/switch/Switch.module.css` 至 `b30b90dba` 后运行 `node --test plugins/packages/dsh-ui-kit/src/switch/Switch.test.js`，退出码 `1`（pass 2, fail 1）：`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /\.sm::after\s*\{[^}]*inset:\s*-11px\s+-4px/s.`。
- 恢复后通过：恢复 `HEAD` 的 `plugins/packages/dsh-ui-kit/src/switch/Switch.module.css` 后执行同一命令，退出码 `0`（tests 3, pass 3, fail 0, 1.3ms）。
