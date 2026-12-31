# dsh-ui-kit

DeepSeek Harness 插件共用 UI 包。扩容结构性组件与原子控件：Button / SearchField / InputField / Toolbar / FilterBar / Dialog / EmptyState / StageContainer / PageHeader / Tabs / StatBar，几何对齐 OmniMux 工作台（控件 32px，工具栏 44–48px），颜色 100% 消费官方 `--dsw-alias-*` / `--dsw-specific-*` Token。

这是 **共享组件库**，不是 Cordis 插件：没有 `dsh.bundle` / `cordis.patch.yml`。消费方（personal / product 插件的 Client bundle）把它打进自己的 `client.js`，并把 `react`、`react-dom`、`@deepseek-ai/dsh-client-ui-primitives` 保持 external。

## 设计约束与裁定真源

| 项 | 约定与裁定 |
|---|---|
| **一级 Stage 主标题** | **`20px / 600 / 28px`**（唯一真源：[DESIGN.md](../../../DESIGN.md) §5 "Page Title"） |
| **页头几何** | `padding: 12px 20px`、`min-height: 56px`、`border-bottom: none`、`-webkit-app-region: no-drag` |
| **副标题** | `13px / 400 / 18px`，色值 `var(--dsw-alias-label-secondary)` |
| **颜色** | 底层中性色与状态色只写 `var(--dsw-alias-*)` / `var(--dsw-specific-*)`，动态强调色与 L1 材质统一消费 `var(--omnimux-accent-*)` / `var(--omnimux-surface-l1-*)`；`.module.css` 与 `.tsx` **严禁 Hex / rgba 字面量** |
| **高度** | Button / Search / Input / DropdownSelect / Tabs = 32px；`sm` 28px；`xs` 24px |
| **圆角** | 骨架容器 Squircle 8/12/16/20/28px（`MediaCard tray` 遵守 `20px = 12px + 8px` 同心圆角）；`Button` 主操作 `primary` / `ink` / `tonal` / `danger`、非复合 `ghost`、`Tabs pill` 与 `Badge capsule` 为 `9999px`（显式 `corner-shape: round`） |
| **图标** | 官方 primitives `Icon*` 组件，**严禁 emoji / 字符图标** |
| **下拉** | 官方 `Menu`，**严禁裸 `<select>`** |
| **弹窗** | 官方 `Modal` 外壳 |
| **主题** | 跟随宿主 light / dark，靠 CSS 变量级联，**禁止任何 JS 主题切换或 filter 覆写** |

## 安装

在仓内 `plugins/plugins/<plugin>/package.json` 声明 semver 范围（由仓库根 pnpm workspace 本地解析，且兼容 npm 发布校验；禁止在可发布插件中写 `file:`、`link:` 或 `workspace:` 说明符）：

```json
{
  "dependencies": {
    "dsh-ui-kit": "^0.1.4"
  }
}
```

peer：`react`、`react-dom`、`@deepseek-ai/dsh-client-ui-primitives`（与宿主 ModuleLoader 共享，零冗余打包）。

消费方 tsdown / bundler 必须 external：

```ts
["react", "react-dom", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives"]
```

## 请求的额度反馈

账号、发布、灵感和分析页通过 `dsh-ui-kit/quota-request` 调用 Hub 的额度预检和提示接口。交互入口可用 `userInitiated` 标记主动重试。仅提示的请求直接送达 Host，由 Host 响应触发额度提示。

## 组件 API

### 1. PageHeader

一级 Stage 顶栏标准页头。标题字号严格采用裁定真源 **`20px / 600 / 28px`**。

```tsx
import { PageHeader } from 'dsh-ui-kit'

<PageHeader
  title="资产库"
  tabs={{
    items: [
      { id: 'all', label: '全部' },
      { id: 'roles', label: '角色' },
      { id: 'scenes', label: '场景' },
    ],
    activeId: tabId,
    onChange: setTabId,
  }}
  actions={<Button variant="primary">新建资产</Button>}
  onRefresh={handleRefresh}
  refreshing={isRefreshing}
  onClose={handleClose}
/>
```

