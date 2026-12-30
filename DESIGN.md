---
version: "3.0.0"
name: "OmniMux Design System"
status: "living"
authority: "L1"
defaultAccent: "indigo"
archetype: "Desktop Creative Workspace & Plugin System"
hostTokenAllowlist: "plugins/scripts/dsw-token-allowlist.json"
methodologyReference: "VoltAgent/awesome-design-md@f263c872e7ca1d41581cfee762df0017ce9018cc"

colors:
  host-light:
    bg-base: "#ffffff"
    card-fill: "#fafafa"
    card-fill-hover: "#f5f5f5"
    module-platform: "#f5f6f7"
    sidebar-fill: "#f9fafb"
    bg-layer-1: "#ffffff"
    bg-layer-2: "#ffffff"
    bg-layer-3: "#ffffff"
    label-primary: "#0f1115"
    label-secondary: "#61666b"
    label-tertiary: "#81858c"
    border-l1: "rgba(0, 0, 0, 0.04)"
    border-l2: "rgba(0, 0, 0, 0.10)"
    border-l3: "rgba(0, 0, 0, 0.12)"
    interactive-hover: "rgba(38, 49, 72, 0.06)"
    interactive-active: "rgba(38, 49, 72, 0.10)"
  host-dark:
    bg-base: "#151517"
    card-fill: "#212123"
    card-fill-hover: "#292929"
    module-platform: "#353638"
    sidebar-fill: "#1b1b1c"
    bg-layer-1: "#232324"
    bg-layer-2: "#2c2c2e"
    bg-layer-3: "#353638"
    label-primary: "#f9fafb"
    label-secondary: "#cfd3d6"
    label-tertiary: "#adb2b8"
    border-l1: "rgba(255, 255, 255, 0.06)"
    border-l2: "rgba(255, 255, 255, 0.12)"
    border-l3: "rgba(255, 255, 255, 0.16)"
    interactive-hover: "rgba(255, 255, 255, 0.08)"
    interactive-active: "rgba(255, 255, 255, 0.14)"
  accent-default:
    id: "indigo"
    label: "电光紫靛"
    light:
      solid: "#4f46e5"
      hover: "#4338ca"
      on-solid: "#ffffff"
      container: "rgba(79, 70, 229, 0.11)"
      on-container: "#4338ca"
      ring: "rgba(79, 70, 229, 0.75)"
      halo: "rgba(99, 102, 241, 0.16)"
    dark:
      solid: "#b0b2ff"
      hover: "#c4c5ff"
      on-solid: "#0b0d12"
      container: "rgba(176, 178, 255, 0.17)"
      on-container: "#ceceff"
      ring: "rgba(176, 178, 255, 0.62)"
      halo: "rgba(129, 140, 248, 0.22)"
  accent-presets:
    sky:
      label: "晴空靛蓝"
      light-solid: "#2563eb"
      light-on-solid: "#ffffff"
      dark-solid: "#8cc2ff"
      dark-on-solid: "#0b0d12"
    mint:
      label: "青柠森翠"
      light-solid: "#047857"
      light-on-solid: "#ffffff"
      dark-solid: "#6ee7b7"
      dark-on-solid: "#0b0d12"
    coral:
      label: "暖光珊瑚"
      light-solid: "#c2410c"
      light-on-solid: "#ffffff"
      dark-solid: "#fdba74"
      dark-on-solid: "#0b0d12"
  semantic:
    success: "--dsw-alias-state-success-primary"
    success-container: "--dsw-alias-state-success-tertiary"
    warning: "--dsw-alias-state-warn-label"
    warning-container: "--dsw-alias-state-warn-tertiary"
    error: "--dsw-alias-state-error-primary"
    error-container: "--dsw-alias-interactive-bg-hover-danger"
    info: "--dsw-alias-state-business-primary"
    info-container: "--dsw-alias-state-business-tertiary"
  aa-recommendations:
    light-label-secondary: "#4e545f"
    light-label-tertiary: "#606772"

materials:
  l0-solid:
    light-bg: "{colors.host-light.card-fill}"
    dark-bg: "{colors.host-dark.card-fill}"
    stroke: "--dsw-elevation-stroke"
    blur: "none"
  l1-frosted-glass:
    light-bg: "rgba(255, 255, 255, 0.78)"
    dark-bg: "rgba(27, 27, 29, 0.76)"
    backdropFilter: "blur(20px) saturate(180%)"
    reducedTransparencyFallback: "--dsw-alias-bg-base"
    status: "implemented"
  l2-high-opacity-popover:
    light-bg: "{colors.host-light.bg-layer-2}"
    dark-bg: "{colors.host-dark.bg-layer-2}"
    elevation: "--dsw-elevation-panel"
    blur: "none"

typography:
  sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial, sans-serif"
  mono: "'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, 'Liberation Mono', Menlo, Courier, 'PingFang SC', 'Microsoft YaHei'"
  kpi-metric:
    fontSize: "28px"
    lineHeight: "36px"
    fontWeight: 700
    letterSpacing: "-0.025em"
    fontVariantNumeric: "tabular-nums"
  page-title:
    fontSize: "20px"
    lineHeight: "28px"
    fontWeight: 600
    letterSpacing: "-0.015em"
  section-title:
    fontSize: "16px"
    lineHeight: "24px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  card-title:
    fontSize: "14px"
    lineHeight: "20px"
    fontWeight: 600
    letterSpacing: "0"
  body-reading:
    fontSize: "14px"
    lineHeight: "22px"
    fontWeight: 400
    letterSpacing: "0"
  control-text:
    fontSize: "13px"
    lineHeight: "18px"
    fontWeight: 500
    letterSpacing: "0"
  caption-meta:
    fontSize: "12px"
    lineHeight: "16px"
    fontWeight: 400
    letterSpacing: "0.005em"
  code-mono:
    fontSize: "12px"
    lineHeight: "18px"
    fontWeight: 400
    letterSpacing: "0"

