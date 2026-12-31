# 图像生成 `@` 菜单按 Apple HIG 与 DESIGN.md v3.0 优化

- Issue: [#1727](https://github.com/omnimux-ai/omnimux-client/issues/1727)
- 模块: `plugins/plugins/omnimux-viewer`
- 关联契约: [DESIGN.md](../DESIGN.md)（v3.0.0）、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 交互演示: [viewer-mention-popover-apple-hig-demo.html](../ui-demo/viewer-mention-popover-apple-hig-demo.html)

## 问题背景与根因

1. **跨插件全局类名冲突（`.omx-mention-popover`）**：`plugins/plugins/omnimux-bots/src/client/styles.css` 在全局声明了 `.omx-mention-popover`（含 `top: var(--omnimux-bots-popover-top, 320px)`、`display: grid`、`gap: 2px`、`overflow-x: hidden`）。`omnimux-viewer` 的 `SlotMentionPopover.jsx` 复用同一类名且在向上弹出时未显式重置 `top: auto`。双插件同载时，浮层同时命中 `top: 320px` 与内联 `bottom`，被垂直拉伸并脱离 `@` 光标位置，候选行也被隐式网格等高拉大。
2. **L2 浮层半透明违规**：`plugins/plugins/omnimux-viewer/src/media-viewer/styles.js` 中 `.omx-mention-popover` 使用了裸 `--dsw-specific-menu`，在缺少 `html[data-platform="darwin"]` 时退化为半透明（深色 `0.64`、浅色 `0.7`），使下方画布画面透底，并触发 `guard-no-transparent-popover.mjs` 致命拦截（`POPOVER_NO_TRANSLUCENT_MENU_TOKEN`）。
3. **视觉与交互细节未达 Apple HIG 与 DESIGN.md v3.0 标准**：缩略图仅为 `22×22px` 且带外描边；默认将 32 位以上十六进制哈希/UUID 文件名当作副标题噪声展示；与分组标题或行标题重复的类型角标（如「图片」「参考图」）造成信息回声；圆角未遵循同心公式；缺少方向感知弹出动画、`Home`/`End` 键位导航与 `aria-controls` / `aria-expanded` / `aria-activedescendant` 关联。

## 设计方案

1. **命名空间隔离**：将 `omnimux-viewer` 内所有 `omx-mention-*` 类名迁移为专属 `.omx-mv-mention-*`，彻底隔离与 `omnimux-bots` 的样式互串；不改动 `omnimux-bots`。
2. **坐标变量与互斥定位**：`computePopoverPlacement` 显式输出 `placement`（`top` / `bottom`）及 `--omx-mv-mention-left` / `--omx-mv-mention-top` / `--omx-mv-mention-bottom` / `--omx-mv-mention-width` / `--omx-mv-mention-max-height`，保证 `top` 与 `bottom` 任一时刻必有一侧为 `auto`，始终紧贴 `@` 光标 `8px` 弹出。
3. **L2 不透明实体表面与同心几何**：`.omx-mv-mention-popover` 使用 `background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))`（禁用 `--dsw-specific-menu`、`--dsw-menu-surface-fill` 与 `backdrop-filter`），严格遵循 `16px` 外框 = `10px` 选项行 + `6px` 内边距，`10px` 选项行 = `6px` 缩略图 + `4px` 内边距；缩略图升至 `32×32px` 满铺 `object-position: center 20%`，以 `::after` `inset 0 0 0 1px var(--dsw-alias-border-l1)` 绘制内描边杜绝黑白边。
4. **信息降噪与反回声**：
   - `isOpaqueHashFilename` 识别原始十六进制哈希与 UUID 文件名；静默态隐藏该类副标题噪声，仅在用户输入的筛选词命中该文件名时恢复高亮展示；原生 `title` 始终保留完整文件名。
   - `resolveCandidateRoleLabel` 过滤与分组头或模态名词重复的泛化角标（如「图片」「参考图」「参考图片」「参考素材」「参考」），保留具有真实语义区隔的槽位角色（如「首帧」「尾帧」「参考视频」「配音」「编辑视频」）。
5. **键盘、高亮与可访问性**：`SlotPromptEditor.jsx` 通过 `useId()` 绑定 `aria-controls`、`aria-expanded`、`aria-activedescendant`，补齐 `Home`/`End` 键位；单行高亮统一由 `--highlighted` 与 `--omnimux-accent-container` / `--omnimux-accent-on-container` 驱动，仅在当前高亮行右侧显示极简回车图标；锚点测量优先读取 `range.getClientRects()[0]`；遵循 `prefers-reduced-motion` 降级。

## 假设

1. 用户截图中 `@` 菜单向上拉伸至画布中部、单行高度异常且背景透底的根因是 `.omx-mention-popover` 跨插件 CSS 类名冲突（`top: 320px` + `display: grid`）叠加裸用半透明 `--dsw-specific-menu` 令牌。
2. 将 `omnimux-viewer` 浮层命名空间隔离为 `.omx-mv-mention-*`，通过互斥 `--omx-mv-mention-top`/`bottom` CSS 变量定位并改用不透明 `--dsw-alias-bg-layer-2`，可在不修改 `omnimux-bots` 的前提下彻底消除冲突与透底。
3. 在静默态隐藏原始哈希/UUID 文件名并过滤重复模态角标，同时保留搜索命中高亮、完整 `title` 提示与语义化槽位角色（首帧/尾帧/配音），可在不损失信息可达性的前提下显著提升扫描效率。

## 证伪方式

1. 若在注入宿主冲突样式 `.omx-mention-popover { top: 320px; display: grid; padding: 6px; }` 的真实 Chromium 页面中，图像生成 `@` 菜单底部与 `@` 光标间距不在 `[4, 24]px` 区间，或候选行高超出 `[38, 56]px` 区间，则命名空间隔离或定位假设不成立。
2. 若在深色 `--dsw-specific-menu: rgba(48, 49, 54, 0.64)` 与浅色 `--dsw-specific-menu: rgba(252, 253, 254, 0.7)` 环境下，浮层计算背景 alpha 小于 `1`、出现 `backdrop-filter`，或 `checkContentForTransparencyViolations` 报告 `styles.js` 致命违规，则 L2 不透明假设不成立。
3. 若静默态仍展示 `ce98c9ff18bd269dbb91f19e0081447c.png`，或输入 `ce98` 后无法在候选中匹配高亮该文件名，或重复出现「图片」「参考图」角标而隐藏了「首帧」「尾帧」角色，则降噪假设不成立。
4. 若 `omnimux-viewer` 构建、类型检查、不变式、全套单测与 Chromium 端到端测试任一失败或存在未分类 skip，或深/浅/`390px` 窄屏出现横向溢出或文字截断，则验收不成立。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅调整 `plugins/plugins/omnimux-viewer` 内 `@` 参考素材联想浮层（`SlotMentionPopover.jsx`、`SlotPromptEditor.jsx`、`styles.js`）及对应演示、规格、证据与测试；不改动 `omnimux-bots`、既有 `prompt-library-styles.js`、后端协议或跨插件共享包。

### 对标 1：omnimux-client 现网基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：d168ebbb7
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/d168ebbb7/plugins/plugins/omnimux-viewer/src/media-viewer/SlotMentionPopover.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d168ebbb7/plugins/plugins/omnimux-viewer/src/media-viewer/SlotPromptEditor.jsx ; https://github.com/omnimux-ai/omnimux-client/blob/d168ebbb7/plugins/plugins/omnimux-viewer/src/media-viewer/styles.js ; https://github.com/omnimux-ai/omnimux-client/blob/d168ebbb7/plugins/plugins/omnimux-bots/src/client/styles.css ; https://github.com/omnimux-ai/omnimux-client/blob/d168ebbb7/plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/promptTokenEditor.css
- 证据等级：source-read
- 借鉴点：沿用 `SlotMentionPopover` 挂接 `document.body` Portal（`z-index: 2147482650`）越过全屏预览层、`onMouseDown` 阻止失焦、键盘与鼠标单一高亮同步，以及 `omnimux-workflow` 的列表滚动容器与空态引导结构。
- 不采用及原因：不保留跨插件冲突的 `.omx-mention-popover` 类名，不沿用 `omnimux-viewer/styles.js` 中触发半透明违规的 `--dsw-specific-menu` 与 `22×22px` 外描边缩略图，也不引入 `omnimux-workflow` 的多级画布子菜单（图像生成编辑器仅面向当前已填卡槽素材）。
- 反面样本或已知限制：`omnimux-bots/src/client/styles.css` 在全局以 `top: 320px; display: grid` 修饰 `.omx-mention-popover` 并被多条 bots 测试锁定，修改 bots 侧风险外溢，因此改为在 viewer 侧使用独立 `.omx-mv-mention-*` 前缀隔离。

### 对标 2：Apple Human Interface Guidelines（Popovers / Menus）

- 来源：Apple Developer Documentation（闭源规范，仅观察交互与布局原则，未复制代码或资产）
- 固定版本：2026-12-31 核查线上文档
- 证据引用：https://developer.apple.com/design/human-interface-guidelines/popovers ; https://developer.apple.com/design/human-interface-guidelines/menus
- 证据等级：official-doc
- 借鉴点：浮层锚定触发点并随上下方向自然展开、单列清晰分组头、紧凑一致的行节奏与清晰的缩略图对齐、键盘方向键与 `Home`/`End` 顺畅导航、去除重复装饰标签降低视觉负担。
- 不采用及原因：不照搬 macOS 原生毛玻璃透底与 System Blue 强调色；本仓 `DESIGN.md` v3.0 强制要求 L2 Popover 保持 100% 不透明背板（禁止 `backdrop-filter` 与半透明菜单令牌）并统一消费 `--omnimux-accent-*` 动态强调色（默认电光紫靛）。
- 反面样本或已知限制：直接照搬半透明材质会导致 `guard-no-transparent-popover.mjs` 阻断并在复杂摄影画布上丧失正文可读性。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在 `styles.js` 补 `top: auto` 与 `display: flex`） | 改动行数最少，无需重命名类名 | 仍与 `omnimux-bots` 共享 `.omx-mention-popover`，后续任一方新增样式仍会互串；保留半透明违规、22px 缩略图、哈希文件名噪音、重复角标与缺失 ARIA 关联 | 当 `omnimux-bots` 样式表加载顺序在 viewer 之后时，`.omx-mention-popover` 仍会被 `display: grid` 与 `top: 320px` 覆写 | 放弃 |
| 方案 B（推荐方案：`.omx-mv-mention-*` 隔离 + 互斥 CSS 变量定位 + L2 实体背板 + Apple HIG 几何与降噪 + ARIA/键盘完善） | 彻底阻断跨插件类名冲突与 L2 透底，完整落地同心圆角、32px 内描边缩略图、哈希降噪、反信息回声与无障碍键位，改动严格收敛在 `omnimux-viewer` | 需同步迁移 `prompt-at-ref.test.js`、`prompt-at-ref.e2e.test.js` 与 `prompt-at-ref-qa.mjs` 中的选择器与断言 | 若某宿主主题未加载 `dsh-ui-kit` `--omnimux-accent-*` 令牌，需确保 `--dsw-alias-*` 回退值在双主题均满足 AA 对比度 | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一必需门禁（`verify:dsw-tokens`、`verify:stages`、`verify:decision-research`、`prepush:check`）报错且无法在 `omnimux-viewer` 边界内解决，或真实 Chromium 截图在双主题或 `390px` 窄屏出现透底、错位、裁切或对比度不达标。
- 最小实验：先通过 `ui-demo/viewer-mention-popover-apple-hig-demo.html` 在亮/暗双主题与 `1440x900`/`390x844` 视口完成 `ui-gate.mjs` 确定性门禁及人工目视核对，再落地源码并通过真实 Chromium 冲突注入验证。
- 原创与许可证声明：本规格、交互演示、全部代码改动与测试均为本仓原创实现（MIT/AGPL-3.0 仓内归属），未复制第三方源码、图标或视觉资产。

## 旧标准变更

以下既有断言因 `omnimux-viewer` 修复跨插件类名冲突（`.omx-mention-popover` → `.omx-mv-mention-popover`）并修复 L2 浮层半透明违规（裸 `--dsw-specific-menu` → 实体不透明 `--dsw-alias-bg-layer-2`）而需同步更新期望值，用例名称保持不变：

- `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.test.js` :: `keeps single-plugin boundaries, opaque popover styles, and zero banned strings`
  - 原断言与理由：原用例匹配已冲突的 `.omx-mention-popover {` 与已被 `guard-no-transparent-popover.mjs` 判定为 FATAL 违规的 `--dsw-specific-menu` 令牌。
  - 新期望与证据：改为断言独立选择器 `.omx-mv-mention-popover {`、实体不透明 `--dsw-alias-bg-layer-2`、`z-index: 2147482650`，并反向禁止 `backdrop-filter`、`--dsw-specific-menu` 与 `--dsw-menu-surface-fill`。
- `plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js` :: `E2E: 真实 Chromium 下输入框 @ 引用自动适配、增删同步、候选浮层、原子退格与全屏 Escape 隔离 (#1672)`
  - 原断言与理由：原用例内联断言 `s.popoverDark.zIndex`、`backdropFilter`、`optionCount` 与 `overflowX`；本次抽取 `assertPopoverSurfaceAndGeometry` 复用函数，在保留全部原断言基础上新增跨插件 `display: flex` 隔离、深浅主题 `backgroundAlpha === 1`、`gapPx`、`thumbWidth/Height: 32`、行高 `[38, 56]`、`ariaLinked`、无中点、`Home`/`End` 键位与哈希文件名降噪校验。
  - 新期望与证据：真实 Chromium 全量断言 1 pass / 0 fail / 0 skip（详见 `docs/evidence/viewer-mention-popover-apple-hig-qa.json`）。

## 回归验证

### 跨插件 `.omx-mention-popover` 类名冲突与 `top`/`bottom` 并发拉伸

- 输入范围：在真实 Chromium 验收页注入与 `omnimux-bots/src/client/styles.css` 同构的全局 `.omx-mention-popover { top: 320px; display: grid; gap: 2px; overflow-x: hidden; padding: 6px; }` 冲突规则，涵盖深色、浅色与 `390px` 窄屏 `@` 菜单弹出态。
- 性质：图像生成 `@` 菜单须保持独立 `.omx-mv-mention-popover` 命名空间、`display: flex` 单列纵向排布、`top`/`bottom` 互斥定位（距 `@` 光标 `8px`）、紧凑行高 `44px` 且无横向溢出。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`
- 撤回后失败：① 将 `SlotMentionPopover.jsx` 根类名回退为 `omx-mention-popover` 后运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`，退出码 `1`（`Timed out waiting for: @ mention popover open`）；② 将 `styles.js` 中 `.omx-mv-mention-popover` 声明临时改为 `display: grid; top: 320px;` 模拟冲突覆写后运行同一命令，退出码 `1`，`AssertionError [ERR_ASSERTION]: popoverDark: 不得被跨插件 .omx-mention-popover grid 规则覆盖`（`actual: 'grid'`, `expected: 'flex'`）。
- 恢复后通过：恢复 `.omx-mv-mention-popover` 与互斥 `top`/`bottom` 变量定位后运行同一命令，退出码 `0`（1 pass, 0 fail, 0 skip）。
- 兄弟路径排查：已同步排查 `SlotPromptEditor.jsx` 失焦守卫选择器（同步改为 `.omx-mv-mention-popover`）及 `prompt-at-ref.test.js` 反向禁止 `omx-mention-` 残留。

### L2 浮层裸用 `--dsw-specific-menu` 导致深浅主题半透明透底

- 输入范围：深色 `--dsw-specific-menu: rgba(48, 49, 54, 0.64)` 与浅色 `--dsw-specific-menu: rgba(252, 253, 254, 0.7)` 运行时令牌下的 `.omx-mv-mention-popover` 及 `plugins/plugins/omnimux-viewer/src/media-viewer/styles.js` 静态守卫检查。
- 性质：L2 浮层稳态与计算背景均必须 100% 不透明（`backgroundAlpha === 1`、`opacity === 1`、`backdropFilter === 'none'`），且不得裸用 `--dsw-specific-menu` / `--dsw-menu-surface-fill`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`
- 撤回后失败：仅将 `styles.js` 中 `.omx-mv-mention-popover` 的 `background` 回退为 `var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2))` 后，① `checkContentForTransparencyViolations` 退出码 `1`（报告 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN:1354`、`POPOVER_MUST_HAVE_OPAQUE_BG:1354`）；② `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js` 退出码 `1`，`AssertionError [ERR_ASSERTION]: popoverDark: 联想浮层背景必须 100% 不透明`（`actual: 0.64`, `expected: 1`）。
- 恢复后通过：恢复 `var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 后，静态守卫 `violations=0`（退出码 `0`），真实 Chromium 测试 1 pass / 0 fail / 0 skip（退出码 `0`）。
- 兄弟路径排查：已确认同文件内其余 `omx-mv-mention-*` 规则不含 `backdrop-filter` 与半透明菜单令牌；既有 `prompt-library-styles.js:367` 违规不在本次改动范围，保留原状并已在 PR 中单独说明。