| Prop | 类型 | 说明 |
|---|---|---|
| `title` | `ReactNode` | 页面主标题（字号 `20px / 600 / 28px`；string 时自动渲染 `<h1>`） |
| `subtitle` | `ReactNode` | 次级描述文案（字号 `13px / 400 / 18px`） |
| `badge` | `ReactNode` | 紧跟标题的角标/计数器 |
| `breadcrumb` | `ReactNode` | 标题上方的面包屑导航 |
| `tabs` | `{ items, activeId, onChange }` | 顶部三段式分段器（嵌入式 Tabs） |
| `actions` | `ReactNode` | 右侧自定义操作区域（如主行动点按钮） |
| `onRefresh` | `() => void | Promise<void>` | 刷新回调（自动渲染 IconButton + IconRefreshOutline16） |
| `refreshing` | `boolean` | 刷新旋转态（对 `IconRefreshOutline16` 应用旋转动画、设置 `aria-busy` 并禁用） |
| `refreshTitle` | `string` | 刷新按钮 Tooltip（按语言默认为 `'Refresh'` / `'刷新'`） |
| `onClose` | `() => void` | 关闭回调（自动渲染 IconButton + IconCloseOutline16） |
| `closeTitle` | `string` | 关闭按钮 Tooltip（按语言默认为 `'Close'` / `'关闭'`） |
| `surface` | `'transparent' \| 'glass'` | 可选材质，`'glass'` 启用 L1 光学磨砂（自动带 `data-omnimux-surface="l1-glass"` 与 reduced-transparency 降级） |

---

### 2. Tabs

独立可复用的分段切换器。满足 `role="tablist"` / `role="tab"` / `aria-selected` 无障碍标准。

```tsx
import { Tabs } from 'dsh-ui-kit'

<Tabs
  items={[
    { id: 'overview', label: '概览' },
    { id: 'logs', label: '执行日志' },
    { id: 'settings', label: '设置', disabled: true },
  ]}
  activeId={activeTab}
  onChange={setActiveTab}
  size="default" // 'default' (32px) | 'sm' (28px)
/>
```

| Prop | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `items` | `PageHeaderTabItem[]` | **必填** | 选项列表（含 id, label, badge, disabled） |
| `activeId` | `string` | **必填** | 当前选中的 Tab ID |
| `onChange` | `(id: string) => void` | **必填** | 切换选中项回调 |
| `variant` | `'underline' \| 'pill'` | `'underline'` | 风格变体（下划线或胶囊滑块） |
| `size` | `'default' \| 'sm'` | `'default'` | 高度规格（`pill`: 32px / 28px；`underline`: 44px / 36px） |
| `reorderable` | `boolean` | `false` | 开启后支持长按约 250ms 拖拽排序与 `Alt + ←/→` 键盘调序（默认关闭） |
| `orderStorageKey` | `string` | `undefined` | 持久化排序的 `localStorage` 键名（配合 `dsh-ui-kit/tab-order` 的 `resolveInitialTabId` 在重开页面时默认落首位） |
| `order` | `readonly string[]` | `undefined` | 受控顺序 ID 数组（优先级高于本地存储） |
| `onReorder` | `(orderedIds: string[]) => void` | `undefined` | 顺序变化后的回调 |
| `dragHoldMs` | `number` | `250` | 进入拖拽态的长按阈值（毫秒） |

纯函数子路径 `dsh-ui-kit/tab-order` 零依赖导出 `TAB_ORDER_CHANGE_EVENT`、`normalizeTabOrder`、`applyTabOrder`、`reorderTabIds`、`readTabOrder`、`writeTabOrder`、`resolveInitialTabId`、`computeDragReorderLayout` 与 `resolveDragTargetIndex`。

---

### 3. StatBar

指标看板栏，供 accounts、analytics 等概览数据卡片消费。趋势图标强制消费官方 primitives `IconChevron*`。

