# 会话画廊与素材详情抽屉视觉简洁化重构规格（Ref #635）

## 问题与对标

当前 `omnimux-viewer` 的会话「画廊」视图与右侧详情抽屉存在三类视觉与信息层级问题：
1. **双层顶栏冗余与错位**：主工具栏（`画布 / 画廊 18`）在画廊态中部留空，下方又叠了一层 `.omx-mv-gallery__header`（`全部 / 图片 / 视频` + `导出分享页`），两个水平栏都使用相同尺寸的 `pill` 胶囊 Tab，主次不清，且副顶栏与右侧抽屉顶栏高度不一致导致十字交界处分割线错台。
2. **卡片控件噪音压过内容主体**：每张卡片内嵌 `6px` 灰框内边距与 `object-fit: contain`，使竖图/方图两侧留出大片暗边；17/18 张卡片左上角压着带边框的「图片」角标；卡片底部重复展示「对话产物 / 本地素材」与 1 到 2 个常驻带框文字按钮（`生成详情` / `定位到对话`），形成高密度的边框噪音；同时画廊主图与详情主预览缺失 `onError` 降级处理，加载失败时直接裸露浏览器原生裂图图标与长文件名。
3. **详情抽屉空框堆砌与操作权重倒置**：对无生成提示词的本地素材或早期消息产物，抽屉仍以 `variant="primary"` 禁用态突出「复用提示词」，并连续画出两个空边框盒子（`未记录生成提示词`、`无输入参考`）及孤立的 `轮次 3` 胶囊，同时缺少名称、来源、类型、实测尺寸等基础文件元信息。

参考成熟视觉资产库（macOS Finder / Apple Photos / Eagle）与现代检查器面板（Linear / Figma）的信息组织原则：内容网格优先保证无边距满铺识别度，低频/单张操作收口至悬停与选中态触发，检查器顶部先陈述确定存在的客观属性，空生成记录折叠为轻量单行提示，无可用的高权重 CTA 不以禁用态主按钮占位。

## 假设

如果按以下方案重构 `omnimux-viewer` 的画廊视图与素材详情抽屉（严格消费现有 `--dsw-alias-*` / `--dsw-radius-*` / `--omnimux-motion-*` 与 `dsh-ui-kit` 组件，不引入裸 Hex/rgba、`backdrop-filter` 或中点 `·`）：
1. **单层统一顶栏（`MediaViewerTab.jsx`）**：
   - 将画廊筛选器（`全部 / 图片 / 视频`）采用 `Tabs variant="underline" size="sm"` 置入 `.omx-mv-toolbar__center`，将 `导出分享页` 置入 `.omx-mv-toolbar__right` 的详情开关之前，彻底移除 `.omx-mv-gallery__header`。
   - 画廊模式下隐藏顶栏最右仅对单图画布成立的全局「外部打开 / 下载原图」按钮，迁入右侧详情抽屉顶栏对当前选中资产生效；画布模式下保持既有缩放、复位、详情开关与打开/下载图标按钮不变。
   - 在 `data-layout-compact="true"`（`< 520px`）窄栏下允许顶栏自然折行，避免筛选器与右侧按钮碰撞裁切。
2. **内容优先画廊网格与破图降级（`SessionHighlightsGallery.jsx`、`highlights-styles.js`）**：
   - 卡片舞台 `.omx-mv-gallery-card__stage` 取消 `6px` 内边距并改为 `object-fit: cover` 满铺 `16:10` 舞台，保留 `1px` 中性内描边 `var(--dsw-alias-border-l1)` 防止暗图融底；选中态与键盘 `:focus-visible` 改用外扩 `outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px;`，不裁切画面边缘。
   - 删除所有「图片」角标；仅在 `item.type === 'video'` 时在右下角保留视频标识与时长角标（`.omx-mv-gallery-card__badge` 沿用实底 `var(--dsw-alias-bg-layer-1)` 与 `var(--dsw-alias-label-primary)`）。
   - 删除卡片底部常驻 `.omx-mv-gallery-card__actions` 按钮行与重复的 `对话产物 / 本地素材` 副行；底部保留单行 `13px` 标题，并在存在真实模型名时右侧补充 `12px` 模型名。
   - 交互收口为：单击卡片选中并更新右侧详情，双击或按 `Enter` 在画布查看；悬停或 `:focus-within` 时在右上角浮现实体底色快捷图标组（`定位到对话`（仅有关联目标时）、`素材详情`、`在画布查看`）。
   - 为画廊卡片主图与视频补齐 `onError` 失败状态，渲染居中占位图标与「预览不可用」（`data-omx-gallery-broken="true"`）。
