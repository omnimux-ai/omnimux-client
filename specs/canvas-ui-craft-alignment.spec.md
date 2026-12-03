# Canvas UI Craft & Native Token Alignment (#632)

> Issue: #632

## 研究依据与设计取舍

- **对比基准**：逐一对比 LibTV Canvas 实拍界面（缩放浮层、`视频节点` 工具条、`预设提示词` 全屏居中网格式弹窗、顶部居中画布参考条、多选悬浮工具条）与 OmniMux `omnimux-workflow` 既有原生组件（[CustomModal](plugins/plugins/omnimux-workflow/src/canvas/ui/CustomModal.tsx)、`wf-picker-tab`、`wf-template-panel`、`wf-context-menu`、`wf-config-panel__expand-btn`）。
- **核心问题**：
  1. `PromptPresetPopover` 此前做成了 400px 窄下拉，且全卡套框 + 多处 `--dsw-alias-brand-primary` 亮蓝边框 + 每卡三枚边框按钮，和下方中性灰 `ConfigPanel` 严重割裂；
  2. `画布点选` / `预设` 触发器未沿用旁侧 `wf-config-panel__expand-btn` 的无框轻量风格；
  3. `CanvasRefPickBanner` 使用了亮蓝外框和宽胶囊按钮 `完成 (Esc)`，在 640px 窄屏折行偏高；
  4. `wf-zoom-popover` 多了一枚方框「应用」按钮且选中项泛蓝；
  5. `FloatingSelectionToolbar` 缺少逻辑分组竖线、`去剪辑` 主操作未拉开中性对比，右侧聚合 `+` 悬停使用了亮蓝。
- **对齐原则**：**第一优先遵守 OmniMux 原生中性克制与实底弹窗规范（无 `backdrop-filter`、无 `--dsw-alias-brand-primary` 泛滥、无嵌套方框）**，其次复刻对标画布的留白节奏、无框标签/分类与卡片网格悬停揭晓层次。

## 假设

如果我们将预设库收敛为遵循 OmniMux `.wf-modal-overlay.wf-canvas-root` + `.wf-modal-card` 的居中网格式弹层（顶部无框下划线页签、无框分类条、1px 低对比静默卡片、仅悬停/聚焦揭晓高对比主按钮与右上角轻量动作），同时把提示词顶栏触发器、点选提示条、缩放弹层与多选条统一为 OmniMux 中性色阶、`border: none` 轻控件与清晰分组竖线，那么全部新增交互将在保留全部既有功能（`@ref` 保留、单步撤销、`发到画布`、快捷键）的前提下彻底消除视觉割裂感。

## 证伪方式

1. 若 `PromptPresetPopover` 仍渲染在紧贴触发器下方的 400px 小下拉、继续存在 JS 手动 Token 复制循环，或卡片/标签仍套满 `1px` 边框或亮蓝（`--dsw-alias-brand-primary`）描边，则假设不成立。
2. 若亮/暗双主题或 640px 窄分屏下弹窗居中错轴、卡片文案对比度不足、点选提示条折行碰撞顶部工具条、或 `verify-dsw-tokens.mjs` / `guard-no-transparent-popover.mjs` / `VideoParamPopover.test.mjs` 任一门禁失败，则假设不成立。
3. 若改版破坏 `@ref[...]` 保留、单步撤销、`发到画布`、`localStorage` 增删或缩放输入回车生效等原有交互契约，则假设不成立。

## 验收标准

- **AC-1（居中网格式预设库弹窗）**：`PromptPresetPopover` 挂载于 `.wf-modal-overlay.wf-canvas-root` + `.wf-modal-card.wf-preset-modal`（`width: min(860px, calc(100vw - 32px))`，禁用 `backdrop-filter`，零 JS Token 复制循环）；顶部 `官方精选 / 我的预设 / 最近使用` 采用类似 `wf-picker-tab` 的无框底线页签，分类胶囊无边框仅用中性底区分激活态；卡片网格静默展示正文摘要，标题与分类纯文本位于卡片下方，仅 `:hover`/`:focus-within`/触屏兜底显示「应用预设」中性高对比按钮及「追加 / 发到画布 / 删除」工具钮，底部单行保存栏采用中性主色按钮。
- **AC-2（提示词顶栏触发器对齐）**：`wf-config-panel__header-chip` 保持 `height: 24px` 零高度回归，去边框（`border: none`），使用 `--dsw-alias-interactive-bg-hover` / `active` 中性轻量底与 `wf-config-panel__expand-btn` 协调一致。
- **AC-3（单行轻量画布点选提示条）**：`CanvasRefPickBanner` 采用中性实底、精致边框与 `×` 图标关闭按钮（保留 `data-testid="wf-ref-pick-cancel-btn"` 与 `aria-label`），去掉亮蓝边框与高饱和主按钮；画布候选态采用克制 `1.5px` 外框并保持 `640px` 窄屏单行不碰顶部工具条。
- **AC-4（缩放弹层精简与快捷键提示）**：`wf-zoom-popover` 去掉独立的方框 `应用` 按钮，将 `%` 并入统一圆角输入框内（`Enter` / 失焦提交），补充 `放大 ⌘+`、`缩小 ⌘-`、`自适应视图 ⌘1` 右对齐快捷键提示，并用中性高亮替代亮蓝选中态。
- **AC-5（多选悬浮栏与聚合 `+` 视觉秩序）**：`FloatingSelectionToolbar` 加入 `1px × 14px` 竖向分隔线划分「资产/打组/副本 | 对话/剪辑 | 布局」，启用态「去剪辑」使用中性反色主按钮；`wf-multi-select-handle:hover` 改用中性高亮而非亮蓝。
- **AC-6（功能、双语、测试与门禁全绿）**：所有 PR #616 与 PR #629 交互与门禁（`verify-dsw-tokens.mjs`、`guard-no-transparent-popover.mjs`、零裸色、零 `"add"` 类名、零中点 `·`、`verify-fix-regression-test.mjs` 双向证伪、`omnimux-workflow` 全量构建与单测）通过，并在独立真浏览器中对比实拍暗色/亮色/640px 截图。