```tsx
import { StatBar } from 'dsh-ui-kit'

<StatBar
  items={[
    {
      key: 'total',
      label: '总发布量',
      value: '1,248',
      trend: { direction: 'up', value: '+12.5%' },
      extra: '较上周同比',
    },
    {
      key: 'fail',
      label: '失败任务',
      value: '3',
      trend: { direction: 'down', value: '-2' },
      extra: '已自动告警',
    },
  ]}
/>
```

| Prop | 类型 | 说明 |
|---|---|---|
| `items` | `StatItem[]` | 指标项数组（key, label, value, trend, extra） |
| `trend.direction` | `'up' | 'down' | 'neutral'` | 趋势方向（自动绑定成功/错误/次级色彩与官方 Chevron 图标） |
| `trend.value` | `string` | 趋势文案（如 "+12%"） |

---

### 4. Button / IconButton

```tsx
import { Button, IconButton } from 'dsh-ui-kit'
import { IconPlusOutline16, IconRefreshOutline16 } from '@deepseek-ai/dsh-client-ui-primitives'

<Button variant="primary" leadingIcon={<IconPlusOutline16 />} loading={saving}>
  保存
</Button>

<IconButton aria-label="刷新" variant="ghost" onClick={reload}>
  <IconRefreshOutline16 />
</IconButton>
```

| Prop | 值 |
|---|---|
| `variant` | `primary`（动态强调色 Pill）`ink`（暗房中性高对比 Pill）`tonal`（柔和无框 Pill）`secondary`（默认，8px）`ghost`（非复合 Pill）`outline`（8px）`danger`（Pill） |
| `shape` | 可选 `default`（8px Squircle）或 `pill`（9999px + `corner-shape: round`） |
| `size` | `default` 32px / `sm` 28px / `xs` 24px |
| `loading` | 内置 `IconLoadingOutline16` 旋转；同时 disabled |
| `leadingIcon` / `trailingIcon` | 16px 图标槽 |
| 复合多子元素 | 传入 2 个及以上 React 元素子节点时自动启用 `display: contents` 标签槽，避免外层 `flex-direction` / `gap` / `justify-content` 失效；单标签保持常规盒模型与截断 |
| IconButton `aria-label` | 必填；缺 `title` 时用作 Tooltip |

---

### 5. SearchField

```tsx
<SearchField
  placeholder="搜索账号"
  shortcut="⌘K"
  debounceMs={200}
  onValueChange={setQuery}
  onClear={() => setQuery("")}
  stretch
/>
```

---

### 6. InputField / DropdownSelect

```tsx
<InputField
  label="显示名"
  prefix={<IconUserOutline16 />}
  hint="用于侧栏展示"
  error={errors.name}
  required
/>

<DropdownSelect
  aria-label="状态"
  prefix="状态"
  value={status}
  options={[
    { value: 'all', label: '全部' },
    { value: 'live', label: '已连接' },
  ]}
  onChange={setStatus}
/>
```

`DropdownSelect` 支持可选 `prefix?: ReactNode`，用于在收起态按钮内左侧展示轻量筛选维度前缀（例如 `平台`、`分组`、`状态`），同时首项下拉选项仍严格保持 `全部`。

---

### 7. Toolbar / FilterBar

```tsx
<FilterBar
  search={<SearchField stretch placeholder="搜索" onValueChange={setQ} />}
  filters={<DropdownSelect aria-label="平台" value={platform} options={platforms} onChange={setPlatform} />}
  actions={<Button variant="primary" leadingIcon={<IconPlusOutline16 />}>新建</Button>}
/>
```

---

### 8. Dialog / ModalDialog / ConfirmModal

`ModalDialog` 的 `titleIcon` 可在标题旁放置装饰图标。传入图标时，宿主 Modal 提供遮罩、键盘与焦点管理，读屏使用 `title` 作为弹窗名称。

