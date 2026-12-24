# 会话输入框模型切换按钮自适应方案

## 目标

修复会话栏满屏及宽松状态下输入框右下角对话模型切换按钮（官方 `conversation.input.model` 槽位 `ModelSelect`）仍固定显示为 28×28 纯图标按钮的问题。改为在宽松状态下显示「图标 + 模型」文字胶囊按钮（英文环境为 `Model`，样式对齐左侧 `技能` 按钮），仅在输入框窄于 `460px`、快捷内联密度进入 `icon` 档或底栏真实内容净余空间不足时切换为 28×28 立体三层模型图标按钮。

## 假设

1. 当前满屏仍显示图标的根因是 `plugins/plugins/omnimux/src/client/composer-compact.js` 对 `[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])` 声明了无条件 `width: 28px` 与隐藏文案的全局规则，覆盖了后续响应规则。
2. 保留 `triggerIcon` 在宽松与紧凑两态均可见（仅通过 `::after` 渲染固定多语言短词 `模型` / `Model` 并在紧凑态隐藏 `::after`），既能与左侧 `技能` 按钮视觉对称，也能保持桌面 E2E 精灵图健康检查通过且不修改只读上游子模块。
3. 绕过 `.tools { flex: 1 1 auto; min-width: 0; overflow: hidden }` 对盒宽的拉伸与压扁、结合叶节点有限像素 `max-width` 钳制与目标按钮展开宽替换法计算真实净余空间，再叠加 `460px` 硬底线与 `24px / 48px` 滞回带，可以在所有宽度和胶囊组合下避免误折叠、裁切和临界拖拽闪烁。

## 证伪方式

1. 若在 800px / 912px 满屏卡片、或 536px 普通分屏卡片下，模型按钮计算样式仍为 `28px` 宽或未显示 `模型`（英文 `Model`）文本，则说明样式规则或状态机未生效。
2. 若在 516px 叠加左侧多胶囊的拥挤卡片下出现左侧按钮被裁切、底栏折行或模型按钮未切回 28×28 图标，则说明真实内容需求宽度测量或进入阈值失效。
3. 若在 320px–952px 逐像素往返扫描中出现超过 1 次紧凑到宽松或 1 次宽松到紧凑的跃迁，或控制台出现 `ResizeObserver loop` 告警，则说明滞回防抖或帧调度机制失效。
4. 若 `composer-compact.test.js`、`composer-model-button.test.js`、`verify:dsw-tokens` 或桌面 `ICON_SYMBOLS` 校验报错，则说明改动破坏既有契约。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：仅在 `plugins/plugins/omnimux/` 内调整对话输入框模型切换按钮的宽松/紧凑自适应算法与样式；不修改只读上游 `app/deepseek-harness/` 子模块，不占用 `conversation.input.model.label` 槽位（以免影响模型下拉菜单原生徽标），按钮原生 `title` 与 `aria-label` 继续保留当前模型名与推理强度；满屏/宽松态稳定显示「模型」/「Model」胶囊，窄于 `460px` 或底栏净余 `< 24px` 时收敛为 28×28 图标，恢复阈值 `>= 48px`。

### 对标 1：DeepSeek Harness `ui-conversation` `control-row-layout`

- 来源：`app/deepseek-harness`（上游 `ui-conversation`）
- 固定版本：`22a53e17f6b4c38096bfa655da76c46f2f9887b3`
- 证据引用：`app/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/control-row-layout.ts`（`observeControlRow`）与 `app/deepseek-harness/packages/client/ui-conversation/src/client/skeleton/InputBar.module.css`（`.row[data-model-compact]`）
- 证据等级：source-read
- 借鉴点：借用按真实行内容动态切换紧凑态的思路，并在 `MutationObserver` 中同时监听 `hidden` 属性变化与通过 `requestAnimationFrame` 推迟 `ResizeObserver` 测量，避免触发 `ResizeObserver loop` 告警。
- 不采用及原因：不直接依赖上游 `row[data-model-compact]` 判定结果。OmniMux 在 `composer-compact.js` 中为防折行给 `.tools` 设置了 `flex: 1 1 auto; min-width: 0; overflow: hidden`，使 `tools.getBoundingClientRect().width` 在宽屏被撑满（亚像素误折叠）、在窄屏被压扁裁切（漏折叠）；且上游在 `0px` 余量才切换、无滞回死区、也不与左侧 `技能` 按钮 `460px` `icon` 档同步。
- 反面样本或已知限制：上游每次测量先移除 `data-model-compact` 再读 `getBoundingClientRect()`，在宿主外置覆盖层或反复 resize 下可能引入额外强制同步布局。