rounded:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  panel: "28px"
  pill: "9999px"
  circle: "50%"
  cornerShapeSkeleton: "superellipse(1.5)"
  cornerShapePill: "round"

spacing:
  xxs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  xxl: "32px"
  section: "48px"

motion:
  ease-out: "cubic-bezier(0.16, 1, 0.3, 1)"
  ease-spatial: "cubic-bezier(0.32, 0.72, 0, 1)"
  ease-exit: "cubic-bezier(0.32, 0, 0.67, 0)"
  ease-linear: "linear"
  ease-spring: "linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017 19.3%, 1.044 21.8%, 1.048 24.5%, 1.038 27.9%, 1.011 36.1%, 0.998 44.6%, 1.001 58.6%, 1)"
  dur-press: "90ms"
  dur-fast: "140ms"
  dur-base: "200ms"
  dur-sheet: "260ms"
  dur-spring: "320ms"
  press-scale: 0.96
  press-scale-subtle: 0.985

components:
  page-header:
    typography: "{typography.page-title}"
    minHeight: "56px"
    padding: "12px 20px"
    borderBottom: "none"
    material: "{materials.l1-frosted-glass}"
    materialStatus: "implemented-opt-in"
  button-primary-accent:
    backgroundLight: "{colors.accent-default.light.solid}"
    textLight: "{colors.accent-default.light.on-solid}"
    backgroundDark: "{colors.accent-default.dark.solid}"
    textDark: "{colors.accent-default.dark.on-solid}"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
    typography: "{typography.control-text}"
    motionPress: "{motion.dur-press} {motion.ease-out} scale({motion.press-scale})"
  button-primary-ink:
    background: "--dsw-alias-button-primary-fill"
    text: "--dsw-alias-label-primary-foreground"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
    typography: "{typography.control-text}"
  button-tonal:
    backgroundLight: "{colors.host-light.module-platform}"
    backgroundDark: "{colors.host-dark.module-platform}"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
    typography: "{typography.control-text}"
  button-ghost:
    background: "transparent"
    hoverBackground: "--dsw-alias-interactive-bg-hover"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
  button-danger:
    background: "--dsw-alias-state-error-primary"
    text: "--dsw-alias-label-on-color"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
  segmented-tabs:
    containerBackground: "--dsw-alias-bg-module-platform"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
    indicatorMotion: "{motion.dur-spring} {motion.ease-spring}"
  search-field:
    heightDesktop: "32px"
    heightTouch: "40px"
    rounded: "{rounded.md}"
    cornerShape: "{rounded.cornerShapeSkeleton}"
    typography: "{typography.control-text}"
  dropdown-select:
    triggerRounded: "{rounded.md}"
    menuMaterial: "{materials.l2-high-opacity-popover}"
    menuRounded: "{rounded.lg}"
    cornerShape: "{rounded.cornerShapeSkeleton}"
  media-card-tray:
    outerPadding: "8px"
    outerRounded: "{rounded.xl}"
    innerRounded: "{rounded.md}"
    cornerShape: "{rounded.cornerShapeSkeleton}"
    selectedRing: "--omnimux-accent-solid"
  composer-card:
    maxWidthLock: "680px"
    rounded: "{rounded.panel}"
    cornerShape: "{rounded.cornerShapeSkeleton}"
    sendButtonRounded: "{rounded.circle}"
    sendButtonCornerShape: "{rounded.cornerShapePill}"
  modal-dialog:
    material: "{materials.l2-high-opacity-popover}"
    rounded: "{rounded.lg}"
    cornerShape: "{rounded.cornerShapeSkeleton}"
  toast-overlay:
    material: "{materials.l2-high-opacity-popover}"
    rounded: "{rounded.pill}"
    cornerShape: "{rounded.cornerShapePill}"
---

# OmniMux Client Design System (DESIGN.md)

本文件是 `omnimux-client` 客户端单仓（`app/dsh-desktop-next` 原生壳层 UI、`plugins/packages/dsh-ui-kit` 共享组件库与 `plugins/plugins/*` 产品插件前端）的唯一视觉与交互设计契约真源。文档结构借鉴 [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md/tree/f263c872e7ca1d41581cfee762df0017ce9018cc)（固定提交 `f263c872e7ca1d41581cfee762df0017ce9018cc`，2026-12-11）的机读 YAML Frontmatter、引用指针、组件规格、`Iteration Guide` 与 `Known Gaps` 方法论，所有取值均对齐本仓宿主真实运行时 Token 与硬门禁。

## 1. Visual Theme & Implementation Boundary

### 1.1 北极星与设计坐标

- **北极星**：底层画布、导航秩序、留白与光学通透感对齐 Apple 桌面工具准则，确保创作内容零色偏、无干扰地呈现；主操作按钮、选中态容器、情绪图标与状态切换动效引入 Google 式动态强调色、柔和色块容器与阻尼弹簧反馈，使高频生产力工作台保持友好与清晰。
- **默认动态种子色**：**电光紫靛（`indigo`）**，浅色模式主色 `#4F46E5`（配白字，对比度 `6.29:1`），深色模式柔和提亮 `#B0B2FF`（配深墨 `#0B0D12`，对比度 `9.86:1`）。
- **设计坐标**：密度 `6/10`（平衡桌面工具工作区，基于 `4/8px` 网格），版式变化度 `4/10`（严整秩序、内容主角化），动效预算 `4/10`（高频零迟滞，状态切换轻弹簧），色温中性零偏色。

### 1.2 作用范围与边界

- **适用范围**：`app/dsh-desktop-next` 自研原生 UI、`plugins/packages/dsh-ui-kit` 及 `plugins/plugins/*` 全部 Web/桌面客户端界面。
- **只读上游边界**：`app/deepseek-harness` 为固定上游子模块，禁止修改其源码、禁止通过 `ctx.theme.overrideTokens()` 或全局样式劫持覆写宿主对话主区。OmniMux 自研界面与宿主共享同一套中性画布底座。
- **跨端隔离**：本文件仅约束桌面客户端与插件单仓；独立服务端控制台与移动端产品各自维护独立设计文档，不混用调色板与布局特例。

