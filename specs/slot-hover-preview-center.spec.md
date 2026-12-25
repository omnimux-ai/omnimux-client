# 画布素材缩略图悬停预览居中对齐

## 背景与目标

在画布节点配置面板中，鼠标悬停或键盘聚焦 `47px × 47px` 的参考素材缩略图（及同类风格卡槽）时，弹出的悬浮预览浮层与操作按钮组（如「替换」「停用」）当前明显相对悬停缩略图向右偏移，且固定宽度的透明包装容器两侧空隙会拦截鼠标事件，挡住后方工具栏按钮的点击。

目标：让悬浮预览容器、预览卡片及操作按钮相对被悬停缩略图水平居中（视口左右边界内自动夹紧，窄屏与顶部翻转场景保持安全边距），同时允许预览容器两侧透明空白区域的鼠标事件穿透到后方控件，保持默认左对齐调用方（参数浮层与 `@` 提及菜单）行为不变。

## 假设

1. 偏移根因在于 `calculatePopoverPosition`（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.ts`）固定将浮层 `left` 设为 `triggerRect.left`，而 `SlotHoverPreview`（宽 `240px`）与 `StyleSlotHoverPreview`（宽 `264px`）内部以 `align-items: center` 居中排布预览卡片与操作行，导致 `47px` 缩略图上方的卡片中心固定偏右 `(width - triggerWidth) / 2`（约 `+96.5px` / `+108.5px`）。
2. 为 `calculatePopoverPosition` 新增可选参数 `align: PopoverHorizontalAlign = 'start'` 并在 `SlotHoverPreview`、`StyleSlotHoverPreview` 传入 `'center'`，即可在保留 `CfgPopoverShell`、`MentionPopover` 默认左对齐及 `width` 轨道契约的前提下，让两处缩略图预览均居中对齐。
3. 在 `.wf-slot-hover-preview` 设置 `pointer-events: none` 并在 `.wf-slot-hover-preview__card` 与 `.wf-slot-hover-preview__actions` 恢复 `pointer-events: auto`，可消除居中后宽包装容器透明两侧对后方工具栏按钮点击的遮挡，同时不影响悬停卡片与操作按钮交互。

## 证伪方式

若出现以下任一可观测结果，即证明上述假设不成立：

1. 在无边界夹紧的桌面视口下，悬停 `47px` 素材缩略图或风格卡槽后，预览容器、卡片或操作行的水平中心相对锚点缩略图水平中心偏差超过 `1.5px`。
2. 靠左/右边缘或窄屏（如 `220px`、`390px`）及顶部翻转（`placement === 'bottom'`）场景下，浮层超出 `[12, viewport.width - 12]` 或未保持合理可达性。
3. 省略 `align` 或传入 `'start'` 时，`calculatePopoverPosition` 返回的 `left` 与既有左对齐结果不一致。
4. 预览容器透明空白侧翼仍拦截 `elementFromPoint`，或预览卡片/按钮无法点击与悬停。

可执行验证命令：

- `node --import plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/referenceBoundaries.dom.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionPopover.styles.test.mjs`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/slot-hover-preview-layout.e2e.test.mjs`

## 免调研声明

本次改动为单点 UI 定位缺陷修复（L1 级别），仅在仓内既有纯函数 `cfg/viewportPositioner.ts` 上扩展可选水平对齐参数 `'start' | 'center'` 并修复兄弟组件 `StyleSlotHoverPreview` 与包装容器事件穿透；不引入新依赖、不改变公共协议、不涉及架构选型或设计系统变更，故无需外部开源对标调研。

## 回归验证

### `calculatePopoverPosition` 居中对齐纯函数

- 输入范围：桌面视口（`1200×800`）无边界夹紧位置（`left` ∈ `[200, 320, 480, 720, 900]`，`triggerWidth` ∈ `[44, 47, 120]`，`preferredWidth` ∈ `[240, 264, 500]`），左右边缘夹紧（`left=0..80`、`left=1120`），窄视口（`220px`、`390px`），顶部翻转（`placement='bottom'`），`width=0` 退化回 `right - left`，以及默认/显式 `'start'` 对齐回归样本。
- 性质：传入 `'center'` 且无边界夹紧时浮层水平中心与触发器中心重合（误差 ≤ `1e-9`），边界/窄屏钳位在 `[12, viewport.width - 12]` 内；省略 `align` 或传入 `'start'` 时保持原左边缘对齐（`left === triggerRect.left`）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs`
- 撤回后失败：保留函数签名并临时撤回 `viewportPositioner.ts` 的 `align === 'center'` 分支以及两处调用方的 `'center'` 参数（改为 `'start'`），运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/viewportPositioner.test.mjs plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/referenceBoundaries.dom.test.mjs`，退出码 1（`20 pass / 3 fail / 0 skipped`），`场景 7` 断言失败（`left=200` 未居中）。
- 恢复后通过：恢复三处实现后联跑上述测试与 `mentionPopover.styles.test.mjs`，退出码 0（`26 pass / 0 fail / 0 skipped`）。

### 素材缩略图与风格卡槽悬停预览组件相对锚点居中

- 输入范围：桌面视口 `1200×800` 下无遮挡 `47px` 参考素材槽位与风格卡槽，以及左右边缘（`left=10`、`left=1140`）样本。
- 性质：`SlotHoverPreview`（`240px`）与 `StyleSlotHoverPreview`（`264px`）渲染后水平中心均对齐 `423.5px`（误差 ≤ `0.5px`），边界场景分别钳位在 `left=12` 与 `right=1188`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/referenceBoundaries.dom.test.mjs`
- 撤回后失败：仅将 `SlotHoverPreview.tsx` 与 `StyleSlotHoverPreview.tsx` 的对齐参数临时改回 `'start'` 后复跑，退出码 1：`SlotHoverPreview` 中心实得 `520`（预期 `423.5`，`left=400`），`StyleSlotHoverPreview` 中心实得 `532`（预期 `423.5`，`left=400`）。
- 恢复后通过：恢复 `'center'` 后重新运行 `referenceBoundaries.dom.test.mjs`，全量通过（`0 fail / 0 skipped`）。

### 悬浮预览包装容器透明两侧拦截后方工具栏事件

- 输入范围：`.wf-slot-hover-preview`、`.wf-slot-hover-preview__card` 与 `.wf-slot-hover-preview__actions` 样式规则及真实浏览器渲染中操作行左侧透明侧翼命中点。
- 性质：包装容器声明 `pointer-events: none` 允许透明两侧点击穿透，卡片与操作行声明 `pointer-events: auto` 保持悬停与按钮交互可用；真机 E2E `A9` 验证 `elementFromPoint` 命中透明侧翼时不得返回 `.wf-slot-hover-preview`。
- 原回归：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionPopover.styles.test.mjs`
- 覆盖边界：该样式契约测试（已新增 `pointer-events` 断言）与真机浏览器 `slot-hover-preview-layout.e2e.test.mjs`（`A9` 断言，暗色/亮色/窄屏 `390×844` 全部通过）在本次改动中同时校验通过；真实桌面宿主内叠加多层面板时的鼠标手势穿透需在 Dev 复核。
