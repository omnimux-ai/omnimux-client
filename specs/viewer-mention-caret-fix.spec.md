# 图像生成输入框 @ 选单选中后光标跳回开头修复

## 背景与目标

在 `omnimux-viewer` 图像生成输入框（`MediaViewerComposer` 内嵌 `SlotPromptEditor`）中，用户输入 `@` 并选择参考素材后，胶囊后的尾随空格会被立即裁掉并触发整框 DOM 重建，导致光标跳回输入框最开头（胶囊或已有正文之前）；在纯文本末尾输入空格也会触发同样现象。此外，`SlotPromptEditor` 本身还存在三处同类光标缺陷：插入胶囊后光标落在容器 `DIV` 缝隙（客户端矩形为空）、兜底追加分支未设置光标、外部受控 `value` 同步重建未恢复选区，以及失焦微任务在焦点进入候选浮层时仍调用 `syncTokenMedia()` 可能分离 `mentionRangeRef`。

目标：保持输入编辑期间的末尾空白与稳定的空标注列表引用，消除无意义的回写覆盖，并加固 `SlotPromptEditor` 的光标落点、空文本节点清理、受控同步光标恢复与浮层失焦竞态。

## 假设

1. `cleanAnnotationPrefix` 在无标注及有标注分支末尾调用 `.trim()` 会抹掉 `@` 胶囊自动补齐的尾随空格以及用户输入末尾空格。
2. `MediaViewerComposer` 在 `annotationsByMediaId[activeItemId]` 缺失时每次渲染新建 `[]` 引用，且打点同步 `useEffect` 在无标注态也无条件调用 `setPrompt(userPromptSuffixRef.current || '')`，触发 `SlotPromptEditor` 的 `value !== currentDomMd` 分支重建 DOM 并丢失光标。
3. `SlotPromptEditor` 在 `handleSelectCandidate` 中调用 `range.setStartAfter(spaceNode)` 会将折叠选区落在父级 `DIV` 缝隙且两侧残留空 `#text("")` 节点，`clientRects` 为空；兜底追加分支在 `editor.focus()` 前后均未设置光标；`onBlur` 在焦点移向 `.omx-mv-mention-popover` 时仍执行 `syncTokenMedia()` 存在分离 `mentionRangeRef` 的竞态。
4. 修复上述路径后，图像模式常规输入框与全屏预览输入框在点击/回车选中 `@`、输入正文末尾空格、以及原子退格时均保持正确光标位置与文本顺序。

## 证伪方式

若出现以下任一结果，说明假设不成立：

1. 撤回 `cleanAnnotationPrefix` 去 `.trim()` 修复后，`prompt-mention-caret.test.js` 未能捕获尾随空格被裁掉。
2. 真实 Chromium 中完整 `MediaViewerComposer`（无打点标注、2 张参考图）在点击/回车选中 `@` 后，选区未落在尾随空格文本节点 `(#text(" "), 1)`、`clientRects` 为空，或继续输入文字仍出现在胶囊/已有正文之前。
3. 在纯文本末尾输入空格后，空格被吞掉或光标跳回偏移 `0`。
4. 全屏预览底部输入框（`pinnedPreviewAsset` 生效）选中 `@` 并继续输入后，文本顺序错误。

可执行验证命令：

- `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-mention-caret.test.js`
- `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`

## 免调研声明

本次改动为 L1 单点缺陷修复，作用域限定于 `omnimux-viewer` 既有输入框与打点同步模块（`media-slot.js`、`MediaViewerComposer.jsx`、`SlotPromptEditor.jsx` 及纯辅助函数 `prompt-caret-helpers.js`），不新增依赖、不修改公共契约或视觉规范，无需外部开源对标调研。

## 兄弟路径排查