### 1.3 当前已实现与规划中状态矩阵

| 能力模块 | 当前状态 | 真源与落地边界 |
| --- | --- | --- |
| 宿主 453 个运行时 `--dsw-*` Token 与白名单棘轮门禁 | 已实现 | [dsw-token-allowlist.json](plugins/scripts/dsw-token-allowlist.json) 与 [verify-dsw-tokens.mjs](plugins/scripts/verify-dsw-tokens.mjs) |
| 全局连续曲率 `corner-shape: superellipse(1.5)` 与 `round` 胶囊规范 | 已实现 | 宿主 `ui-theme` `corner-shape.css` 注入，胶囊与正圆需显式配 `corner-shape: round` |
| `dsh-ui-kit` 基础原语（`PageHeader`、`Button`、`Tabs`、`MediaCard`、`ComposerCard`、`ModalDialog`） | 已实现 | [dsh-ui-kit README](plugins/packages/dsh-ui-kit/README.md)（主 CTA、`ink`、`tonal`、`danger` 与非复合 `ghost` 已切换 Pill + `corner-shape: round`；`secondary` / `outline` 保持 `8px` 兼容） |
| 减速动效 Token 与状态原语（`--omnimux-motion-*`、`usePresence`、`IconSwap`、`AnimatedNumber`） | 已实现 | [motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts) |
| 静态门禁与命名契约（`UI01–UI05`、`UI07–UI12`、浮层防透底、UI 文案命名规范） | 已实现 | [guard-ui-design.mjs](plugins/scripts/guard-ui-design.mjs)、[guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs)、[guard-ui-formatter.mjs](plugins/scripts/guard-ui-formatter.mjs)、[ui-copy-naming.md](plugins/docs/contracts/ui-copy-naming.md) |
| `--omnimux-accent-*` 动态强调色层（默认 `indigo` 电光紫靛，含 `sky`/`mint`/`coral` 预设） | 已实现 | [theme/accent.ts](plugins/packages/dsh-ui-kit/src/theme/accent.ts)（纯 CSS 双主题级联与 `localStorage` 偏好接缝，不改动 `--dsw-*`） |
| L1 光学磨砂玻璃白名单（吸顶页头、浮动 Dock、浮动工具条、媒体控条） | 已实现 | [theme/materials.ts](plugins/packages/dsh-ui-kit/src/theme/materials.ts) 与 [guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs)（`PageHeader`、`ComposerCard` 支持 `surface="glass"`，L2 容器不可绕过） |
| `dsh-ui-kit` 默认主 CTA / Tabs 胶囊化（Pill + `round`）与 Tonal / `ink` 按钮变体 | 已实现 | [Button.tsx](plugins/packages/dsh-ui-kit/src/button/Button.tsx)、[Tabs.module.css](plugins/packages/dsh-ui-kit/src/tabs/Tabs.module.css)、[Badge.module.css](plugins/packages/dsh-ui-kit/src/badge/Badge.module.css) |
| `--omnimux-motion-ease-spring`（CSS `linear()` 轻阻尼弹簧，320ms）与统一透明度降级 | 已实现 | [motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts)、[IconSwap.module.css](plugins/packages/dsh-ui-kit/src/motion/IconSwap.module.css)、[Tabs.module.css](plugins/packages/dsh-ui-kit/src/tabs/Tabs.module.css) |

## 2. Styling Stack & Token Authority

### 2.1 单一真源与命名空间纪律

- **宿主主题真源**：所有底层中性色、边框、语义状态色、字号复合变量与阴影均来自 `@deepseek-ai/dsh-client-ui-theme` 注入的 8 张运行时样式表，快照固化于 [dsw-token-allowlist.json](plugins/scripts/dsw-token-allowlist.json)（453 个 Token，锁定于当前子模块 commit `a27af8b2726e`），由 [verify-dsw-tokens.mjs](plugins/scripts/verify-dsw-tokens.mjs) 在 CI 强制执行（`dsh-ui-kit` 存量未定义引用锁定为 `0`）。
- **合法扩展命名空间**：严禁臆造任何未在白名单内的 `--dsw-*` 变量。OmniMux 客户端跨插件视觉扩展统一使用 `--omnimux-*` 前缀并收口于 `plugins/packages/dsh-ui-kit`（与现有 `--omnimux-motion-*` 一致）。
- **双主题零 JS 级联**：严禁使用 `filter: invert()` 或在组件 JS 中手写明暗分支色值；主题切换完全依赖宿主属性与 CSS 变量级联。

### 2.2 已废弃幽灵 Token 对照表（严禁引用）

以下变量曾出现在历史设计文档中，但**不存在于宿主运行时白名单**，引用将导致属性退化为透明或被门禁拦截：

| 禁用幽灵 Token | 真实替代方案 |
| --- | --- |
| `--dsw-alias-bg-elevated` | 浮层底色使用不透明 `--dsw-alias-bg-layer-2`（配 `--dsw-alias-bg-base` 回退）；若确需读取 `--dsw-specific-menu`，须用 `rgb(from ... r g b / 1)` 强制不透明 |
| `--dsw-alias-bg-primary` | `--dsw-alias-bg-base` |
| `--dsw-alias-bg-secondary` | `--dsw-alias-card-fill` 或 `--dsw-alias-bg-module-platform` |
| `--dsw-alias-border` | `--dsw-alias-border-l2` |
| `--dsw-alias-border-hover` | `--dsw-alias-border-l3` |
| `--dsw-alias-label-danger` | `--dsw-alias-state-error-primary` |
| `--dsw-alias-label-warning` | `--dsw-alias-state-warn-label` |
| `--dsw-alias-label-success` | `--dsw-alias-state-success-primary` |
| `--dsw-alias-status-success` | `--dsw-alias-state-success-primary` |

## 3. Color Palette & Dynamic Accent System

### 3.1 宿主中性色阶（占单屏 ≥ 85%）

界面大背景、侧栏、常规卡片、正文与表格严格保持中性，保证图片、视频与多模态创作资产零色偏。