3. **无框元信息与按实渲染详情抽屉（`MediaLineageDrawer.jsx`、`locales.ts`）**：
   - 标题与切换标签统一更新为 `素材详情`（EN: `Asset Details` / `Details`）；抽屉顶栏右侧集中放置 `在默认看图软件中打开`、`下载原图` 与 `关闭` 图标按钮。
   - 预览舞台保持 `object-fit: contain` 以提供完整无裁切视图，并补齐 `onError` 破图占位（`data-omx-lineage-preview-broken="true"`）及 `onLoad`/`onLoadedMetadata` 真实像素尺寸采集（仅在 `naturalWidth > 0` / `videoWidth > 0` 时展示，绝不伪造）。
   - 操作区按当前资产真实状态渲染：仅当存在真实提示词时展示 `primary` 的「复用提示词」；存在对话关联时展示「定位到对话」；画廊模式下支持「在画布查看」；无提示词时不渲染灰掉的禁用主按钮或「无关联对话轮次」占位按钮。
   - 预览图与操作区下方先渲染无边框键值元信息表（`名称`、`来源`、`类型`、实测`尺寸`、纯文本`轮次`）。
   - 若生成参数、提示词与输入参考均为空，折叠为单行轻分割提示「未记录生成提示词与参数」（`data-omx-lineage-empty="true"`）；有数据时按存在性分别渲染参数胶囊（排除已移入元信息的 `轮次`）、带右上角内联复制图标按钮的提示词框（沿用 `.omx-mv-lineage-prompt`），以及输入参考网格（保留 `object-fit: contain` 与破图占位）。

则整体画廊首屏控件边框数显著下降、暗/亮双主题与窄栏均不溢出错台、破图降级清晰可控，且所有既有 DSW Token、浮层防透底、无中点与双语 1:1 门禁均全绿通过。

## 证伪方式

1. **静态与词典门禁**：运行 `corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --filter omnimux-viewer check` 与 `corepack pnpm --filter omnimux-viewer typecheck`，验证零裸色、零 `backdrop-filter`、零未定义 Token、零中点与中英文词典键严格 1:1 对齐。
2. **源码与结构单测（`session-highlights-lineage.test.js`、`toolbar-buttons.test.js`）**：验证画廊舞台采用 `padding: 0` 与 `object-fit: cover`、抽屉预览与参考缩略图保持 `object-fit: contain`、旧双层顶栏 `.omx-mv-gallery__header` 与卡片底按钮 `.omx-mv-mini-btn` 已清理，且画廊与抽屉均具备破图降级逻辑。
3. **真实 Chromium E2E 与双主题/宽窄视口截图核验（`session-highlights-lineage.e2e.test.js`）**：
   - 验证画廊态仅存单行工具栏且中心 `underline` 筛选器能切换 `全部 / 图片 / 视频`，`导出分享页` 位于顶栏右侧且导出脱敏只读 HTML 与去重 OG 标签。
   - 验证图片卡无 `图片` 角标且按 `cover` 满铺，视频卡保留时长角标；破坏图片 URL 时卡片与抽屉均稳定进入 `[data-omx-gallery-broken="true"]` 与 `[data-omx-lineage-preview-broken="true"]` 降级态（先回退修复做双向证伪确认测试真实失败，再恢复确认全绿）。
   - 验证无提示词本地卡点击后抽屉展示 `.omx-mv-meta-list` 与单行 `[data-omx-lineage-empty="true"]`，无禁用 `reuse-prompt` 或空提示词框；有提示词卡片展示完整参数、提示词与内联复制及参考图；暗色 1280px 宽屏与亮色 780px 窄栏下抽屉保持实体不透明背景且无横向溢出。
4. **全量构建与工作区元数据校验**：执行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check`。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.test.js` :: `CSS & locales invariants: real DSW tokens only, zero backdrop-filter, zero undefined bg-elevated, 1:1 locales, zero middle dots`
  - 原先未区分画廊缩略图与抽屉预览的 `object-fit`，且仅宽泛断言存在 `object-fit: contain`。变更理由：画廊网格已改为无边距 `object-fit: cover` 满铺并移除 `.omx-mv-gallery__header` 与 `.omx-mv-mini-btn`，抽屉预览与输入参考图保留 `object-fit: contain`，因此同步验证两端各自对应的 CSS 规则与旧样式清除情况。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.test.js` :: `gallery badge contrast in dark theme and lineage prompt box overflow guard`
  - 原先仅检查角标对比度与提示词框不溢出。变更理由：随本次补齐画廊与详情抽屉主预览破图 `onError` 降级占位（`data-omx-gallery-broken="true"` 与 `data-omx-lineage-preview-broken="true"`）并去除卡片底部旧按钮，重命名用例为 `gallery badge contrast in dark theme, broken-preview fallbacks, and lineage prompt box overflow guard` 并补充上述源码守卫断言。
- `plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js` :: `E2E (Real Chromium): Highlights gallery, lineage drawer, View in chat, reuse prompt & sanitized share export`
  - 原先查找 `.omx-mv-gallery__header [role="tab"]`、断言卡片图片 `objectFit === 'contain'`、点击卡片底部的 `.omx-mv-mini-btn` 打开详情或定位对话，并断言空资产抽屉存在 `未记录生成提示词` / `无输入参考` 与禁用态 `[data-omx-action="view-in-chat"]`。变更理由：画廊筛选已合并至统一顶栏 `[data-omx-gallery-filter="true"]`，卡片改为无按钮满铺 `cover` 展示并由悬停快捷按钮与单击/双击承担交互，空生成记录抽屉折叠为 `[data-omx-lineage-empty="true"]` 且不展示禁用占位按钮；同步升级 E2E 选择器、新增破图降级校验与信任点击剪贴板复制验证。
