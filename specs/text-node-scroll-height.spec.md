# 文本节点卡片高度铺满与纵向滚动可见性修复

关联工单：#1402

## 背景与目标

画布文本节点（默认 `350×500` 竖版卡片）在有正文后进入 `GenerationStateContainer` 完成态。由于完成态外层 `div` 缺少基础类名与高度继承，内部的 `textarea.wf-material-node__text-editor` 百分比高度失效，退化为 `min-height: 100px`（约 4 行），导致高卡片下半部分出现大片空白、滚动条极短且正文与滚动条之间缺少留白。

目标：补齐 `GenerationStateContainer` 完成态包裹层与文本节点外层壳的高度链路，让文本预览和行内编辑态都铺满卡片可用高度，修正盒模型避免 `content-box` 溢出裁切，绑定宿主滚动条语义 Token 并保留文字与滚动条右缘间距，同时确保不影响其他卡片与既有拖拽和流光契约。

## 假设

1. 在 `GenerationStateContainer.tsx` 中，`renderCompleted()` 渲染的包裹 `div` 没有基础类名或 `height: 100%`，解析为 `height: auto`，打断了 `.wf-material-node__text-shell` → `.wf-gsc` → `<textarea>` 的百分比高度链，使 `.wf-material-node__text-editor` 退化到 `min-height: 100px`。
2. 给 `renderCompleted()` 增加基础类名 `.wf-gsc__content` 并设置 `width: 100%; height: 100%; min-height: 0; box-sizing: border-box;`，同时在 `.wf-material-node__text-shell` 补齐 `display: flex; flex-direction: column; flex: 1; min-height: 0;`，并将 `.wf-material-node__text-shell > .wf-gsc` 的 `min-height` 调整为 `0`，即可让文本区域在非生成态和从空态转有内容时始终铺满卡片高度。
3. 在 `.wf-material-node__text-editor` 上补齐 `display: block; box-sizing: border-box; min-height: 0; flex: 1 1 auto; padding: 2px 8px 2px 2px; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;`，通过 `--dsh-scrollbar-thumb`、`--dsh-scrollbar-thumb-hover`、`--dsh-scrollbar-width` 绑定宿主 `--dsw-alias-scrollbar-bg-l2` / `--dsw-alias-scrollbar-hover-l2`（标准 `scrollbar-width` / `scrollbar-color` 仅放在 `@supports not selector(::-webkit-scrollbar)` 内以免 Chromium 丢弃伪元素皮肤），并在 `.wf-material-node__text-editor.nodrag` 声明 `user-select: text`，即可恢复顺畅可见的纵向滚动与编辑选区交互，且不破坏兄弟卡片（图片、表格、音频）。

## 证伪方式

在真实构建产物 `lib/canvas.js` 与锁定版本 DSH 主题（含 `design-platform.css` 与 `scrollbar.css`，不注入全局 `* { box-sizing: border-box }`）下，若出现以下任一结果即证伪上述假设：

1. 在暗色 `1280×860`、亮色 `1280×860` 或窄屏 `390×844` 下，长文本卡片的 `.wf-gsc__content` 与 `.wf-gsc` 高度差超过 `1px`，或 `textarea` 高度小于卡片高度减 `32px`（仍塌缩至约 `100px`）。
2. `textarea.scrollHeight <= textarea.clientHeight + 100` 或出现横向溢出（`textarea.scrollWidth > textarea.clientWidth + 1`），或在文本卡片下半区滚轮滚动无法推动 `textarea.scrollTop > 0` 或错误触发 `.react-flow__viewport` 缩放平移。
3. 进入行内编辑态（聚焦后挂载 `.nodrag` 且 `readOnly === false`）后高度回落、计算样式不符合 `cursor: text` / `userSelect: text` / `boxSizing: border-box` / `overflowY: auto` / `overscrollBehaviorY: contain`，或从空文本节点点击「自己编写内容」并输入多行触发 `generationStatus: null -> 'completed'` 后高度塌缩。
4. 兄弟 `GenerationStateContainer` 卡片（完成态图片节点、完成态表格节点）出现 `.wf-gsc__content` 高度塌缩或布局裁切溢出。

验证命令：