```tsx
<ModalDialog open={open} onClose={close} title="编辑资产" footer={<Button variant="primary">保存</Button>}>
  <InputField label="名称" value={name} onChange={...} />
</ModalDialog>

<ConfirmModal
  open={ask}
  title="删除账号"
  message="删除后不可恢复。"
  confirmLabel="删除"
  confirmVariant="danger"
  onConfirm={remove}
  onClose={() => setAsk(false)}
/>
```

---

### 9. GenWaveCard

点阵生成动效卡（canvas 绘制 28×29 点阵 + 尺寸/亮度双波场 + 同层椭圆进度胶囊）。**固定深色既定视觉**：色值封装在 `genWavePalette.ts`（实测色），不消费 `--dsw-alias-*`；深色宿主直接放置即可。

```tsx
import { GenWaveCard } from 'dsh-ui-kit'

<GenWaveCard statusText="Listing uploaded files and workspace path" />
<GenWaveCard statusText={task.label} progress={task.pct} />
```

| Prop | 类型 | 说明 |
|---|---|---|
| `statusText` | `string` | 顶部任务文案（外部供给） |
| `progress` | `number` | 0–100；传入后外部接管，停演示缓动 |
| `autoProgress` | `boolean` | 默认 `false`（仅在传 `true` 时跑 0→96% 演示缓动；否则仅在传入真实 `progress` 时显示进度胶囊） |
| `className` / `style` | — | 根元素透传；`prefers-reduced-motion` 下定格参考帧 |

---

### 10. Workbench 侧栏入口（`createWorkbenchSidebarEntry` / `createWorkbenchStageStore`）

所有挂载在左侧栏“新会话”下方的 Workbench Tab 一级入口统一复用 `createWorkbenchSidebarEntry`，无需在各插件内复制 `window.__omnimuxWorkbench` 轮询垫片（完整全局接缝清单见 [client-window-seams.md](../../docs/contracts/client-window-seams.md)）。

```js
import { createWorkbenchSidebarEntry } from 'dsh-ui-kit'

export function mountSidebarEntry(_stage, t, locale) {
  return createWorkbenchSidebarEntry({
    id: 'omnimux-assets',
    rank: 6,
    tabId: 'omnimux-assets:library',
    label: () => t('nav'),
    iconSvg: ICON,
    locale,
    access: 'offline',
    customClassName: 'omnimux-assets-entry',
    datasetKey: 'data-omnimux-assets-entry',
  })
}
```

需要单独复用 6 方法 `StageStore` 适配器（如 `omnimux-clip` 传递自定义 `path` 或需在无 DOM 的 Node 单测中直接导入）时，直接从零依赖子路径 `dsh-ui-kit/workbench-stage-store` 调用 `createWorkbenchStageStore({ tabId, title, path })`。

---

### 11. 社媒 6 原型卡片与自然列流瀑布流（`dsh-ui-kit/social-card`）

按需子路径，未导入时零打包体积开销，供灵感社区画廊与会话搜索工具视图共享：

- `SocialPostCard`：按内容结构呈现 6 类原型（`article`、`social-post`、`short-video`、`photo-feed`、`landscape-video`、`web-link` / `raw-media`），支持 `default` 与 `compact` 密度，提供 `topLeftSlot` / `topRightSlot` / `hoverActions` / `statusOverlay` 业务插槽，颜色 100% 消费官方 `--dsw-alias-*` / `--dsw-static-*` Token，自动适配亮/暗主题。
- `MasonryGrid`：基于 CSS Flex 纵向列容器与稳定键映射缓存的自然瀑布流，支持 `maxColumns` 约束与增量追加不跳列。
- `SocialSearchToolView`：面向聊天 `tool.call.toolview` 槽位的社媒搜索 / 创作者作品 / 单帖 / 灵感检索视图组件，内置折叠标题栏、原始 JSON 查验、渐进展开与双列紧凑瀑布流（窄屏或单条自动切换单列），并开放 `canSaveToInspiration` / `onSaveToInspiration` / `onOpenPost` 回调。
- `parseSocialToolBlock()` / `isSafeHttpUrl()` / `isSafeMediaSrc()` / `formatSocialRelativeTime()`：零 DOM / 零网络纯解析与安全过滤工具，将运行态与各类平台异构载荷规整为 5 态（`running` / `ready` / `empty` / `error` / `passthrough`）渲染模型。
- `resolveSocialCardArchetype()` / `resolveOutlierBadges()` / `SocialPlatformMark`：原型判定、真实后端离群指标渲染（无数据不伪造）及平台来源标识。