| 语义角色 | 宿主 Token | Light 实值 | Dark 实值 | 使用约束 |
| --- | --- | --- | --- | --- |
| 根画布 | `--dsw-alias-bg-base` | `{colors.host-light.bg-base}` | `{colors.host-dark.bg-base}` | Stage 主背景、页面根底色 |
| 卡片托盘 | `--dsw-alias-card-fill` | `{colors.host-light.card-fill}` | `{colors.host-dark.card-fill}` | 浅色模式下替代全白 `bg-layer-*` 区分面层 |
| 卡片悬停 | `--dsw-alias-card-fill-hover` | `{colors.host-light.card-fill-hover}` | `{colors.host-dark.card-fill-hover}` | 无阴影平面的 Hover 提亮反馈 |
| 平台槽位/次级底 | `--dsw-alias-bg-module-platform` | `{colors.host-light.module-platform}` | `{colors.host-dark.module-platform}` | 媒体托盘、分段轨道、Tonal 按钮与输入框底 |
| 侧栏底色 | `--dsw-specific-sidebar-fill` | `{colors.host-light.sidebar-fill}` | `{colors.host-dark.sidebar-fill}` | 桌面左侧导航栏（macOS 配合原生 vibrancy） |
| 浮层背板（L2 实底） | `--dsw-alias-bg-layer-2`（配 `--dsw-alias-bg-base` 回退） | `{colors.host-light.bg-layer-2}` | `{colors.host-dark.bg-layer-2}` | 菜单、Popover、Modal 与高可读弹出面板实底（注：上游 `--dsw-specific-menu` / `--dsw-menu-surface-fill` 在非 `darwin` 下退化为 `0.7` / `0.64` 半透明、`darwin` 下为 `0.94`，禁裸用） |
| 一级文字 | `--dsw-alias-label-primary` | `{colors.host-light.label-primary}`（`18.90:1`） | `{colors.host-dark.label-primary}`（`17.45:1`） | 标题、正文主体、核心数值 |
| 二级文字 | `--dsw-alias-label-secondary` | `{colors.host-light.label-secondary}`（`5.80:1`） | `{colors.host-dark.label-secondary}`（`12.11:1`） | 说明文案、副标题、未选中 Tab |
| 三级弱文字 | `--dsw-alias-label-tertiary` | `{colors.host-light.label-tertiary}`（`3.71:1`） | `{colors.host-dark.label-tertiary}`（`8.54:1`） | Light 下低于 `4.5:1`，仅限占位符或禁用提示；关键元数据需用 `label-secondary` 或 `#606772`（`5.71:1`） |
| 发丝边阶梯 | `--dsw-alias-border-l1` / `l2` / `l3` | `0.04` / `0.10` / `0.12` 黑 alpha | `0.06` / `0.12` / `0.16` 白 alpha | 仅在留白与面色差不足以分组时使用 |

> **关键实查提醒**：上游浅色模式中 `--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2` 与 `--dsw-alias-bg-layer-3` 计算值均为 `#ffffff`。浅色下绘制托盘、卡片与分段轨道必须改用 `--dsw-alias-card-fill` 与 `--dsw-alias-bg-module-platform`，禁止「白叠白」后再靠加硬边框补救。

### 3.2 动态强调色层（`--omnimux-accent-*`，已实现，占单屏 ≤ 10%）

默认种子色锁定为 **电光紫靛（`indigo`）**。后续支持用户在设置中切换 3 套同对比度标准预设，所有派生角色必须双主题独立满足 WCAG AA（正文与按钮文字 ≥ `4.5:1`，图形/聚焦环 ≥ `3:1`）。

| 派生 Token | Light（默认 `indigo` 电光紫靛） | Dark（默认 `indigo` 电光紫靛） | 唯一允许用途 |
| --- | --- | --- | --- |
| `--omnimux-accent-solid` | `{colors.accent-default.light.solid}` | `{colors.accent-default.dark.solid}` | 页内主行动胶囊 CTA、圆形发送键、Switch 开启轨道、选中指示 |
| `--omnimux-accent-hover` | `{colors.accent-default.light.hover}` | `{colors.accent-default.dark.hover}` | 主行动胶囊 Hover 态 |
| `--omnimux-accent-on-solid` | `{colors.accent-default.light.on-solid}`（`6.29:1`） | `{colors.accent-default.dark.on-solid}`（`9.86:1`） | 实心主按钮内文字与图标（深色模式用深墨 `#0B0D12`，避免刺眼白字） |
| `--omnimux-accent-container` | `{colors.accent-default.light.container}` | `{colors.accent-default.dark.container}` | 柔和色块容器：选中侧栏项、激活筛选胶囊、选中下拉项 |
| `--omnimux-accent-on-container` | `{colors.accent-default.light.on-container}`（在 `bg-base` `6.70:1`、`card-fill` `6.43:1`、`module-platform` `6.22:1`） | `{colors.accent-default.dark.on-container}`（在 `bg-base` `8.63:1`、`sidebar-fill` `8.03:1`、`card-fill` `7.44:1`） | 柔和色块容器内前景文字与图标 |
| `--omnimux-accent-ring` | `{colors.accent-default.light.ring}` | `{colors.accent-default.dark.ring}` | 键盘 `:focus-visible` 外环、选中媒体卡高亮框 |
| `--omnimux-accent-halo` | `{colors.accent-default.light.halo}` | `{colors.accent-default.dark.halo}` | 浮动主输入卡底缘微弱环境光晕（严禁铺满全屏或作为大面积背景光斑） |

可选动态预设种子（按相同 7 角色公式派生）：

- **`sky`（晴空靛蓝）**：Light `#2563EB` / `#FFFFFF`（`5.17:1`）；Dark `#8CC2FF` / `#0B0D12`（`10.44:1`）
- **`mint`（青柠森翠）**：Light `#047857` / `#FFFFFF`（`5.48:1`）；Dark `#6EE7B7` / `#0B0D12`（`12.75:1`）
- **`coral`（暖光珊瑚）**：Light `#C2410C` / `#FFFFFF`（`5.18:1`）；Dark `#FDBA74` / `#0B0D12`（`11.52:1`）

