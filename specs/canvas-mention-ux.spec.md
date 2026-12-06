# Canvas Prompt `@` Asset Reference UX & Craft Fixes (#705)

> Issue: [#705](https://github.com/omnimux-ai/omnimux-client/issues/705)

## 研究依据与设计取舍

- **真实运行态排查结论**：基于当前 `omnimux-workflow` 真实产物（`lib/canvas.js` + `dist/index.js`）及宿主 `@deepseek-ai/dsh-client-ui-theme` 样式表，在隔离 Chromium (`ego-browser`) 与单元测试中对多模态分析、全能视频、纯图生成、空画布、亮/暗双主题与窄视口场景实测后发现：
  1. `PromptTokenEditor` 默认空数组与未 memo 的候选数组使 `syncMarkdownToDom` 每次渲染都变更，导致在 `handleInput()` 触发 `@` 弹窗重渲染时于受控 `value` 回流前清空 `innerHTML`，光标跳回 `(editor, 0)` 且分离 `mentionRangeRef`，使所有选中的引用倒插在行首且不替换 `@query`。
  2. PR #183 移除了 `ConfigPanel/index.tsx` 对 `canvasReferences` 与 `onCommitReference` 的传参，但 `MentionPopover` 仍硬编码渲染「从画布添加 -> 图片 0 / 文本 0」，所有节点都出现死链零项分类；同时 `currentReferenceCandidates` 只纳入已就绪的 `assignment.assigned`，漏掉了拓扑中已连线但尚未运行的 `pending` 上游节点。
  3. `currentReferenceCandidates` 将 `bindings.prompt` 文本占位计入 `slotIndex = 0`（而非 `-1`），使文本引用芯片错误显示 `#1` 且导致 `resolveGenerationPrompt()` 漏剥离 `@ref[id:0:label]` 原文；媒体引用在多模态节点上出现跨类型顺延编号（如唯一音频显示 `#4`），`createTokenSpan()` 也将音频/视频/JSON 文档统一绘成图片图标。
  4. `domToMarkdown()` 未处理 Chromium 回车生成的 `<div>`/`<p>` 块边界导致多行提示词丢换行；正则 `/@([^@\s\[\]]*)$/` 对邮箱地址 `dev@example.com` 误触发弹窗；缺少纯文本粘贴清洗导致富文本样式污染。
  5. `.wf-prompt-token` 硬编码白色半透明背景与边框在亮色主题下几乎隐形；`MentionPopover` 仅用 `rect.top` 传零高锚点在向下翻转时遮挡当前输入行，且使用严格浮点相等关闭浮层；空画布显示僵死 `0` 分类；搜索词过滤未更新分类计数；根菜单 `ArrowLeft` 跳焦到底部且无匹配时 `Enter` 被吞。
- **架构与设计收敛**：
  - 复用 `plugins/docs/contracts/canvas-generation.md`、`canvasRefPickPolicy.ts` 与 `planCanvasInputMutation` 单一连线/分配真源：从 `@` 菜单选择未连线画布节点时，执行同一图结构校验与输入分配预演，在单一可撤销事务中建立供给边并写入提示词；当当前生成方式或槽位容量无法吸收该素材时，菜单项直接置灰并标注原因，不静默失败或遗留无效 `@ref`。
  - 严格对齐 `ui-taste-system` 与 `plugins/docs/contracts/ui-copy-naming.md`：全部颜色、边框与层级采用宿主真源 `--dsw-*` Token，亮/暗双主题独立达标；不添加冗余说明文案与中点分隔符。

## 假设

如果修复 `PromptTokenEditor` 的受控同步代际与选区/换行/粘贴/邮箱边界、打通 `ConfigPanel` 到 `MentionPopover` 的多模态活跃与画布候选发现及可消费性预检、修正文本引用的 `-1` 槽位语义与多模态图标，并将胶囊和级联浮层升级为亮/暗双主题语义 Token 与非遮挡定位，那么创作者在画布所有节点提示词框中使用 `@` 引用已有或未连线素材、键鼠选择、多行编排与撤销恢复将稳定且直观。

## 证伪方式

1. 若连续输入中文、空格、`@query` 后点击或回车选择候选，光标仍跳回行首、原 `@query` 未被替换，或异步受控 `value` 同步期间丢失选区，则假设不成立。
2. 若已绑定但处于 `pending` 态的上游、或画布上可连接的图像/视频/音频/文本/JSON 节点在 `@` 菜单中不可见，或选中未连线节点不能单步连线并消费、或受限节点（成环/满槽/不兼容方式）未置灰却破坏图状态，则假设不成立。
3. 若文本节点引用仍生成非 `-1` 的 `slotIndex` 导致 `#1` 或原始 `@ref[...]` 泄漏进生成文本，或音频/视频/文档胶囊显示图片图标，或含 `]`/`:` 的节点名破坏序列化/字数统计，则假设不成立。
4. 若输入 `dev@example.com` 仍弹出 `@` 菜单、回车换行丢 `\n`、粘贴富文本带入 HTML 样式、亮色主题下胶囊/浮层对比度不足、向下翻转菜单遮挡当前行、或无可用画布素材时仍显示 `0` 项空分类，则假设不成立。

## 验收标准

- **AC-1（光标稳态与就地替换）**：输入 `@` 与过滤词过程中，即使父级受控 `value` 异步回流，光标与 `mentionRangeRef` 保持原位；选定候选后精确替换 `@query` 并定位至新胶囊后空格处。
- **AC-2（全场景候选发现与单步事务接线）**：`当前参考素材` 包含已分配就绪与已绑定等待中的上游并标注角色；`从画布添加` 按节点允许类型发现未连接素材（支持图片/视频/音频/文本/JSON 文档），对结构成环、满容量或当前方式不兼容的候选置灰并展示原因，选择合法节点在单一撤销步中完成连线与提示词写入。
- **AC-3（文本 `-1` 语义与多模态胶囊精确渲染）**：文本引用始终序列化为 `slotIndex = -1` 且不渲染 `#N` 徽标，确保 `resolveGenerationPrompt()` 不泄漏 `@ref[...]` 语法；图像（含裂图回退）、视频、音频、文本、JSON 文档呈现对应矢量图标与正确通道色，节点名含 `]`/`:` 时安全转义且字数统计准确。
- **AC-4（输入卫生：邮箱不误触、多行换行、纯文本粘贴、IME 与删除）**：邮箱或英文账号中的 `@` 不触发浮层，中文输入法合成期（含全角 `＠` 落定后）与 `结合@` 中文连写场景正常触发；Enter 多行（`<div>`/`<p>`/`<br>`）无损往返 `\n`；粘贴自动清洗为纯文本；`Backspace`/`Delete`/点击 `×` 原子删除并收敛多余空格。
- **AC-5（亮/暗双主题 Token 与定位/键盘精修）**：胶囊与浮层全部采用宿主 `--dsw-*` 语义 Token（亮/暗双主题均具备清晰轮廓与 ≥4.5:1 对比度）；浮层基于真实 `@query` 行矩形锚定且上下翻转不遮挡当前输入行；子菜单对齐激活分类行并配备防抖斜向悬停桥与窄视口上下文头；搜索实时更新分类计数；无画布素材时展示克制空态；根列表 `ArrowLeft` 不跳焦，无匹配时 `Enter` 不吞换行。

## 回归验证

### D1：受控 `value` 回流及未 memo 数组导致光标与 `mentionRange` 归零

- 输入范围：受控文本包含中文、空格、触发词 `@` 与过滤词（如 `结合 @镜头`），父级同时重传旧 `value` 切片及新创建的 `currentReferences`/`canvasReferences` 默认数组。
- 性质：仅在外部 `value` 与当前编辑器语义等价状态不同且相对上次 prop 真正变化时才重建 DOM；输入 `@query` 与异步回流期间光标偏移量与 `mentionRange` 必须保持稳定，选定后精确替换 `@query`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `PromptTokenEditor.tsx` 的 `lastPropValueRef` 与 `domToMarkdown` 等价跳过守卫后运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`，用例 `caret and mentionRange survive stale controlled value prop and un-memoized array defaults` 失败：`AssertionError [ERR_ASSERTION]: stale controlled prop must not wipe DOM caret (0 !== 3)`（12/13 pass, 1 fail, exit 1）。
- 恢复后通过：恢复守卫后执行同一命令，`caret and mentionRange survive stale controlled value prop and un-memoized array defaults` 通过，全套 `13/13` 通过（exit 0）。

### D2：文本节点引用错配非 `-1` 槽位索引导致 `#1` 徽标与 `@ref[...]` 原文泄漏

- 输入范围：任意绑定 `prompt` 槽位、未绑槽位或直接构造的 `text` 材质候选（含 `availability: 'ready'` 与 `'waiting'`）以及含 `]` / `:` 字符的节点标题。
- 性质：文本类型引用始终强制序列化为 `slotIndex = -1` 且芯片省略 `#N` 徽标，使 `resolveGenerationPrompt()` 完全剥离文本 `@ref[id:-1:label]` token；多媒体节点仅在同一槽位内按有效绑定顺序独立计数并渲染对应模态矢量图标。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `referenceCandidates.ts` 中 `referenceToken()` 与 `currentReferenceCandidates()` 对 `materialType === 'text'` 强制 `slotIndex = -1` 的约束后运行测试，用例 `text references always receive slotIndex=-1 and never leak @ref syntax into resolveGenerationPrompt` 失败：`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 0 !== -1`（12/13 pass, 1 fail, exit 1）。
- 恢复后通过：恢复 `slotIndex = -1` 强制分支后重新运行，`text references always receive slotIndex=-1 and never leak @ref syntax into resolveGenerationPrompt` 通过，全套 `13/13` 通过（exit 0）。

### D3：输入卫生缺陷（Chromium Enter 多行丢 `\n`、邮箱误触 `@`、`＠` 未兼容与富文本粘贴）

- 输入范围：Chromium `<div>`/`<p>`/哨兵 `<br>` 多行 DOM 树；邮箱 `dev@example.com`、中文连写 `结合@`、标点 `(`, 全角 `＠` 触发矩阵；包含嵌套 `<span>` 与内联样式的多行 `text/html + text/plain` 粘贴事件。
- 性质：`domToMarkdown()` 按块边界无损还原 `\n`；`AT_TRIGGER_RE` 仅在非字母数字/邮箱用户名字符前触发并兼容全角 `＠`；`onPaste` 剥离富文本 HTML 并按换行插入纯文本。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `PromptTokenEditor.tsx` 的 `BLOCK_TAGS` 块换行、`AT_TRIGGER_RE` 前边界与 `onPaste={handlePaste}` 绑定后运行测试，3 项对应卫生用例同时失败：`domToMarkdown preserves multiline div/p/br boundaries created by Enter` (`actual: '第一行第二行\n第四行', expected: '第一行\n第二行\n\n第四行'`)、`@ trigger boundary matrix...` (`input "结合＠示例" expected popover open=true, got false`) 及 `paste handler strips rich HTML formatting to plain text with newlines` (`false !== true`)（10/13 pass, 3 fail, exit 1）。
- 恢复后通过：恢复 3 处输入卫生修复后重新运行，上述 3 项用例及全套 `13/13` 全部通过（exit 0）。

### D4：空画布僵死 `0` 分类、过滤计数滞后与根级方向键/无匹配回车劫持

- 输入范围：空画布无上下游节点状态、带关键词 `@文本` 过滤后的部分匹配画布、根列表焦点按 `ArrowLeft`、零匹配关键词 `@不存在的节点` 按 `Enter`。
- 性质：动态隐藏 0 项分类并在完全空画布时显示引导提示与 `onOpenResourcePicker` 按钮；过滤后分类行实时展示剩余命中数；根菜单 `ArrowLeft` 与 0 匹配 `Enter` 不阻止默认行为、不劫持编辑器光标或换行。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `MentionPopover.tsx` 中动态过滤 `visibleCategories` 与 `count === 0` / `!inSubmenu` 键位放行守卫后运行测试，用例 `empty canvas shows calm empty state without dead 0-count categories and offers picker CTA`（`zero-count categories must not be rendered: 2 !== 0`）与 `search filter updates live counts...`（`only matching text category should remain visible: 2 !== 1`）均失败（11/13 pass, 2 fail, exit 1）。
- 恢复后通过：恢复 `MentionPopover.tsx` 动态分类与键盘放行守卫后运行测试，2 项用例及全套 `13/13` 通过（exit 0）。

### D5：亮色主题胶囊硬编码白色半透明背景与非语义样式

- 输入范围：`.wf-prompt-token` 与 `MentionPopover` CSS 规则在宿主亮色/暗色主题 Token（`@deepseek-ai/dsh-client-ui-theme`）下解析与渲染。
- 性质：`.wf-prompt-token` 禁止出现亮色下不可见的 `rgba(255, ...)` 硬编码值，必须消费 `--dsw-alias-interactive-bg-hover`、`--dsw-alias-border-l2` 等宿主语义 Token，保证亮/暗双主题均满足高对比度（实测亮 17.01:1 / 暗 13.16:1）。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：在 `promptTokenEditor.css` 中把 `.wf-prompt-token` 改回 `background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.14);` 后运行测试，用例 `token pills and mention popover consume only allowed DSH tokens with no hardcoded dark-only rgba` 失败：`AssertionError [ERR_ASSERTION]: .wf-prompt-token must not hardcode white rgba() invisible in light mode`（12/13 pass, 1 fail, exit 1）。
- 恢复后通过：恢复语义 Token 定义后运行测试，该用例及全套 `13/13` 通过（exit 0）。

### D6：`ConfigPanel` 画布候选/单步接线传参与结构/容量禁用原因本地化映射

- 输入范围：`ConfigPanel` 向 `PromptTokenEditor` 注入的 `canvasReferences`/`onCommitReference`/`onOpenResourcePicker` 通道，以及 `mentionReasonKey` 对 `slot_capacity`、`capacity_exceeded`、`operation_incompatible`、`role_conflict`、`cycle`、`mime_unsupported`、`type_contract`、`self_connection` 的中英文翻译键映射。
- 性质：`ConfigPanel` 必须完整透传未连接画布候选、单步可撤销提交与添加素材 CTA 回调；全部拒绝码须映射至 `dict.zh.ts`/`dict.en.ts` 中存在且具体可读的本地化键，不退回通用 `'edge.reject.invalid'`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `ConfigPanel/index.tsx` 中 `canvasReferences`/`onCommitReference`/`onOpenResourcePicker` 传参，并将 `referenceCandidates.ts` 的 `mentionReasonKey('slot_capacity')` 退回 `rejectReasonKey` 后运行测试，用例 `ConfigPanel wires canvasReferences, onCommitReference, and onOpenResourcePicker to PromptTokenEditor`（`did not match /canvasReferences=\{canvasMentionReferences\}/`）与 `mentionReasonKey resolves every structural, capacity, role, and compatibility reason in zh and en`（`expected specific localized key for slot_capacity, got edge.reject.invalid`）同时失败（11/13 pass, 2 fail, exit 1）。
- 恢复后通过：恢复 `ConfigPanel` 传参与 `mentionReasonKey` 映射后运行测试，两项用例及全套 `13/13` 全部通过（exit 0）。

### D7：生图节点 `@` 接线误传 `preserveOperationId` 锁死 `text_to_image` 破坏槽位绑定与待命边激活

- 输入范围：携带 `params.operation = 'text_to_image'` 且 `inputBindingVersion = 1` 的生图节点（`gpt-image-2.5`）、处于 `video_multi_ref` 的视频节点，以及含 `slotStandbyEdgeIds` / `use: 'inactive'` 历史占位的供给边。
- 性质：`resolveMentionPreserveOperationId` 对 `image` 节点必须返回 `undefined`，使 `planCanvasInputMutation` 按实际消费参考图自动升级为 `multi_reference`/`image_to_image` 并持久化 `slotBindings.reference_image`，确保后续 `planPickerSelectionMutation` 正常通过；同时对非图片兼容模式保留已有 `operation`，并通过 `buildMentionReactivationPatch` 重新激活待命/停用边。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `referenceCandidates.ts` 中 `resolveMentionPreserveOperationId` 对 `materialType !== 'image'` 的排除判断后运行测试，用例 `image generation node upgrades from text_to_image when wiring via @, allowing subsequent slot actions, while video keeps compatible operation and standby edges reactivate` 失败：`AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 'text_to_image' !== undefined`（15/16 pass, 1 fail, exit 1）。
- 恢复后通过：恢复 `materialType !== 'image'` 排除分支后重新运行，该用例及全套 `16/16` 全部通过（exit 0）。

### D8：受控 `disabled` 在 `value` 不变切换时未同步已挂载 Token 删除按钮与点击守卫

- 输入范围：已挂载含 `@ref[i1:0:hero.png]` Token 且 `currentReferences` 引用保持不变的 `PromptTokenEditor`，外部 prop `disabled` 在 `false -> true -> false` 间切换并点击 `.wf-prompt-token__delete`。
- 性质：`disabled` 状态变化即使 `value` 与参考列表引用均未改变，也必须实时同步已有 `.wf-prompt-token__delete` 的 `disabled` 属性并通过实时 ref 阻断过期删除闭包，恢复可用后再点击须正常删净。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs`
- 撤回后失败：撤回 `PromptTokenEditor.tsx` 针对 `[disabled]` 的 `.wf-prompt-token__delete` 同步 `useEffect` 与 `!delBtn.disabled` 守卫后运行测试，用例 `toggling disabled syncs mounted token delete buttons without remounting and stays guarded while value is unchanged` 失败：`AssertionError [ERR_ASSERTION]: mounted delete button must disable when disabled flips true with unchanged value (false !== true)`（15/16 pass, 1 fail, exit 1）。
- 恢复后通过：恢复 `useEffect([disabled])` 同步与实时删除守卫后重新运行，该用例及全套 `16/16` 全部通过（exit 0）。