```tsx
import {
  MasonryGrid,
  SocialPostCard,
  SocialSearchToolView,
  estimateArchetypeWeight,
  parseSocialToolBlock,
} from 'dsh-ui-kit/social-card'
```

---

### 12. 统一素材与媒体选择弹窗（`dsh-ui-kit/picker-dialog` / `picker-primitives` / `picker-dialog-contract`）

按需子路径，未导入时零打包体积开销，沉淀 OmniMux 统一 1016px（6 列 156px 微卡 + 16px 间距）选择器规范，供 Hub（资产库/产品库/灵感库）与垂直插件（如 `omnimux-influencer`）共享单一真源：

- **`dsh-ui-kit/picker-dialog`**：开箱即用完整组件入口，导出绑定官方 `ModalDialog` 与 `Button` 的 `MediaPickerDialog`、`PickerFooter`、`PickerEmpty` 以及全部基础原语与契约函数（`Tab-as-Header` 单层顶栏 + 外置 `ModalCloseButton` + 左侧提示或 `PickerFilterPills` + 右侧 220px `PickerSearchInput` + 6 列微卡网格 + 首位虚线 `PickerAddCard` 本地上传与拖拽 + 单选/多选配额与页脚操作）。
- **`dsh-ui-kit/picker-primitives`**：仅依赖 `react` 与 `react/jsx-runtime` 的纯原语入口，导出 `MediaPickerDialogBase`（支持注入宿主 `DialogComponent` 与 `ButtonComponent`，适用于需在裸 Node/Stage 门禁环境中保持零 `.css` 导入的插件）、`ModalCloseButton`、`PickerHeaderTabs`、`PickerToolbar`、`PickerFilterPills`、`PickerSearchInput`、`PickerFooterBase`、`PickerEmptyBase`、`PickerAddCard` 与 `PickerCard`。
- **`dsh-ui-kit/picker-dialog-contract`**：零运行期外部依赖的样式与几何契约真源，导出 `PICKER_DIALOG_CLASS`、`PICKER_DEFAULT_LAYOUT`、`pickerDialogWidth`、`pickerExpectedWidthFromLayout`、`buildPickerDialogShellCss`、`injectStyleOnce`、`ensureMediaPickerStyles` 与 `ensureModalCloseButtonStyles`。

```tsx
import { MediaPickerDialog } from 'dsh-ui-kit/picker-dialog'
```

---

### 13. 媒体卡片（`MediaCard` / `CardGrid`）

`MediaCard` 默认提供 `variant="boxed"` 框式卡片（兼容现有产品与资源视图），并支持 `variant="tray"` 与 `aspectRatio="16:10"` 无外框托盘样式（同款于资产库 16:10 圆角展台 + 无框标题行与相对时间底栏）：

```tsx
import { Badge, CardGrid, IconButton, MediaCard } from 'dsh-ui-kit'

<CardGrid minItemWidth="min(220px, 100%)" gap="16px">
  <MediaCard
    variant="tray"
    aspectRatio="16:10"
    coverNode={mediaNode}
    cornerActions={quickActionBtn}
    badge={<Badge size="sm" shape="capsule">角色</Badge>}
    title="角色 非二元性别 成年 欧洲裔"
    titleActions={moreMenu}
    subtitle="3小时前"
    onClick={handlePreview}
  />
</CardGrid>
```

---

## 本地开发与构建