- `MediaViewerComposer.jsx`：默认图像生成页与全屏预览底部（`variant="fullscreen-preview"` + `pinnedPreviewAsset`）复用同一组件，已同步修复并在真实 Chromium 双路径验证。
- `SlotPromptEditor.jsx`：视频模式复用同一组件，`range` 落点、空文本节点清理、受控 `value` 同步保光标、兜底追加分支光标定位与 `onBlur` 浮层竞态均已一并修复。
- `FullscreenImagePreview.jsx`：`savedAnnotations` 已在自身 `useMemo` 中消费；`MediaViewerComposer` 引入模块级 `EMPTY_ANNOTATIONS` 与 `resolveAnnotationPromptSync` 避免无变化回写。

## 回归验证

### 图像模式无标注时回写裁剪末尾空格导致光标跳回开头

- 输入范围：空标注列表 `[]` 与非空打点列表（含正常与残缺 `标记 N：...` 前缀）下的 `@ref[...]` 尾随空格、纯文本尾随空格/换行、仅含空白后缀；以及 `resolveAnnotationPromptSync` 在空标注保持、前缀未变、新增/变更/清空标注时的状态转换。
- 性质：`cleanAnnotationPrefix` 在编辑期保留用户正文末尾空白（提交时由 `handleSend` 去首尾空白），仅清理打点前缀与紧随分隔符；`resolveAnnotationPromptSync` 在无前缀变化且草稿以当前前缀开头时返回 `null` 不覆盖草稿；`clampSelectionOffsets`、`removeEmptyAdjacentTextNodes` 与 `placeCaretInTextNode` 确保空分裂文本节点被清理且折叠光标落在尾随空格文本节点内部。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-mention-caret.test.js`
- 撤回后失败：在内存中仅撤回 `media-slot.js` 的 `cleanAnnotationPrefix` 去 `.trim()` 改动（保留 `resolveAnnotationPromptSync` 导出以确认命中业务断言而非导入失败），运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-mention-caret.test.js`，退出码 1（`4 pass / 1 fail`），业务断言失败：`'@ref[img_1:0:a.png]' !== '@ref[img_1:0:a.png] '`。
- 恢复后通过：恢复 `media-slot.js` 后运行同一命令全部通过（`5 pass / 0 fail / 0 skipped`，退出码 0）。

### 真实浏览器完整 MediaViewerComposer 选中 @ 与末尾空格后光标稳定回归

- 输入范围：无头真实 Chromium 挂载完整 `MediaViewerComposer`（无打点标注、粘贴注入 2 张参考图）与 `FullscreenImagePreview` 底部输入框（`pinnedPreviewAsset` 生效），覆盖空输入点击选中 `@` 后输入中文、已有正文 `请把@` 回车选中后输入中文、纯文本 `hello` 后敲空格继续输入 `world`、胶囊后连续两次 `Backspace`。
- 性质：点击或回车选中 `@` 后，选区落在 `#text(" ")` 偏移 `1`（`clientRectsCount === 1`，`caretLeft >= lastTokenRight`，无空文本子节点），后续输入稳定落在胶囊之后；末尾空格不被裁掉且光标留在末尾；两次 `Backspace` 依次删空格与整枚胶囊；全屏预览输入框保持同样行为。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`
- 撤回后失败：在内存中仅将 `media-slot.js`、`MediaViewerComposer.jsx` 与 `SlotPromptEditor.jsx` 撤回至修复前 `HEAD` 运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/prompt-at-ref.e2e.test.js`，退出码 1（`0 pass / 1 fail`），断言失败：`clickSelect.afterSelect: 光标必须落在尾随空格文本节点内而非父容器缝隙`（实际 `'DIV'`，预期 `'#text(" ")'`）。另在撤回状态采集到：点击选中后 `startNode === "DIV"`、`startOffset === 0`、`clientRectsCount === 0`，输入 `穿着白裙子` 变为 `穿着白裙子图片 1`，`请把@` 选完输入 `换成红色` 变为 `换成红色请把图片 1`，`hello` 敲空格后空格被裁且 `startOffset === 0`。
- 恢复后通过：恢复修复代码后运行同一命令全部通过（`1 pass / 0 fail / 0 skipped`，退出码 0），全部场景与截图指标达标。