### 3.3 主 CTA 双变体与暗房特例

- **默认主 CTA（`accent` 胶囊）**：常规工作台页头、弹窗主确认、新建/保存/发送按钮，使用 `--omnimux-accent-solid` 配 `--omnimux-accent-on-solid`，强化活力与操作焦点。
- **暗房主 CTA（`ink` 胶囊）**：强视觉校色、摄影/视频成片对比等需要色彩完全退让的场景，保留 `--dsw-alias-button-primary-fill` 配 `--dsw-alias-label-primary-foreground` 的中性高对比胶囊。
- **视听媒体暗房特例**：视频播放器、首尾帧预览与成片放大画布在浅色模式下仍维持中性深暗底色，不漂白，避免干扰色彩判断。

### 3.4 语义状态色（Tonal 无硬框风格）

语义反馈统一消费宿主真实 `--dsw-alias-state-*` Token，采用柔和半透底色搭配同色系高对比文字，默认不加实线边框：

- **Success**：底 `--dsw-alias-state-success-tertiary` + 字 `--dsw-alias-state-success-primary`
- **Warning**：底 `--dsw-alias-state-warn-tertiary` + 字 `--dsw-alias-state-warn-label`
- **Error**：底 `--dsw-alias-interactive-bg-hover-danger` + 字 `--dsw-alias-state-error-primary`
- **Info**：底 `--dsw-alias-state-business-tertiary` + 字 `--dsw-alias-state-business-primary`

严禁将语义色用于装饰性胶囊或无业务含义的彩色圆点堆叠。

## 4. Surface Materials & Elevation

### 4.1 分组与层次优先级（Space First, Lines Last）

构建界面层次时严格按以下顺序逐级递增，能用前一级区分清楚时禁止追加下一级：

1. **留白与邻近性**（`4/8px` 网格间距）
2. **字阶与字重对比**（标题、数据与正文的清晰阶差）
3. **表面明度差**（`bg-base`、`card-fill`、`bg-module-platform` 温和色差）
4. **`0.5px` 光学内描边**（`--dsw-elevation-stroke`）
5. **材质与轻阴影**（`--dsw-elevation-soft` / `panel` / `prominent`）

禁止双层嵌套有边框卡片（Card-ception ≤ 2 层），禁止紧贴有边容器再画多余分割线，禁止给平铺无阴影色块在 Hover 时突然追加重投影。

### 4.2 三级材质规格（化解磨砂质感与防透底冲突）

| 级别 | 材质定位 | 视觉与 CSS 契约 | 适用范围 | 门禁约束 |
| --- | --- | --- | --- | --- |
| **L0** | 实体画布与托盘 | 100% 不透明中性表面，无阴影，按需叠加 `--dsw-elevation-stroke` | Stage 画布、内容卡片、表单分区、数据表 | 现行可用 |
| **L1** | 光学磨砂玻璃 | `backdrop-filter: blur(20px) saturate(180%)`；Light `rgba(255,255,255,0.78)`、Dark `rgba(27,27,29,0.76)`；叠加 `0.5px` 亮边与 `--dsw-elevation-soft`；`@media (prefers-reduced-transparency: reduce)` 自动退回实底 `--dsw-alias-bg-base` | 吸顶 `PageHeader`、底部浮动 `ComposerCard` Dock、画布悬浮工具条、全屏媒体悬浮控条 | 已实现（[theme/materials.ts](plugins/packages/dsh-ui-kit/src/theme/materials.ts) 与 [guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs) 显式白名单，L2 容器不可绕过） |
| **L2** | 高可读交互浮层 | 100% 不透明背板（`var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base))` 或 `rgb(from ... r g b / 1)`，严禁裸用 `--dsw-specific-menu` / `--dsw-menu-surface-fill`），叠加 `--dsw-elevation-panel` / `--dsw-elevation-prominent`，不使用模糊毛玻璃 | 下拉菜单、右键菜单、Popover、Modal Dialog、Toast | 现行强制执行（`POPOVER_NO_BACKDROP_BLUR` 与 `POPOVER_NO_TRANSLUCENT_MENU_TOKEN` 拦截） |

## 5. Typography & CJK Legibility Floor

### 5.1 字体栈（对齐宿主 `base.css`）

- **UI 无衬线栈**：`{typography.sans}`（macOS 自动命中 SF Pro + PingFang SC，零额外 Webfont 加载闪烁）。
- **代码与技术参数等宽栈**：`{typography.mono}`（刻意省略裸 `monospace` 尾部，防止 Windows 中文回退宋体）。
- **数字等宽策略**：凡动态变化或需纵向对齐的数字（KPI、余额、耗时、计数、时间戳）统一加 `font-variant-numeric: tabular-nums`，不为了数字单独引入第三套字体。

### 5.2 八档字阶规范

| 语义角色 | 字号 / 行高 | 字重 | 字距 | 适用场景 |
| --- | --- | --- | --- | --- |
| **KPI Metric** | `28px / 36px` | `700` | `-0.025em` | 看板核心数值、统计主指标（强制 `tabular-nums`） |
| **Page Title** | `20px / 28px` | `600` | `-0.015em` | 一级 Stage 主标题（与 `dsh-ui-kit` `PageHeader` 完全对齐） |
| **Section Title** | `16px / 24px` | `600` | `-0.01em` | 模态弹窗标题、区块分组头 |
| **Card Title** | `14px / 20px` | `600` | `0` | 卡片主标题、抽屉小标题（以字重拉开与正文层级） |
| **Body Reading** | `14px / 22px` | `400` | `0` | 表单说明、弹窗正文、空态描述、长段中文阅读 |
| **Control Text** | `13px / 18px` | `500` | `0` | 32px 控件文字、按钮、筛选器、紧凑表格行 |
| **Caption Meta** | `12px / 16px` | `400` | `0.005em` | 时间戳、徽章、表头、辅助元信息 |
| **Code Mono** | `12px / 18px` | `400` | `0` | 路径、ID、哈希、JSON 预览 |