```bash
cd plugins/packages/dsh-ui-kit   # 从本仓根目录出发
pnpm typecheck
pnpm build
node --test src/kit-export.test.js
```

产物：`lib/index.js`、`lib/social-card.js`、`lib/picker-dialog.js`、`lib/picker-primitives.js`（均含对应 `.d.ts` 与 `.js.map`）。CSS Modules 在构建期哈希为 `dshUk-<file>-<local>`，运行时注入 `<style data-dsh-ui-kit>`，消费方无需再配 CSS loader。

## 其余导出组件与子路径

- **顶层组件与工具**（`src/index.ts`）：`Table` / `TableHeader` / `TableBody` / `TableRow` / `TableHead` / `TableCell` / `DataTable`、`Drawer` / `DrawerPortal`、`CopyButton`、`SelectableTile`、`Switch`、`Divider`、`Badge`、`EmptyState`、`StageContainer`、兼容 `Icon*` 导出，以及 `copyToClipboard` / `focusFirstDescendant` / `trapFocus` / `createPortalSafe` / `resolvePortalContainer`。
- **额外子路径**：`dsh-ui-kit/model-brands`（模型品牌展示辅助）与 `dsh-ui-kit/release-channel`（发布渠道判定）。

## 原生文件选择

`dsh-ui-kit/native-file-picker` 把需要真实文件路径的选择入口接到桌面主窗口，在浏览器里调用传入的 Host 请求。调用方继续使用既有的结果结构和业务校验。取消返回空路径，失败携带错误码和消息。

## 统一动效语言与状态原语

- **`--omnimux-motion-*` 动效 Token**（`src/motion/tokens.ts`，首次导入自动注入 `<style data-dsh-ui-kit="omnimux-motion-tokens">`）：
  - 曲线：`--omnimux-motion-ease-out`（`cubic-bezier(0.16, 1, 0.3, 1)`，微交互/浮层入场与原地淡出）、`--omnimux-motion-ease-spatial`（`cubic-bezier(0.32, 0.72, 0, 1)`，抽屉/开关空间过渡）、`--omnimux-motion-ease-spring`（CSS `linear()` 轻阻尼弹簧，320ms，用于 `Tabs` 滑块与 `IconSwap`）、`--omnimux-motion-ease-exit`（`cubic-bezier(0.32, 0, 0.67, 0)`，视口边缘退场）、`--omnimux-motion-ease-linear`（旋转加载与线性进度条）。
  - 时长：`--omnimux-motion-dur-press`（`90ms`）、`--omnimux-motion-dur-fast`（`140ms`）、`--omnimux-motion-dur-base`（`200ms`）、`--omnimux-motion-dur-sheet`（`260ms`）、`--omnimux-motion-dur-spring`（`320ms`）、`--omnimux-motion-dur-reduced-opacity`（`120ms`）；在 `prefers-reduced-motion: reduce` 下折叠为 `0ms`、`ease-spring: linear` 与 `scale = 1`，统一提供 `--omnimux-motion-reduced-opacity-transition`（`opacity 120ms linear`），加载态保持低频轻呼吸而不冻死。

## 动态强调色与 L1 光学材质

- **`--omnimux-accent-*` 动态强调色层**（`src/theme/accent.ts`，自动注入 `<style data-dsh-ui-kit="omnimux-accent-tokens">`）：
  - 默认种子色为 `indigo`（电光紫靛：Light `#4F46E5` / Dark `#B0B2FF`），内置 `sky`（晴空靛蓝）、`mint`（青柠森翠）、`coral`（暖光珊瑚）3 套同对比度标准预设。
  - 导出 `ACCENT_PRESETS`、`applyAccentPreset`、`readAccentPreset`、`initAccentPreference`、`subscribeAccentPreset` 等接缝；完全依赖纯 CSS `body[data-ds-dark-theme]` 级联切换明暗。