- `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/textNodeScrollHeight.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/nodeDragHandle.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/OrganicShimmer.test.mjs`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/text-node-scroll-height.e2e.test.mjs`

## 免调研声明

本次改动为 L1 单点布局与滚动条可见性缺陷修复，仅沿用仓内既有的 `GenerationStateContainer` BEM 类名结构与宿主 DSH `scrollbar.css` 已公开的 `--dsw-alias-scrollbar-bg-l2` / `--dsw-alias-scrollbar-hover-l2` 语义 Token；不新增依赖、不改变公共接口或持久化数据结构，无需外部开源对标调研。

## 回归验证

### 完成态包裹层与文本区高度和滚动条样式契约

- 输入范围：`components.css` 中的 `.wf-gsc__content`、`.wf-material-node__text-shell`、`.wf-material-node__text-shell > .wf-gsc`、`.wf-material-node__text-editor`（含 `@supports not selector(::-webkit-scrollbar)` 回退与 `.nodrag` 编辑态），以及 `GenerationStateContainer` 在 `status="completed"`、`loadingAspectRatio="auto"` 下默认与传入自定义 `className` 两种渲染分支。
- 性质：完成态包裹元素始终携带 `.wf-gsc__content` 并继承 `width: 100%; height: 100%; min-height: 0; box-sizing: border-box;`；文本壳与 `.wf-gsc` 形成完整 flex 高度链；文本区绑定宿主滚动条语义 Token、保留右缘留白、`overflow-y: auto` 与 `overscroll-behavior: contain`，且不在 `@supports` 外无条件设置 `scrollbar-width` 或 `scrollbar-color`；编辑态显式声明 `cursor: text` 与 `user-select: text`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/textNodeScrollHeight.test.mjs`
- 撤回后失败：仅撤回 `GenerationStateContainer.tsx` 与 `components.css` 并重建 `lib/canvas.js` 后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/textNodeScrollHeight.test.mjs`，退出码为 1（`0 pass / 2 fail`），样式用例在 `.wf-gsc__content` 的 `width` 断言处返回 `undefined`（预期 `'100%'`），DOM 用例在 `completed wrapper must include .wf-gsc__content` 处返回 `false !== true`。
- 恢复后通过：恢复两处核心修复并重建 `lib/canvas.js` 后运行同一命令，全部通过（`2 pass / 0 fail / 0 skipped`，退出码 0）。

### 真实浏览器长文本铺满、滚轮隔离与兄弟卡片回归

- 输入范围：生产构建产物 `lib/canvas.js` 与锁定版本 DSH 主题（`design-platform.css` 与 `scrollbar.css`，不注入全局 `* { box-sizing: border-box }`），在真实 Chromium（`ego-browser`）中覆盖暗色 `1280×860`、亮色 `1280×860`、窄屏 `390×844` 下的 `350×500` 长文本节点（预览态、下半区滚轮滚动、聚焦编辑态并滚至底部）、空文本节点点击「自己编写内容」后输入多行触发 `generationStatus: null -> 'completed'`，以及同页完成态图片节点与派生表格节点（`origin: 'video_deconstruct'`）。
- 性质：`.wf-gsc__content` 高度与 `.wf-gsc` 误差 ≤ 1.5px；`textarea` 高度 ≥ 卡片高度减 32px 且可纵向滚动无横向溢出；卡片下半区滚轮仅推动 `textarea.scrollTop` 而不改变 `.react-flow__viewport` 变换；编辑态计算样式符合 `cursor: text`、`userSelect: text`、`boxSizing: border-box`、`overflowY: auto` 与 `overscrollBehaviorY: contain`；空文本节点输入后不塌缩；兄弟图片与表格卡片保持完整高度。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/text-node-scroll-height.e2e.test.mjs`
- 撤回后失败：仅撤回 `GenerationStateContainer.tsx` 与 `components.css` 并重建 `lib/canvas.js` 后运行 `node --test plugins/plugins/omnimux-workflow/tests/e2e/text-node-scroll-height.e2e.test.mjs`，退出码为 1（`0 pass / 1 fail`），在真实 Chromium 断言处失败：`Error: dark-read: GSC completed wrapper must carry .wf-gsc__content: false !== true`。
- 恢复后通过：恢复两处核心修复并重建 `lib/canvas.js` 后运行同一命令，全部通过（`1 pass / 0 fail / 0 skipped`，退出码 0）。
