# 修复跨工作区文件拖放遮罩残留与串扰

公开工单：[#1860](https://github.com/omnimux-ai/omnimux-client/issues/1860)

## 背景与根因

在左右分屏工作台状态下将系统文件拖入右侧画布时，左侧聊天附件的全局全屏遮罩会滞留在屏幕上无法关闭，形成以下双面故障：

1. **A 面（遮罩永久残留）**：`plugins/plugins/omnimux/src/client/attachments/useDragDrop.ts` 将 `dragenter`、`dragover`、`dragleave` 与 `drop` 全部监听在 `document` 冒泡阶段，`DropOverlay.tsx` 通过 `position: fixed; inset: 0` 渲染全屏遮罩。右侧画布（`useCanvasFileDrop.ts`）、画布素材节点（`MaterialNode/index.tsx`）与剪辑时间轴轨道（`TrackLane.tsx`）在 `drop` 回调内调用 `e.stopPropagation()`，导致 `document` 冒泡监听永远收不到 `drop`；外部 OS 拖入在桌面端不会触发 `dragend`，遮罩因此常驻屏幕。
2. **B 面（跨工作区双投串扰）**：右侧工作台中未调用 `stopPropagation()` 的文件拖放区（剪辑媒体库 `AssetsPanel.tsx`、剪辑时间轴空白区 `Timeline.tsx`、自定义字体上传按钮 `TextSection.tsx`、社媒发布器 `PublishComposer.jsx`、资产页内嵌商品封面 `ProductMediaSection.jsx` 以及导演工作台 `canvas-director-workbench.tsx`）在完成接收后，事件继续冒泡到 `document`，左侧聊天框同时把同一文件挂载为对话附件。
3. **拖拽途中视觉与规则误导**：拖拽文件经过窗口进入右侧画布或剪辑面板时，全屏黑幕压暗右侧并展示对话附件的限制说明（支持文件夹、最多 20 张、单张不超过 50MB），与画布实际能力不符。

用户确认方案 A + C：对话区仅接管自身所在列并使用局部遮罩；最左侧导航栏对文件拖入不响应；右侧工作台、悬浮面板、全屏覆盖层与模态弹窗彻底隔离；窗口保留仅 `preventDefault()` 的静默护栏阻止桌面端误触发系统外部打开，并补齐捕获阶段自愈与右侧拖放区纵深防御。

## 假设

将聊天附件的文件拖放判定与遮罩渲染严格收敛到宿主三栏布局中所属对话列容器（排除最左侧导航栏、右侧工作台、悬浮窗、全屏覆盖层及模态弹窗），并在 `window` 捕获阶段监听 `drop` 与 `blur`/`dragend`/`Escape` 复位、在 `window` 冒泡阶段保留仅拦截默认导航的静默护栏，同时在右侧非模态拖放区补充 `stopPropagation()`，可以在不修改上游 `app/deepseek-harness` 源码的前提下同时消除遮罩残留、跨工作区文件双投与未认领区域误触发系统外部打开。

## 证伪方式

通过 `node --test` 运行 `useDragDrop.test.ts` 与 Plan C 右侧拖放隔离单测，并在真实无头 Chromium 中通过 `drop-zone-routing.e2e.test.js` 验证生产模块 `useDragDrop.ts`、`DropOverlay.tsx` 与 `modalStyles.ts` 的几何边界与真实 `DataTransfer` 事件流。若出现以下任一结果即证伪当前方案：遮罩矩形越出对话列边界、拖过对话列进入画布后遮罩未立即隐藏、画布/节点/轨道 `stopPropagation()` 释放后遮罩仍显示、右侧未阻断冒泡区域向对话区泄漏附件、悬浮面板覆盖对话列时误唤醒底层遮罩、或最左侧导航栏拖放亮起遮罩/写入附件/未执行默认导航拦截。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：ux-paradigm
- 决策边界：在零改动上游 `app/deepseek-harness` 包的前提下，重构 `plugins/plugins/omnimux` 附件拖放归属与局部遮罩表现，并收敛右侧非模态拖放区的事件冒泡边界。

### 对标 1：仓内官方附件与画布拖放模块

- 来源：`app/deepseek-harness/packages/client/ui-attachment/src/client/drop-events.ts` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useCanvasFileDrop.ts`
- 固定版本：`0969a0c19`
- 证据引用：`drop-events.ts` 第 34-103 行（`installDocumentDropEvents` 以 `aria-modal` 抑制并挂在 `document` 冒泡阶段）与 `useCanvasFileDrop.ts` 第 1-145 行（严格限定 `.wf-canvas-editor` 容器并用 `blur`/`dragend`/`Escape` 兜底复位）
- 证据等级：source-read
- 借鉴点：沿用画布 Hook 的「容器归属隔离 + `dragend`/`blur`/`Escape` 复位」思路，并将对话遮罩收敛为局部虚线框容器查询排版（对齐 `DESIGN.md` v3.0 令牌）。
- 不采用及原因：不沿用 `ui-attachment` 的全窗口 `position: fixed` 接管方式，因为分屏多工作台下全窗口监听天然与右侧画布、剪辑、社媒拖放区冲突，且仅靠 `aria-modal` 黑名单无法覆盖非模态分栏面板与悬浮窗口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 B（基于现状最小改动）：仅补捕获阶段复位与 `Escape`/`blur` 兜底 | 改动最小，快速止血遮罩残留 | 拖拽途中仍弹出全屏黑幕遮挡画布并展示错误规则；右侧未阻断冒泡区继续静默双投文件进对话 | 在剪辑素材库或社媒发布区松手时文件同时进入左侧对话 | 放弃 |
| 方案 A + C（推荐）：空间分区隔离 + 对话列局部遮罩 + 静默防打开护栏 + 捕获态自愈 + 右侧冒泡隔离 | 根治遮罩残留、跨工作区双投与途中遮挡误导；新增右侧插件零心智负担 | 分屏下须将文件拖入对话列才会附加到对话，不再支持随手丢向最左侧导航栏或右侧空白处 | 若宿主升级更换 `data-conversation-content`、`data-rightbar-col` 或 `data-dockkit-float` 标记，需同步更新选择器 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若真实宿主渲染树中无法从 `composerAnchorRef` 可靠解析出包含 `[data-conversation-content]` 的对话列根容器，或 `z-index: 10` 无法正确压住输入区且位于右侧悬浮窗（`z-index: 60`）下方。
- 最小实验：先在独立交互演示页面与真实 Chromium DOM 探针中校验三栏与悬浮窗层级、窄列 `@container (max-width: 420px)` 折行与 11 项事件流场景，再铺开正式改动与全量门禁。
- 原创与许可证声明：全部改动为本仓原创实现，未复制第三方代码或外部视觉资产。

## 回归验证

### 对话列拖放归属与捕获阶段复位

- 输入范围：包含左侧导航栏、对话列、右侧工作台（含画布 `stopPropagation()` 与未阻断冒泡的剪辑区）、悬浮窗、全屏右侧栏、隐藏对话列、模态弹窗的 JSDOM 布局，涵盖外部文件拖拽、纯文本拖拽、禁用态、`Escape`、`blur` 与 `dragend`。
- 性质：仅对话列内可触发拖放高亮与接收文件；跨列移入右侧工作台立即复位；右侧工作台无论是否调用 `stopPropagation()` 均不会残留遮罩或双投进对话；最左侧导航栏与未认领区域仅静默拦截默认导航且不亮遮罩、不写入附件；非文件拖拽保持原样放行。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/useDragDrop.test.ts`
- 撤回后失败：在内存临时撤回 `useDragDrop.ts` 中 `handleDragEnter` 的 `isConversationDropTarget` 守卫与 `window` 捕获阶段 `drop` 监听后运行 `node --test plugins/plugins/omnimux/src/client/attachments/useDragDrop.test.ts`，退出码 1，`pass 8 / fail 2`，两项业务断言报 `AssertionError`（`actual: true, expected: false`，跨列切换与画布 `stopPropagation()` 释放后拖放状态均滞留）。
- 恢复后通过：恢复源码并补齐子元素 `dragleave`（`relatedTarget === null` 且 `depth > 1` 仅在光标越出对话列矩形时立即复位）、`isRightbarFullscreen()` 排除闭合/隐藏会话、以及 `clipDrop.defaultPrevented` 断言后单独运行同一命令，`pass 11 / fail 0`，退出码 0。

### 窄列局部遮罩几何与真实 Chromium 跨工作区事件流

- 输入范围：通过 `esbuild` 打包真实生产模块 `useDragDrop.ts`、`DropOverlay.tsx` 与 `modalStyles.ts`，在真实无头 Chromium 三栏布局（含 `340px` 窄列深浅主题、`960px` 纯对话禁用态、悬浮窗覆盖及右侧全屏态）派发真实 `DataTransfer` 与 `DragEvent`。
- 性质：局部遮罩矩形严格被对话列包含、`z-index` 大于输入座（`10 > 9`）且小于悬浮窗（`60`）、`340px` 窄列命中容器查询（标题 `16px` 无水平溢出）、跨列与画布释放后遮罩归零、右侧未阻断冒泡区域零文件泄漏、最左侧导航栏静默拦截且零遮罩。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/drop-zone-routing.e2e.test.js`
- 撤回后失败：在内存临时撤回 `useDragDrop.ts` 的 `handleDragEnter` 分区守卫与 `window` 捕获阶段 `drop` 监听后运行 `node --test plugins/plugins/omnimux/src/client/attachments/drop-zone-routing.e2e.test.js`，退出码 1，`pass 0 / fail 1`，真实 Chromium 断言报 `AssertionError`（`actual: true, expected: false`）。
- 恢复后通过：恢复源码并补齐悬浮窗/全屏态清理活跃遮罩与闭合全屏态不误禁对话拖放断言后单独运行同一命令，`pass 1 / fail 0`，退出码 0。

### 右侧非模态文件拖放区冒泡隔离

- 输入范围：社媒发布器 `PublishComposer.jsx`、资产页内嵌商品封面 `ProductMediaSection.jsx`、剪辑媒体库 `AssetsPanel.tsx`、剪辑时间轴外部文件投放 `Timeline.tsx`、自定义字体上传 `TextSection.tsx` 及导演工作台两处 `director-reference-dropzone`。
- 性质：上述全部非模态文件拖放 `onDrop` 处理路径均显式调用 `stopPropagation()`，避免文件投放向祖先容器继续冒泡。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/rightbar-drop-isolation.test.js`
- 撤回后失败：在内存临时撤回 `PublishComposer.jsx` `onDrop` 中的 `e.stopPropagation()` 后运行 `node --test plugins/plugins/omnimux/src/client/attachments/rightbar-drop-isolation.test.js`，退出码 1，`pass 3 / fail 1`，业务断言报 `AssertionError`（未匹配 `/e\.stopPropagation\(\)/`）。
- 恢复后通过：恢复源码后单独运行同一命令，`pass 4 / fail 0`，退出码 0。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/attachments/tray-slot.test.js` :: `decomposes attachment tray into modular sub-components and hooks`
  - 原断言：要求 `AttachmentTray.tsx` 精确匹配 `/import \{ useDragDrop \} from '\.\/useDragDrop\.ts'/`。
  - 变更理由：本次从同一模块 `./useDragDrop.ts` 一并具名导入 `resolveConversationDropRoot`，与该用例既有 `NativeAttachmentCard` 具名导入匹配风格（`/import \{[\s\S]*NativeAttachmentCard[\s\S]*\} from '\.\/NativeAttachmentCard\.tsx'/`）对齐，不削弱模块化拆分约束。
  - 新期望与证据：改为 `/import \{[^}]*\buseDragDrop\b[^}]*\} from '\.\/useDragDrop\.ts'/`；运行 `node --test plugins/plugins/omnimux/src/client/attachments/tray-slot.test.js` 全部通过（与 `cross-plugin-media-matrix.test.mjs` 合计 `pass 15 / fail 0`）。

## 兄弟路径排查

- `plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useCanvasFileDrop.ts`：已调用 `stopPropagation()` 且已自带 `dragend`/`blur`/`Escape` 复位；对话侧增加捕获阶段复位后无遮罩残留。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/index.tsx`：已调用 `stopPropagation()`；对话侧捕获阶段复位后无残留。
- `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/timeline/TrackLane.tsx`：已调用 `stopPropagation()`；对话侧捕获阶段复位后无残留。
- `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/AssetsPanel.tsx`：此前未调用 `stopPropagation()`，本次补齐。
- `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/Timeline.tsx`：此前外部文件 `onDrop` 未调用 `stopPropagation()`，本次补齐。
- `plugins/plugins/omnimux-clip/src/client/openreel/web/components/editor/inspector/TextSection.tsx`：此前字体 `onDrop` 未调用 `stopPropagation()`，本次补齐。
- `plugins/plugins/omnimux-social/src/client/PublishComposer.jsx`：此前 `onDrop` 未调用 `stopPropagation()`，本次补齐。
- `plugins/plugins/omnimux-products/src/client/ProductMediaSection.jsx`：`CoverDropzone` 此前未调用 `stopPropagation()`，本次补齐。
- `plugins/plugins/omnimux-workflow/src/director/vendor/components/canvas-director-workbench.tsx`：两处 `director-reference-dropzone` 此前未调用 `stopPropagation()`，本次补齐。
- `plugins/packages/dsh-ui-kit/src/picker-dialog/PickerAddCard.tsx` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ResourcePickerModal/LocalUploadPane.tsx`：已调用 `stopPropagation()` 且位于模态弹窗内。
- 最左侧导航栏（`sidebarCol`）：无拖放业务处理，窗口级静默护栏仅调用 `preventDefault()` 与 `dropEffect = 'none'` 防止桌面端触发外部程序打开。
- 右侧悬浮面板（`[data-dockkit-float]`）与右侧全屏态（`[data-rightbar-fullscreen]` / `[data-sidebar-right-panel="fullscreen"]`）：已纳入 `isConversationDropTarget` 排除条件。
- 桌面端预加载通道 `DESKTOP_FILE_DROP_CHANNEL`（`app/dsh-desktop-next/src/preload-app.ts`）：在 `window` 捕获阶段仅登记原生文件白名单路径供后续导入读取，不修改界面状态，保持不变。