### 5.3 中文可读性与命名红线

- 正文与关键信息严禁低于 `12px`（移动端/H5 文本输入框须 `>= 16px` 防止 iOS 自动放大）。
- 标题使用 `text-wrap: balance`，短说明段使用 `text-wrap: pretty`，避免多行中文标题被压缩到英文海报行高。
- 严禁使用中文间隔号作为 UI 文案分隔符；导航、Tab、筛选胶囊与按钮命名严格遵循 [ui-copy-naming.md](plugins/docs/contracts/ui-copy-naming.md)（中文分类胶囊 2 至 5 字、同排优先 4 字等长、禁用「与/和/及」并列拼接、下拉首项固定为 `全部`）。
- 常规列表与正文保持 `400–500` 字重，禁止大面积加粗或所有并列数字同时重粗。

## 6. Layout, Spacing & Concentric Shapes

### 6.1 间距标尺（4/8px 网格）

复用 Frontmatter `spacing`：`4px`（图标文字间距）、`8px`（默认控件间距）、`12px`（页头内距/紧凑分组）、`16px`（卡片标准内距与网格 gutter）、`20px`（一级 Stage 水平留白与大卡片内距）、`24px`（模块间纵向间距）、`32px`（区块分隔）、`48px`（空态/页面呼吸留白）。

### 6.2 双轨形状语法与同心圆角

本仓正式接管宿主 `corner-shape: superellipse(1.5)`（不支持该特性的内核自动优雅退回圆弧），按元素语义分为两条清晰轨道：

1. **骨架容器轨（Squircle，`corner-shape: superellipse(1.5)`）**：
   - 紧凑内嵌块 / `sm` 控件：`8px`（`--dsw-radius-sm`）
   - 常规输入框 / 下拉触发器 / 缩略图内框：`12px`（`--dsw-radius-md`）
   - 卡片 / 面板 / 模态弹窗：`16px`（`--dsw-radius-lg`）
   - 媒体外框托盘 / 抽屉浮卡：`20px`（`--dsw-radius-xl`）
   - 浮动主输入卡（`ComposerCard`）：`28px`（`--dsw-radius-panel`）
   - **同心圆角公式**（当 `padding <= 24px` 时必须严格遵守）：`outerRadius = innerRadius + padding`（例：外框 `20px` + `padding: 8px` → 内嵌媒体 `12px`；外框 `24px` + `padding: 10px` → 内嵌 `14px`）。
2. **动作与标签轨（Pill / Circle，`border-radius: 9999px` 或 `50%`）**：
   - 必须**显式配套 `corner-shape: round`**，防止 `superellipse(1.5)` 把胶囊两端或正圆压成方角。
   - 适用：主行动按钮 CTA、Tonal 次级按钮、侧栏选中胶囊、分段 Tabs 轨道与滑块、筛选 Chip、状态 Tag、圆形发送键与 Toast。

### 6.3 既有结构铁律（保留兼容）

- **控件高度基准**：桌面高密度工具栏保持 `32px` 基准（`sm` `28px`、`xs` `24px`）；触屏与移动端交互控件最小有效热区 `44px`（窄桌面按钮可通过 `::after` 扩展至 `>= 40px`）。
- **单行工具栏**：桌面视口下工具栏声明 `flex-wrap: nowrap`，搜索框弹性伸缩，主 CTA 右对齐（`margin-left: auto; flex-shrink: 0`）。
- **`PageHeader` 几何**：`min-height: 56px`、`padding: 12px 20px`、`border-bottom: none`、`-webkit-app-region: no-drag` 覆盖交互槽位。
- **欢迎页输入框宽度锁（`UI11`）**：新会话输入框顶部未吸底态与滚动吸底态严格锁定 `680px`（`DOCK_MAX_WIDTH = 680`），严禁擅自拉宽。

## 7. Motion Physics & Feedback Contract

### 7.1 三层动效模型

所有交互过渡只允许动画合成层属性（`transform`、`opacity`）与必要的颜色/边框变化，**严禁 `transition: all`**，**严禁动画 `width`/`height`/`padding`/`margin`**，不使用繁复水波纹：

| 层级 | 曲线与时长 | 适用范围 | 状态 |
| --- | --- | --- | --- |
| **Layer 1 瞬时触觉层** | `90ms` `{motion.ease-out}`，`scale(0.96)`（卡片 `0.985`） | 所有高频点击、Hover 与按压反馈（零初速度弹簧禁止用于此层，避免首帧发粘） | 已实现（[motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts)） |
| **Layer 2 轻阻尼弹簧层** | `320ms` `{motion.ease-spring}`（CSS `linear()`，约 4.8% 柔和过冲） | 仅限白名单：Tabs 滑块滑动、Switch 开关滑块、筛选胶囊选中切换、`IconSwap`、Popover/Toast 弹出进场 | 已实现（[motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts)、[IconSwap.module.css](plugins/packages/dsh-ui-kit/src/motion/IconSwap.module.css)、[Tabs.module.css](plugins/packages/dsh-ui-kit/src/tabs/Tabs.module.css)） |
| **Layer 3 静默快收层** | `140ms` `--omnimux-motion-dur-fast`（需要更舒缓的抽屉/面板退出可选 `200ms` `--omnimux-motion-dur-base`）`{motion.ease-exit}` | 所有浮层与弹窗退场（比进场快 30% 以上，退场零弹跳） | 已实现（[motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts)） |

- **光学微细节**：图标加文字按钮的图标侧内边距比文本侧少 `2px`；播放三角等非对称图形视觉右移 `+2px`。
- **减弱动效降级**：在 `@media (prefers-reduced-motion: reduce)` 下，[motion/tokens.ts](plugins/packages/dsh-ui-kit/src/motion/tokens.ts) 将 `--omnimux-motion-dur-*`（含 `dur-spring`）折叠为 `0ms`、`ease-spring` 折叠为 `linear`、`press-scale` 折叠为 `1`，并通过 `--omnimux-motion-reduced-opacity-transition`（`opacity 120ms linear`）统一收敛 `Button`、`Badge`、`IconSwap`、`ComposerCard` 的原地淡入淡出过渡；`Button` 与 `PageHeader` 加载态保留 `1.6s` 低频呼吸。

