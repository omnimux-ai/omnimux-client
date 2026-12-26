# 画布输入框文本输入区域鼠标光标修复

## 背景与目标

在画布节点配置面板（`ConfigPanelShell`）中，鼠标悬停在富文本提示词输入区（`PromptTokenEditor`）以及面板非交互空白处时，指针显示为抓手（`grab`），而不是预期的文本输入光标（`text` I 型）与默认箭头（`default`）。同级挂载在节点 DOM 内的节点标题输入框、编组标题输入框与顶部悬浮胶囊栏也存在同类继承风险。

目标：隔断 `@xyflow/react` 节点层 `.react-flow__node.draggable` 的 `cursor: grab` 与 `user-select: none` 向配置面板及同级输入区的继承，恢复输入框文本输入区 `text` 光标与可选文本行为、面板壳层与行内引用胶囊 `default` 光标、禁用编辑态 `not-allowed` 光标，同时保持现有按钮 `pointer` 与可拖拽素材卡槽 `grab` 行为不变。

## 假设

1. `@xyflow/react/dist/style.css` 对 `.react-flow__node.draggable` 声明了 `cursor: grab` 与 `user-select: none`，而 `ConfigPanelShell`（`.wf-panel-shell`）直接挂载在所属节点 DOM 内，`PromptTokenEditor`（`.wf-prompt-token-editor`，`<div contentEditable>`）及其父级 `.wf-panel-shell`、`.wf-prompt-editor-container` 均未声明 `cursor`，导致 `cursor: grab` 一路继承到文本输入区；且 `user-select: none` 同样可能影响文本选区交互。
2. 同级挂载在节点 DOM 内的 `.wf-node-header__input`、`.wf-group-header-pill__input` 同样缺少显式 `cursor: text` 与 `user-select: text`，`.wf-floating-top-pill` 缺少显式 `cursor: default`。
3. 在 `promptTokenEditor.css`（最后注入，顺序晚于 `xyflowCss` 与 `components.css`）及 `components.css` 中分别补齐上述显式声明后，所有输入态、禁用态、胶囊与壳层区域的计算样式均可恢复正确，且不影响 `.wf-material-node__text-editor`（未聚焦 `grab`、聚焦 `.nodrag` 为 `text`）、按钮 `pointer` 与可拖拽素材槽位 `grab`。

## 证伪方式

若出现以下任一可观测结果，即证明上述假设不成立：

1. 在挂载真实 `lib/canvas.js` 与宿主主题的浏览器页面中，暗色、亮色或 `390×844` 窄屏下，`.wf-prompt-token-editor` 在空态、含 `@ref` 胶囊正文态或展开态计算出的 `cursor !== 'text'` 或 `userSelect !== 'text'`。
2. `.wf-panel-shell`、`.wf-panel-shell__card`、`.wf-config-panel__prompt-toolbar`、`.wf-prompt-token-meta-bar` 或行内 `.wf-prompt-token` 计算出的 `cursor !== 'default'`。
3. 禁用态（`aria-disabled="true"` / `contenteditable="false"`）下，`.wf-prompt-token-editor` 或其内部 `.wf-prompt-token` 计算出的 `cursor !== 'not-allowed'`。
4. 同级 `.wf-node-header__input` 计算出的 `cursor !== 'text'` 或 `userSelect !== 'text'`，或 `.wf-floating-top-pill` 计算出的 `cursor !== 'default'`。
5. 现有交互控件（`.wf-config-panel__header-chip`、`.wf-config-panel__expand-btn`、`.wf-slot-well--append`）失去 `cursor: pointer`，或可拖拽已填充素材卡槽失去 `cursor: grab`。

可执行验证命令：

- `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/promptCursor.styles.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionPopover.styles.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/panelVisualRestoration.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/configPanelExpand.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/CanvasNodeShell.test.mjs`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/prompt-editor-cursor.e2e.test.mjs`

## 免调研声明

本次改动为 L1 单点 CSS 继承缺陷修复，仅在仓内既有样式文件 `promptTokenEditor.css` 与 `components.css` 中补齐显式 `cursor` 与 `user-select` 声明并补充样式契约单测及真实浏览器回归测试；不新增依赖、不改变公共契约或组件 DOM 结构、不涉及设计系统 Token 变更，无需外部开源对标调研。

## 回归验证

### 节点内提示词输入区与壳层继承 `grab` 光标

- 输入范围：挂在 `.react-flow__node.draggable` 下的 `ConfigPanelShell`（`.wf-panel-shell`）、`PromptTokenEditor`（空态、含 `@ref` 胶囊正文态、展开态与 `pending` 排队禁用态）、`.wf-prompt-token` 行内胶囊、`.wf-prompt-token-meta-bar` 字数栏，以及同级节点内 `.wf-node-header__input`、`.wf-group-header-pill__input` 与 `.wf-floating-top-pill`。
- 性质：可编辑输入区计算 `cursor: text` 且 `user-select: text`；壳层、工具栏、字数栏、行内引用胶囊与顶部悬浮胶囊栏计算 `cursor: default`（胶囊保持 `user-select: none`）；禁用态（`aria-disabled="true"` / `contenteditable="false"`）编辑区与内部胶囊计算 `cursor: not-allowed`；原有交互按钮保持 `cursor: pointer`，可拖拽已填充素材卡槽与节点自身保持 `cursor: grab`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/promptCursor.styles.test.mjs`
- 撤回后失败：仅撤回 `promptTokenEditor.css` 与 `components.css` 的本次声明并运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/promptCursor.styles.test.mjs`，退出码为 1（`2 pass / 2 fail`），分别在 `.wf-prompt-editor-container` 与 `.wf-panel-shell` 的 `cursor` 断言处返回 `undefined`（预期 `'default'`）。
- 恢复后通过：恢复两份 CSS 后同一命令全部通过（`4 pass / 0 fail / 0 skipped`，退出码 0）。

### 真实浏览器计算样式与亮暗窄屏回归

- 输入范围：生产构建 `lib/canvas.js` 与锁定版本 DSH 主题，在真实 Chromium（`ego-browser`）中覆盖暗色 `1280×860`、亮色 `1280×860`、窄屏 `390×844`、展开态、空态、`pending` 排队禁用态、节点标题双击重命名输入框及已填充素材节点的顶部悬浮胶囊栏。
- 性质：上述全部区域在真实层叠上下文中的 `getComputedStyle(el).cursor` 与 `userSelect` 均符合契约，且现有按钮与可拖拽槽位指针不受影响。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/prompt-editor-cursor.e2e.test.mjs`
- 撤回后失败：基于源码层与样式注入顺序验证，撤回 `promptTokenEditor.css` 与 `components.css` 声明后无显式 `cursor`/`user-select` 覆盖 `.react-flow__node.draggable` 的 `cursor: grab` 与 `user-select: none`（已由 `promptCursor.styles.test.mjs` 在撤回态以 `REVERT_EXIT=1` 证实，前置用例同时确认 `@xyflow/react/dist/style.css` 中 `.react-flow__node.draggable` 声明 `cursor: grab`）。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-workflow/tests/e2e/prompt-editor-cursor.e2e.test.mjs`，退出码 0（`1 pass / 0 fail / 0 skipped`），暗色、亮色、`390×844` 窄屏与禁用态断言全部通过。