### 对标 2：OmniMux 仓内既有模块（`composer-geometry.js` 与 `omnimux-market` `SkillPickerButton`）

- 来源：`omnimux-ai/omnimux-client` 仓内相对路径 `plugins/packages/client-shared/src/composer-geometry.js` 与 `plugins/plugins/omnimux-market/src/client/css.js`
- 固定版本：`60098363076a071ae7c70d869930d6e65b5609d2`
- 证据引用：`plugins/packages/client-shared/src/composer-geometry.js`（`inlineContentWidth` 递归测宽）与 `plugins/plugins/omnimux-market/src/client/css.js`（`.sh-picker-trigger` 与 `html[data-omnimux-composer-density='icon'] .sh-picker-trigger`）
- 证据等级：source-read
- 借鉴点：复用递归测量思路并补齐有限像素 `max-width` 钳制与空容器过滤（避免空插槽产生幽灵 gap）；宽松态胶囊几何与字体/色彩直接对齐 `.sh-picker-trigger`（高 28px、`padding: 0 8px`、`gap: 4px`、`border-radius: 24px`、`13px/500`、语义 Token），紧凑阈值对齐 `COMPOSER_COMPACT_SHORT_MIN_PX = 460`。
- 不采用及原因：不直接原样复用 `inlineContentWidth` 函数体，因为它面向快捷方式内联卡片加宽且未处理 `max-width` 截断钳制、目标节点展开宽替换与空 flex 子容器过滤；直接修改共享函数会扩大 `omnimux-inspiration` 与 `composer-density-layout` 的回归面。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：纯固定卡片宽阈值） | 纯 CSS、零 JS 测量、首帧无闪烁 | 无法感知左侧动态挂载胶囊数量 | `500px` 挂满 Plan 与长技能胶囊时左侧裁切却不折叠；抬高到 `560px` 则 `520px` 稀疏态误变图标且与左 `技能` 割裂 | 放弃 |
| 方案 B（复用上游 `observeControlRow`） | 无需新增测算模块 | 受 `.tools { flex: 1 1 auto; overflow: hidden }` 双向扭曲 | 宽屏亚像素误折叠、窄屏裁切漏折叠、临界 `±0.5px` 闪烁、`< 460px` 左图右字不对称 | 放弃 |
| 方案 C（绑定分栏态 `data-omnimux-split-compact`） | 贴合全屏/分屏字面开关 | 粒度过粗 | 2K/4K 大屏分栏仍有 `650–800px` 卡片却误缩为图标；满屏拖窄至 `640px` 多胶囊态无保护 | 放弃 |
| 方案 D（推荐方案：双信号净余空间 + 滞回防抖 + 460px 同步） | 满屏稳定文字、拥挤即时收敛、窄屏与左 `技能` 同步、临界零闪烁、零强制开关属性回流 | 新增约 180 行纯算法与测算模块及配套回归测试 | 若未来某宿主容器对 `::after` 文案施加 `overflow: hidden` 且 `max-width < 60px`，需同步检查父容器最小宽度 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在真机/真实浏览器验收中出现 ① `800px` 满屏仍显示图标或与左侧 `技能` 按钮明显不对齐，② `516px` 拥挤态出现左侧按钮裁切而右侧未折叠，③ 拖拽临界区反复闪烁或出现 `ResizeObserver loop` 告警，④ 桌面 `ICON_SYMBOLS` 精灵图校验因模型图标不可见而失败，则推翻当前实现并回到备选评估。
- 最小实验：先在独立 HTML 高保真演示中验证 `320px–952px` 全区间、亮暗双主题与中英语言切换，再在工作树编写纯函数全分支 + 往返零振荡扫描单测与 JSDOM 双向扭曲免疫单测，最后在真实 Chromium（`ego-browser`）加载构建后样式与脚本复测。
- 原创与许可证声明：本方案全部新增代码、样式与演示均为仓内原创实现，未复制第三方代码或视觉资产。