### 7.2 反馈纪律（Show, Don't Tell）

- 当开关、筛选、参数适配、视图切换或选中结果已经在控件或画布上直观可见时，**禁止再弹 Toast、Banner 或内联回执文字复读**。
- 浮层 Toast（绝不插入正常文档流造成布局跳动）仅限 3 类场景：① 失败或阻断性错误；② 需要用户介入补救的异常；③ 界面无直观变化的后台回执（如复制到剪贴板）。
- 严禁为方便自动化测试而在用户可见界面中塞入专用回执文案。

## 8. Core Component Specifications

### 8.1 全组件 9 态契约矩阵

所有可交互组件与视图交付前必须覆盖以下状态：

| 状态 | 规范要求 |
| --- | --- |
| Default | 以真实变长中英文标签与数字校验排版，不写占位假数据 |
| Hover | 中性平面微提亮或边框从 `l2` 升至 `l3`，不给无阴影平铺块突加重阴影 |
| Focus-Visible | `2px` 轮廓环（`--omnimux-accent-ring`），`outline-offset: 2px`，遵循键盘可见原则 |
| Active / Pressed | `scale(0.96)`（不小于 `0.95`），不引起邻近元素位移 |
| Selected | 使用 `--omnimux-accent-container` + `--omnimux-accent-on-container` 或 `2px` `--omnimux-accent-solid` 选中环 |
| Disabled | 降不透明度（约 `0.40–0.45`）+ 原生 `disabled` 或 `aria-disabled="true"` |
| Loading | 保留精确几何占位（`aspect-ratio` / 骨架高度），已知失败立刻退出 Loading |
| Empty | 说明当前为空的原因并给出至多 1 个清晰下一步操作按钮 |
| Error | 可恢复报错：说清「发生了什么、原因与下一步」，提供原地重试入口 |

### 8.2 关键组件引用表

- **`{components.page-header}`**（`dsh-ui-kit` `PageHeader`）：`20px/600/28px`，`min-height: 56px`，无底分割线；吸顶场景显式传 `surface="glass"` 启用 L1 磨砂玻璃。
- **`{components.button-primary-accent}` / `{components.button-primary-ink}`**（`dsh-ui-kit` `Button`）：`variant="primary"`（默认强调色）与 `variant="ink"`（暗房中性高对比）及 `variant="tonal"`、`danger` 默认 `9999px` Pill（配 `corner-shape: round`）；支持 `shape="default" | "pill"` 显式覆盖；`secondary` 与 `outline` 保持 `8px` 兼容；严禁在 `<Button>` 内嵌套块级 `<div>`（`UI12a`），严禁裸用原生 `<button>`（`UI01`）。
- **`{components.button-tonal}`**：无硬边框，依靠 `--dsw-alias-bg-module-platform` 浅底区分；当所在父容器标有 `data-surface="platform"` 时，按钮自动退回 `--dsw-alias-bg-base` + `--dsw-elevation-stroke` 以免融底。
- **`{components.segmented-tabs}`**（`dsh-ui-kit` `Tabs`）：轨道在浅色用 `module-platform`、深色用 `card-fill`，与 `bg-layer-3` 滑块形成明确对比；`aria-selected` 切换指示器已接入 `ease-spring`。
- **`{components.search-field}`** & **`{components.dropdown-select}`**（`SearchField` / `DropdownSelect`）：Squircle `12px` 触发器；下拉菜单强制使用 L2 高不透明面板，支持外部点击与 `Escape` 关闭，严禁裸用原生 `<select>`（`UI01`）；筛选首项固定为 `全部`。
- **`{components.media-card-tray}`**（`MediaCard variant="tray"`）：`16:10` 无外框托盘，严格遵守 `20px = 12px + 8px` 同心圆角，图片加 `1px` 纯中性内描边（`outline-offset: -1px`），选中态使用 `--omnimux-accent-solid`，封面严禁浮贴非交互角标或重黑遮罩。
- **`{components.composer-card}`**（`ComposerCard`）：`28px` Squircle 圆角，支持 `surface="glass"` 可选 L1 磨砂与聚焦微弱 `--omnimux-accent-halo`，右侧 `32px` 圆形主发送按钮（配 `corner-shape: round`），遵循 `UI11` 680px 宽度锁。
- **`{components.modal-dialog}`**（`ModalDialog`）：L2 高不透明主体，`16px` Squircle 圆角，打开时锁滚动并记录触发焦点，关闭时恢复焦点。

## 9. Responsive Behavior & Touch Ergonomics

| 断点区间 | 典型场景 | 布局与折叠策略 |
| --- | --- | --- |
| `>= 1280px` | 宽屏桌面工作台 | 完整左侧栏 + 单行 `PageHeader`（含嵌入 Tabs）+ 4 列媒体网格 |
| `960–1279px` | 标准桌面窗口 | 保留侧栏或支持收起，媒体网格自适应 3 列，工具栏保持单行 |
| `721–959px` | 紧凑分栏 / 窄窗口 | 次级页头锚点收纳，卡片网格降为 2 列 |
| `<= 720px`（含 `390px` 验收基线） | 窄屏 / 移动视口 | 侧栏折叠为紧凑单行横排无溢出导航，卡片 1 至 2 列，弹窗宽度约束 `calc(100vw - 24px)`，零横向滚动溢出 |

- **热区底线**：触屏与移动端交互目标 `>= 44px`；桌面密集工具栏保留 `32px` 视觉高度但确保小色点/微图标通过 `::after` 扩展有效点击区（`>= 40px`）。
- **SVG 元素显隐守卫**：切换 `SVGElement` 显隐时禁止仅依赖 JS 属性 `el.hidden = true`（`SVGElement` 原型无该映射），必须配合 `el.toggleAttribute("hidden", flag)` 与 CSS `[hidden] { display: none !important; }`（对齐 `UI12b` 契约）。

