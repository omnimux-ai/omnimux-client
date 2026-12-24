# 统一剪辑 AI 剪辑输入框卡片与附件导轨尺寸（Issue #1175）

- **关联 Issue**：`omnimux-ai/omnimux-client#1175`
- **影响范围**：`plugins/plugins/omnimux`

## 问题与根因

1. `ClipContextChip` 独立渲染在 `.omx-attachment-dock` 之外，缺少导轨左右内边距且以全宽 3 行卡片（约 `96px` 高）占满输入框顶部，贴边挤压 `[data-composer-card]` 圆角。
2. 静止态卡片内嵌「锁定指针」按钮、播放头胶囊和空的「未选中片段」占位行，与导轨内其他附件卡片（媒体 `44×44`、文件 `110–165px × 40px`、`8px` 圆角、右上角悬停 `×` 移除按钮）规格不一致。
3. `.omx-clip-context-*` 样式分散在 `src/client/styles.js`，未与 `attachments/dockStyles.ts` 和 `attachments/styles.css` 统一维护。

## 方案与边界

- 将 `ClipContextChip` 移入 `AttachmentTrayRail`（位于 `.omx-attachment-dock` 内 `.omx-attachment-tray` 首位），同时在 `[data-composer-card]` 内无条件保留隐藏锚点 `<span ref={setClipAnchor} hidden />` 供 `clipComposer.register` 提前登记；独立调用模式（仅传 `{ bridge, sessionId }`）继续兼容。
- 复用 `.omx-att-card.omx-att-card--file.omx-att-card--clickable` 统一卡片尺寸（`height: 40px`、`min-width: 110px`、`max-width: 165px`、`border-radius: 8px`、`padding: 4px 8px`、`gap: 6px`）与右上角 `16×16` 外凸关闭按钮；卡片内仅展示图标、单行省略工程名（无工程名时回退模式名）与 `MM:SS.s / MM:SS.s` 时码，移除空「未选中片段」占位行。
- 点击卡片通过 `createPortal(..., document.body)` 展开实底不透明 L2 详情浮层（`.omx-clip-context-popover`，仅使用 `--dsw-alias-bg-layer-2` 与 `--dsw-shadow-lv3`，零 `backdrop-filter`），保留完整标题、模式说明、`锁定指针 / 恢复跟随` 开关以及可点击 `@` 引用胶囊（播放头、出入点、已选片段）；支持外部点击、`Escape`（聚焦返回触发器）、右上角 `×` 与 `clip` 清空自动关闭。
- 将 `.omx-clip-context-*` 样式收口至 `attachments/dockStyles.ts` 与 `attachments/styles.css`，移除 `src/client/styles.js` 中旧全宽样式块（保留 `:focus-within` 聚焦描边）。
- 视觉依据：已在仓库外完成高保真 HTML 演示并通过 `copy-lint.mjs`（0 FAIL, 0 WARN）以及 `ego-browser` 暗/亮双主题、展开浮层态、`390px` 窄屏实拍核查。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/ux-overhaul-hub.test.js` :: `H-15: ClipContextChip omits revision/project IDs and middle dot separators`
  原断言在静止态卡片内直接查找 `.omx-clip-context-pin` 与 `.omx-clip-context-pill`；理由：Issue #1175 将静止态卡片收敛为与 `.omx-att-card--file` 同规的 `40px` 紧凑卡片，并将锁定开关与 `@` 引用胶囊收进点击展开的 L2 详情浮层；新期望先验证静止态紧凑卡片无浮层、无「未选中片段」、无 `r42`/工程 ID 与零中点，再点击 `.omx-clip-context-trigger` 展开 `.omx-clip-context-popover` 并完整验证 `出入点`、`锁定指针`、`恢复跟随`、无 `.omx-clip-context-badge` 及 3 枚 `@` 引用胶囊点击插入行为。

## 回归验证

### 缺陷 1：剪辑上下文卡片纳入附件导轨并按 `40px` 文件卡统一尺寸与实底 L2 浮层

- 输入范围：`AttachmentTray.tsx`、`src/client/styles.js`、`attachments/dockStyles.ts`、`attachments/styles.css` 与 `ClipContextChip.jsx`（覆盖空选区 `selectedClips: []`、点击展开/收起、`Escape`、外部 `pointerdown`、角标关闭及 `clip` 置空）。
- 性质：`ClipContextChip` 必须渲染在 `AttachmentTrayRail` 内且不再独立挂在 `.omx-attachment-dock` 之外；`client/styles.js` 不得残留 `.omx-clip-context-chip` 旧全宽覆盖；`dockStyles.ts` 与 `styles.css` 均定义 `40px` / `110–165px` / `8px` 圆角及无 `backdrop-filter` 的实底 L2 浮层；静止态卡片不得显示「未选中片段」或冗余模式回声，点击打开浮层后支持 `Escape`/外部点击/移除/`clip=null` 全部自动关闭。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/clip-context-card.test.js`
- 撤回后失败：撤回 `AttachmentTray.tsx` 与 `ClipContextChip.jsx` 至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/client/attachments/clip-context-card.test.js` 退出码 `1`，`0` 通过 `2` 失败（第一条报 `AttachmentTrayRail` 内未匹配 `/<ClipContextChip/`，第二条因旧组件缺少受控 `clip`/`anchor` 契约抛 `TypeError: getSnapshot is not a function`）。
- 恢复后通过：恢复修改后重跑同一命令退出码 `0`，`2/2` 用例全部通过且无 React warning。