- **`--omnimux-surface-l1-*` 光学磨砂材质层**（`src/theme/materials.ts`，自动注入 `<style data-dsh-ui-kit="omnimux-material-tokens">`）：
  - 为 `PageHeader surface="glass"` 与 `ComposerCard surface="glass"` 提供 `rgba(255, 255, 255, 0.78)` / `rgba(27, 27, 29, 0.76)` 与 `blur(20px) saturate(180%)`，并在 `prefers-reduced-transparency: reduce` 下退回 `--dsw-alias-bg-base` 与 `none`。
  - `Badge` 语义状态变体采用无硬边框 tonal 风格并显式声明 `corner-shape: round`。
- **共享原语**：
  - `usePresence(open, exitMs)`：可打断双帧入场与定时退场生命周期（滚动锁、焦点陷阱与 `Escape` 必须绑定 `open` 而非 `mounted`）。
  - `IconSwap`：纯合成层 `scale(0.65 -> 1) + opacity` 原地双态切换（无 `blur` 滤镜，零宽度跳动）。
  - `AnimatedNumber`：全量等宽数字（`tabular-nums`），仅在实时增量场景显式 `animate={true}` 补间。
  - `usePrefersReducedMotion()` / `getPrefersReducedMotion()`：SSR/JSDOM 安全的系统减弱动态效果订阅。

## 社媒平台原语（`dsh-ui-kit/social-platforms`）

- **`dsh-ui-kit/social-platforms`**：零 DOM 依赖子路径，导出规范平台列表 `CANONICAL_PLATFORMS`（`['tiktok', 'instagram', 'youtube', 'x', 'facebook']`）、全量运营平台列表 `EXTENDED_SOCIAL_PLATFORMS`（追加 `douyin`、`xhs`、`kuaishou`、`wechat-channels`、`bilibili`）、显式方言转换（`normalizePlatformId` / `toSocialPlatformId` 输出运营存储方言 `xhs`/`wechat-channels`、`toContentPlatformId` 输出内容目录方言 `xiaohongshu`/`wechat-channels`、`toWorkflowPlatformId` 输出视频提取方言 `xiaohongshu`/`wechat_channels`、`toAnalyticsPlatformId` 输出分析网关方言 `twitter`）、点边界域名匹配与平台识别（`PLATFORM_HOST_DOMAINS`、`normalizeSocialHostname`、`hostMatchesDomain`、`urlMatchesDomains`、`detectPlatformFromHost`、`detectPlatformFromUrl`）、多平台 URL/ID 提取及标准直链合成（`extractTikTokPost`、`extractTikTokVideoId`、`extractTweetId`、`extractYouTubeVideoId`、`extractYouTubeChannelId`、`extractInstagramPost`、`extractInstagramShortcode`、`extractDouyinVideoId`、`extractXhsNoteId`、`synthesizedPostUrl`），以及平台元数据查询 `getPlatformMeta(id)`（统一展示名、官方品牌色常量与 `var(--dsw-alias-label-secondary)` 未知平台回退），与全平台矢量徽标及单色图形规格 `SOCIAL_PLATFORM_ICONS` / `getPlatformIconSpec(id)`（含 `badge`/`mono` 双变体与 `badgeSurface` 对比度策略）。
- **`dsh-ui-kit/masonry-layout`**：零 DOM 依赖子路径，导出跨插件通用的瀑布流分列算法（`DEFAULT_ASPECT_RATIO`、`CARD_CHROME_RATIO`、`cardRatioOf`、`cardHeightOf`、`distributeColumns`、`columnsForWidth`）。

## 专家像素头像

`dsh-ui-kit/pixel-avatar` 的 `generatePixelAvatarDataUrl(seed, { size })` 在浏览器和 Node 中按同一种子生成确定性 SVG data URL。输入框和专家市场使用同一实现，市场构建将它打包进 Host 的头像模块，使已安装的旧版 UI kit 仍可使用。

### 14. 浮动输入卡（`ComposerCard`）