## 10. Do's, Don'ts & Automated Gates

### 必须执行（Do）

1. **只消费真实 Token**：底板与文字 100% 消费宿主允许列表中的 `--dsw-*`；产品级动态强调色与动效统一收敛至 `--omnimux-*`。
2. **先留白与面色差，后描边**：浅色卡片用 `card-fill` / `module-platform` 建立层次。
3. **形状显式配对**：Squircle 容器严格算同心圆角；所有 `9999px` / `50%` 胶囊与正圆同步声明 `corner-shape: round`。
4. **单图标家族**：优先复用 `@deepseek-ai/dsh-client-ui-primitives` 原生矢量图标，缺省时用单色 `currentColor` SVG，线宽与邻近字重匹配。
5. **保持浮层可点击与不透底**：L2 菜单/弹窗使用 100% 不透明 `--dsw-alias-bg-layer-2`（配 `--dsw-alias-bg-base` 回退）并绑定外部点击与 `Escape` 关闭，严禁裸用 `--dsw-specific-menu` / `--dsw-menu-surface-fill`。

### 严禁事项（Don't）

1. 严禁引用 §2.2 列出的幽灵 `--dsw-*` Token 或硬编码裸 Hex / `rgba()`（`UI03`）。
2. 严禁裸用原生 `<button>` / `<select>`（`UI01`）或在业务 JSX 中写内联业务样式 `style={{ ... }}`（仅限 CSS 变量传参与关页保活 `display: none`，`UI02`）。
3. 严禁使用 Emoji 或 Unicode 字符充当 UI 图标（`UI04`）。
4. 严禁对 L2 菜单、弹窗或侧栏浮层强加 `backdrop-filter` 透底（`UI05` 与 [guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs)）；L1 磨砂玻璃仅限登记白名单且须配 `--omnimux-surface-l1-bg` 或 `alpha >= 0.65` 与 `prefers-reduced-transparency` 回退。
5. 严禁把动态强调色铺满页面背景或超过单屏可视面积 `10%`。
6. 严禁在封面缩略图叠贴非交互装饰胶囊、角标或高遮挡渐变蒙层；严禁在正文中使用中点分隔符。
7. 严禁编写 `transition: all` 或破坏 `UI11`（新会话输入框 `680px` 锁）与 `UI12`（`<Button>` 禁嵌 `<div>`、`[hidden]` 防覆写）。

### 对应自动化门禁

- 插件客户端 `UI01–UI12`：[guard-ui-design.mjs](plugins/scripts/guard-ui-design.mjs)、[guard-ui-rules.mjs](plugins/scripts/guard-ui-rules.mjs)、[guard-ui-formatter.mjs](plugins/scripts/guard-ui-formatter.mjs)
- 宿主 Token 白名单与棘轮：[verify-dsw-tokens.mjs](plugins/scripts/verify-dsw-tokens.mjs)
- 浮层防透底：[guard-no-transparent-popover.mjs](plugins/scripts/guard-no-transparent-popover.mjs)
- 文档链接与规范：[doc-lint.mjs](plugins/scripts/doc-lint.mjs)

## 11. Iteration Guide, Agent Prompt & Known Gaps

### 11.1 单组件迭代协议

1. 每次只迭代 1 个组件或共享原语，直接引用顶部 YAML key（如 `{components.button-primary-accent}`、`{materials.l2-high-opacity-popover}`），不在文档或代码中重复散写裸色值。
2. 某单一页面的特殊业务布局或历史特例下沉到该任务的 `specs/*.spec.md`，**不得污染本根文件**。
3. 任何偏离本规范的新增数值（字号、圆角、阴影、材质层级）须先评审修订 `DESIGN.md` 再改实现。

### 11.2 AI Agent UI 生成标准指令模板

```text
依据仓库根目录 DESIGN.md（v3.0.0）实现或精修 UI：
1. 中性画布、文字与边框 100% 消费 dsw-token-allowlist.json 中存在的 --dsw-alias-* / --dsw-specific-* Token（严禁幽灵 Token 与裸 Hex/rgba）。
2. 浅色下用 --dsw-alias-card-fill 与 --dsw-alias-bg-module-platform 建立面层差，避免白叠白加硬框；动态强调色默认使用电光紫靛 indigo（单屏面积 <= 10%）。
3. 容器骨架使用 Squircle（superellipse(1.5)）与同心圆角（outer = inner + padding）；胶囊与正圆显式配 corner-shape: round。
4. 材质按 L0（实体）/ L1（磨砂白名单，配 reduced-transparency 回退）/ L2（100% 不透明 `--dsw-alias-bg-layer-2`，禁裸用 `--dsw-specific-menu` / `--dsw-menu-surface-fill`）分层；遵守 UI01-UI12、Show Don't Tell、无中点文案与双主题 AA 对比度校验。
5. 动效禁止 transition: all，按压保持 90ms ease-out scale(0.96)，状态切换遵循 prefers-reduced-motion 降级。
```

### 11.3 Known Gaps（后续待落地项）

1. **产品设置页动态强调色切换入口**：[theme/accent.ts](plugins/packages/dsh-ui-kit/src/theme/accent.ts) 已提供 `--omnimux-accent-*` 导出与 `applyAccentPreset` / `subscribeAccentPreset` / `localStorage` 持久化接缝，宿主设置页内面向用户的可视化配色选择器尚未接入。
2. **macOS Electron 真机材质验证**：`corner-shape: superellipse(1.5)` 与 `backdrop-filter: saturate(180%) blur(20px)` 在不同 GPU 驱动及 Electron 版本下的渲染一致性，尚待真机合成环境复核。
3. **跨插件存量界面迁移**：`omnimux-client` 各业务插件仍存在旧版样式规则与部分历史注释提及小写 `design.md`，将在后续各插件独立改动中逐步对齐本规范与 `dsh-ui-kit` 新原语。
