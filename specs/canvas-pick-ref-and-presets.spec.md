# Canvas Click-to-Pick Reference Mode & E-Commerce/UGC Prompt Preset Library (#626)

> Issue: #626

## 研究依据与设计取舍

- **参考来源**：[LibTV Canvas](https://www.liblib.tv/canvas) 交互实测（全屏顶部浮动参考拾取提示条、按兼容性区分节点可选与置灰、提示词预设模板弹层）结合 `omnimux-workflow` 既有 `Feed-Slot`、`PromptTokenEditor` 与 `resourcePickerPolicy` 架构。
- **与既有结构衔接**：
  1. **不增高 `ConfigPanel` 常驻底栏**：在 `.wf-config-panel__prompt-header-actions`（已有右上角展开/收起按钮旁）横向并列放入紧凑型 `画布点选` 与 `预设` 触发胶囊（高 `24px`），不修改 `.wf-config-panel__prompt-header` 与 `--empty-slots` 的高度基线。
  2. **画布点选直连复用既有连线与卡槽策略**：`canvasRefPickPolicy` 复用 `validateCanvasConnectionStructure` 与 `usesQualifiedResourcePicker` / `planPickerSelectionMutation` / `planResourcePickerCommit`，确保所有点选接线遵循同源拓扑、自环/环路防御、类型契约与单步可撤销语义。
  3. **预设应用保护既有 `@ref` 引用**：`applyPromptPresetPreservingRefs` 在替换提示词模板时保留已有 `@ref[sourceId:slotIndex:label]` 原子引用胶囊（含标签内空格）且不重复注入，同时支持一键发送为画布就绪态文本节点。

## 假设

如果我们在保持 `ConfigPanel` 空闲高度零增长的前提下，为生成节点提供 `画布点选` 浮动拾取模式（高亮合法上游节点、淡化不可连接节点、点选即单步可撤销连线且不抢占目标选中态）与实色不透明的电商/UGC `预设` 浮层（内置 15 套中英双语原创模板、支持 `localStorage` 自定义增删与最近使用，替换时保留既有 `@ref` 并在失败时记录警告而非静默吞错），那么创作者在多节点构图与编写电商/UGC 提示词时的操作路径将更紧凑可控，且不破坏既有 Feed-Slot 渲染基线、无障碍键盘行为与画布视图门禁。

## 证伪方式

1. 若未触发浮层时 `ConfigPanel` 首行高度或 `.wf-config-panel__prompt-header--empty-slots` 基线被撑高，或节点按钮类名包含 `"add"` 被宿主规则误伤，则假设不成立。
2. 若画布点选状态下允许点击自己、已连节点或非法上游类型连线，或点选后抢占选中态、需多步 `⌘Z` 才能撤销，或点击画布空白误关闭点选条，则假设不成立。
3. 若应用预设丢失或重复拼接 `@ref[...]` 引用、存在未记录日志的静默 `catch`，或 `PromptPresetPopover` / `CanvasRefPickBanner` 使用透明背景/`backdrop-filter`、出现中点 `·` 或在亮/暗双主题及 `640px` 窄屏下被裁切，则假设不成立。

## 验收标准

- **AC-1（底栏零增高布局）**：在 `wf-config-panel__prompt-header-actions` 中于展开按钮左侧并列呈现紧凑型 `画布点选`（`wf-pick-from-canvas-btn`）与 `预设`（`wf-prompt-preset-btn`）入口（高 `24px`）；`.wf-config-panel__prompt-header`（`min-height: 44px`）与 `.wf-config-panel__prompt-header--empty-slots`（`min-height: 24px`）保持零回归。
- **AC-2（画布点选态与候选态呈现）**：点击 `画布点选` 写入 `canvasStore.refPickSession`，顶部居中悬浮渲染非占位 `CanvasRefPickBanner`（显示目标节点名、已选计数、`返回节点`、`完成`），按 `validateCanvasConnectionStructure` 与允许上游类型将画布节点分别标记为目标节点（`wf-node--ref-pick-target`）、可点选节点（`wf-node--ref-pick-eligible`）、已连接节点（`wf-node--ref-pick-connected`）与不可选淡化节点（`wf-node--ref-pick-dimmed`）。
- **AC-3（单步可撤销接线与安全退出）**：在点选模式下点击可点选节点，保留目标节点当前选中态并通过 `applyCanvasInputMutation(..., { undoStep: true })` 完成连线（若失败仅按异常契约提示，不播报成功 Toast）；支持平移画布连续点选多个引用；点击 `返回节点`（居中聚焦目标节点并退出）、按 `Esc`（捕获阶段监听，不清除画布选中态）、点击 `完成` 或删除目标节点时均干净退出点选态，切页 `hydrateGraph` / `resetStore` 同步重置。
- **AC-4（实色不透明预设库浮层）**：`PromptPresetPopover` 以实色不透明浮层挂载至 `document.body`（禁止 `backdrop-filter`，暗色主题通过 `body[data-ds-dark-theme]` 保底实色变量），复用 `useCanvasDismissLayer` 并执行视口边界钳制；内设 `官方精选` / `我的预设` / `最近使用` 三标签、搜索框、五类电商/UGC 分类胶囊（`电商主图`、`口播脚本`、`分镜脚本`、`商品视频`、`首尾运镜`）、15 套原创双语预置模板与自定义预设保存/删除（`localStorage` 读写异常统一 `console.warn`，零静默 `catch`）。
- **AC-5（保留 `@ref` 应用与发到画布）**：`applyPromptPresetPreservingRefs` 在替换模式下完整保留当前 `prompt` 内所有 `@ref[sourceId:slotIndex:label]` 引用（支持含空格的 `label`）且不重复拼接；追加模式保留原文并追加模板；`发到画布` 通过 `createMaterialNode('text', ...)` 与 `applyCanvasInputMutation({ addNodes }, { undoStep: true })` 在当前节点旁创建就绪态文本节点。
- **AC-6（主题、双语与门禁合规）**：新增浮层/提示条 100% 消费 `--wb-*` / `--dsw-alias-*` Token，按钮类名不含 `"add"`，中英文词典 `dict.zh.ts` / `dict.en.ts` 对称且全部文案无中点 `·`，通过亮/暗双主题及 `640px` 窄分屏浏览器实测。