对齐宿主对话输入框视觉与交互语义的可复用浮动输入卡容器：默认渲染 `--dsw-radius-panel`（`28px`）圆角卡片与无边框可滚动输入视口，支持 `surface="solid" | "glass"`（`glass` 启用 L1 磨砂玻璃与 `data-omnimux-surface="l1-glass"`），聚焦叠加微弱 `--omnimux-accent-halo`，右侧内置 `32px` 圆形主行动点按钮（支持 `"send"` / `"stop"` / `"sending"` 三态，消费 `--omnimux-accent-solid`），点击卡片空白处自动聚焦输入区。根元素使用 `data-dsh-ui-kit-composer-card` 以避免与单会话压缩器样式勾连。

```tsx
import { ComposerCard } from 'dsh-ui-kit'

<ComposerCard
  leadingTools={mentionTrigger}
  primaryAction={{
    mode: running && !draft.trim() ? 'stop' : 'send',
    label: running && !draft.trim() ? '全部停止' : '发送',
    disabled: !running && !draft.trim(),
    onClick: handlePrimary,
  }}
  onFocusRequest={() => textareaRef.current?.focus()}
>
  <textarea ref={textareaRef} value={draft} onChange={...} />
</ComposerCard>
```

---

### 15. 开关（`Switch`）

遵循 Apple macOS 分组表单与 `DESIGN.md` v3.0 契约的胶囊开关原语：基于 `aria-checked` 单一状态源驱动，开启轨道消费 `--omnimux-accent-solid`，滑块使用 `320ms` `--omnimux-motion-ease-spring` 与 `corner-shape: round`，并通过 `::after` 扩展纵向热区至 `>= 40px`；`prefers-reduced-motion: reduce` 下自动折叠过渡动画。

```tsx
import { Switch } from 'dsh-ui-kit'

<label id="model-visible-label" htmlFor="model-visible">Gemini 4 Neon</label>
<Switch
  id="model-visible"
  checked={visible}
  aria-labelledby="model-visible-label"
  onChange={setVisible}
/>
```

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `checked` | `boolean` | **必填** | 受控开关状态 |
| `onChange` | `(checked: boolean) => void` | — | 点击后触发目标布尔状态 |
| `size` | `'default' \| 'sm'` | `'default'` | 尺寸（`36×20` / `32×18`） |
| `disabled` | `boolean` | `false` | 禁用态（`opacity: 0.45`） |

---

### 16. 时长调节器（`DurationControl`）

共享滑块 + 精密数值步进器组件，支持 `stacked`（标题行右侧放置步进器）和 `inline`（轨道右侧并排放置步进器）两种布局。导出至根入口 `dsh-ui-kit`、`dsh-ui-kit/controls` 以及零宿主 primitives 依赖的瘦子路径 `dsh-ui-kit/duration-control`（可直接内联至独立 React 岛与轻量分包）。

```tsx
import { DurationControl } from 'dsh-ui-kit/duration-control'

<DurationControl
  label="时长"
  value={duration}
  min={4}
  max={30}
  step={1}
  unit="s"
  showLimits
  onChange={setDuration}
/>
```

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `value` | `number` | **必填** | 当前受控数值 |
| `min` / `max` | `number` | **必填** | 可选区间上下限 |
| `step` | `number` | `1` | 步进粒度（兼容小数如 `0.5`） |
| `onChange` | `(value: number) => void` | **必填** | 拖拽、步进或编辑有效数值时触发 |
| `layout` | `'stacked' \| 'inline'` | `'stacked'` | 标题堆叠或同行并排布局 |
| `unit` | `string` | `'s'` | 单位后缀 |
| `showLimits` | `boolean` | `false` | 是否显示轨道下方最小/最大刻度 |
| `muted` / `mutedDisplayText` | `boolean` / `string` | `false` / — | 弱化轨道态（用于外层处于模型自带「自动」时长模式时，拖拽或步进可直接退出） |
| `label` / `headerExtra` / `subHeader` | `ReactNode` | — | 可选标题、标题旁附加操作及轨道前分段栏 |
| `invalid` / `disabled` | `boolean` | `false` | 错误态或禁用态 |