## 关键设计与兼容边界

1. **闭集静态多语言映射**：通过 `document.documentElement` 上的 `--omnimux-model-trigger-label` 写入引号字面量，仅接受静态词表（`zh` → `模型`、`en` → `Model`、`ja` → `モデル`、`es` → `Modelo`、`fr` → `Modèle`、`de` → `Modell`、`ru` → `Модель`、`pt` → `Modelo`），杜绝 CSS 注入。
2. **三入口紧凑态与上游隔离**：仅在 `[data-composer-card][data-omnimux-model-compact="true"]`、`html[data-omnimux-composer-density='icon']` 与 `@container composer-card (max-width: 459px)` 下收敛为 `28×28` 图标并隐藏 `::after`，显式覆盖上游假阳性 `row[data-model-compact]` 影响。
3. **隐藏按钮跳过**：本地 CLI Bot 单聊中官方模型位被 CSS 设为 `display: none`，`syncModelButtonCompact` 检测到 `display === 'none'` 时跳过并移除紧凑属性。
4. **生命周期清理**：卸载或测试重置时断开 `<html lang>` 观察器，移除卡片 `data-omnimux-model-compact`、根变量 `--omnimux-model-trigger-label`，并清空展开宽缓存与托管卡片集合。

## 回归验证

### 本地 CLI Bot 父容器隐藏模型位

- 输入范围：同一文档并存多张输入框卡片，其中卡片 D 宽 420px，官方模型按钮本身为 `display: inline-flex`，但其父包装层 `.m_root`（对应真实宿主 `[data-slot="conversation.input.model"] > *`）被设 `display: none`。
- 性质：`syncModelButtonCompact` 遇到自身或任意行内祖先被隐藏的模型位时必须跳过，不得写入 `data-omnimux-model-compact`；可见宽卡与可见窄卡仍各自独立判定。
- 属性用例：`plugins/plugins/omnimux/src/client/composer-model-button.test.js`
- 撤回后失败：仅将 `composer-model-button.js` 中的 `isHiddenInRow(modelBtn, row, win)` 撤回为 `isHiddenByStyle(modelBtn, win)` 后运行 `node --test plugins/plugins/omnimux/src/client/composer-model-button.test.js`（退出码 1，7 pass / 1 fail），用例 `isolates multiple composer cards and skips hidden model triggers (local CLI Bot chats)` 报 `AssertionError: wrapper-hidden model trigger D (CLI Bot chat) must be skipped`（actual `true`，expected `false`）。
- 恢复后通过：恢复 `isHiddenInRow(modelBtn, row, win)` 后运行同一命令，退出码为 0（8 pass / 0 fail）。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/composer-compact.test.js` :: `ensureComposerCompactChrome injects the style id and the CSS fragments`
  - 原断言：要求 `[data-composer-card] [class*="trailing"] button[aria-haspopup='menu']:has([class*="triggerLabel"])` 在所有密度下无条件锁定 `width:28px` / `height:28px` / `max-width:28px` / `padding:0`。
  - 变更理由：按 Issue #1157 新需求，宽松状态下模型切换按钮须改为「图标 + 模型」文字胶囊，仅在卡片窄于 460px、快捷内联 `icon` 档或底栏真实净余空间 `< 24px` 时切换为 28×28 图标按钮。
  - 新期望证据：改为校验宽松态 `width:auto` / `padding:0 8px` / `gap:4px` / `::after` 渲染 `var(--omnimux-model-trigger-label, "模型")`，以及紧凑态（`data-omnimux-model-compact="true"` 与 `density='icon'`）下收敛 `width:28px!important` 并隐藏 `::after`；配套 `composer-model-button.test.js`（8/8）与真实 Chromium 7 组状态验证通过。
