# 规格：画布提示词引用胶囊圆角精修、卡槽左上角序号角标与从左往右编号一致化 (#767)

> Issue: [#767](https://github.com/omnimux-ai/omnimux-client/issues/767)

## 研究依据与设计取舍

- **视觉与交互现状诊断**：
  1. 当前提示词输入框中的 `@` 引用胶囊（`.wf-prompt-token`）采用 `border-radius: 6px` 偏方角外框并在右侧常驻 `×` 删除按钮，胶囊与内部缩略图（`16px`、`3px` 圆角）之间缺乏同心圆角与轻量化呼吸感，多胶囊并排时 `×` 占宽且视觉噪点偏高；视频引用在有真实帧地址时也仅渲染静态图标而非视频帧缩略图。
  2. 素材卡槽区（`SlotWells`）当前为 `44px × 44px`，有序参考图卡槽在 `strip` 模式下常驻底部的 `起始图` / `参考图` 遮挡条，缺少左上角 1-based 序号角标；视频卡槽仅渲染细小播放图标，未渲染中心圆形半透明播放徽标与 `durationSec` 时长胶囊（需严格仅在存在规范 `durationSec` 时显示）。
  3. 混排多模态素材时，卡槽按「从左到右」排列（如 `图片 + 视频 + 视频`），但 `@` 菜单、胶囊标签与 `multimodalCompiler` 各自按单模态独立计数，导致左侧第 2、第 3 个视频卡槽对应的引用分别显示为 `视频 1`、`视频 2` 而非与卡槽视觉顺序一致的 `图片 1`、`视频 2`、`视频 3`。
- **方案选型与架构取舍**：
  - **视觉精修（完全复用 `--dsw-*` 真源）**：
    - 提示词胶囊升级为更柔和的大圆角胶囊（`border-radius: var(--dsw-radius-md, 12px)`、`padding: 2px 10px 2px 4px`、细框线 `var(--dsw-alias-border-l2-darkmode-thin, var(--dsw-alias-border-l2))`），移除 `.wf-prompt-token__delete`（`×`）按钮，保留并测试 `Backspace` / `Delete` 原子整块删除；缩略图扩大至 `18px × 18px`、`6px` 圆角与外框形成同心比例，视频存在 `mediaUrl` 时渲染 `<video>` 帧缩略图并在错误时平滑回退矢量图标。
    - 素材卡槽由 `44px × 44px` 升级至 `56px × 56px`（保持 `min-height: 44px` 顶栏底座），使用精细细边框并去掉 `strip` 模式下已填有序参考图底部的 `起始图` / `参考图` 常驻条（保留悬浮操作「设为起始图」及双图对调按钮 `⇆`）；所有已填且有效的媒体卡槽在左上角展示圆形深色序号角标（`1`、`2`、`3`），视频卡槽中心展示半透明圆形播放徽标并在左下角有 `durationSec` 时展示紧凑时长胶囊。
  - **统一从左到右全局编号 SSOT（兼容 Issue #710 模板语法）**：
    - 新增共享纯模块 `src/shared/graph/slotDisplayOrder.ts`，根据 `SlotLayout`（含 `pair` / `named` / `strip` 左右排版规则）计算活跃媒体的从左到右视觉顺序与 0-based / 1-based 序号映射（`image`、`video`、`audio` 共用同一条连续编号链，排除 `text` / `table` / `document` / `inactive` / `invalid`）。
    - `ConfigPanel`、`SlotWells`、`PromptTokenEditor`、`MentionPopover`、`videoParamAdapter` 全部消费统一从左到右编号；同时在 `AssignedMediaSlotRef` 保留按模态 `index` 供 Issue #710 手写模板语法（`@图片1` / `@视频1`）继续校验，新增 `globalIndex` 专供 `@ref[...]` 胶囊与 `multimodalCompiler` 编译 `图片 1`、`视频 2`、`视频 3` 使用，保证前后端字符与序号 1:1 一致。

## 假设

如果将素材卡槽视觉展示顺序沉淀为单一真源 `src/shared/graph/slotDisplayOrder.ts` 并贯通 `SlotWells` 左上角角标、`MentionPopover`、`PromptTokenEditor` 胶囊、`validateVideoParamsForUi` 与 `multimodalCompiler`（通过 `AssignedMediaSlotRef.globalIndex`），同时将卡槽尺寸升级为 `56px × 56px`、移除 `strip` 已填有序图底部文字条以及去掉提示词胶囊的 `×` 删除按钮并改用 `12px` 大圆角胶囊样式，那么混排多模态素材时从左往右的角标序号（如 `1`、`2`、`3`）与 `@` 菜单、输入框胶囊及模型侧编译文本完全一致（如 `图片 1`、`视频 2`、`视频 3`），胶囊保留流畅的 `Backspace` / `Delete` 原子删除体验，且既有的 `pair` 对调与 Issue #710 模板校验保持兼容不回退。

## 证伪方式

以下任一观测结果出现，即证伪上述假设：
1. 在 `[图片, 视频, 视频]`、`[图片, 文本, 视频]`、`pair`（首尾帧对调）或 `named` 布局下，卡槽左上角角标、点击卡槽插入的胶囊、`@` 菜单主标题、输入框已挂载胶囊与 `compileMultimodalPrompt().cleanedPrompt` 的编号出现不一致。
2. 提示词胶囊仍渲染 `.wf-prompt-token__delete`（`×`）按钮、圆角小于 `10px`，或无法通过 `Backspace` / `Delete` 整块删除且同步触发受控更新。
3. 素材卡槽尺寸未达到 `56px × 56px`、`strip` 已填有序参考图仍被底部 `起始图` / `参考图` 遮挡、或视频缺少真实 `durationSec` 时仍强行伪造假时长标签。
4. 亮/暗双主题对比度不达标（文本 `< 4.5:1`）、产生未定义 `--dsw-*` Token 告警、或 `omnimux-workflow` 全量单测 / 真实浏览器 E2E 出现未声明的回归失败。

## 验收标准

- **AC-1（胶囊圆角去 `×` 与视频缩略图）**：`.wf-prompt-token` 采用 `--dsw-radius-md`（`12px`）圆角、细边框与匀称内边距；DOM 中不再渲染 `.wf-prompt-token__delete`；支持 `Backspace` / `Delete` 整块原子删除与多行编辑；当图片或视频引用带有 `mediaUrl` 时展示 `18px × 18px`、`6px` 圆角缩略图并在加载失败时回退图标。
- **AC-2（卡槽 `56px` 样式、角标与视频覆盖层）**：卡槽（含 `+` 追加按钮）尺寸升级为 `56px × 56px`；已填且活跃的媒体卡槽左上角渲染 `.wf-slot-well__ordinal` 圆形序号角标（`1`、`2`、`3`）；空白/追加/文本/文档/`inactive`/`invalid` 卡槽不渲染序号角标；视频卡槽中心显示圆形播放徽标，仅当存在有效正数 `durationSec` 时左下角渲染紧凑时长；`strip` 预设下已填有序参考图移除底部 `起始图` / `参考图` 遮挡条，同时保留悬浮操作与双图交换按钮 `⇆`。
- **AC-3（从左到右编号全链路一致）**：混排 `[image, video, video]` 时，卡槽角标从左到右依次为 `1`、`2`、`3`，对应 `@` 菜单、输入框胶囊、点击卡槽插值、字符计数器与 `multimodalCompiler` 编译产物统一为 `图片 1`、`视频 2`、`视频 3`；首尾帧互换、重排、启用/停用或新增连接后序号就地同步；Issue #710 的按模态 `@图片1` / `@视频1` 模板语法校验保持兼容。
- **AC-4（设计 Token 与亮/暗对比）**：新增与改动样式 100% 使用 `--dsw-*` 上游白名单 Token，零硬编码 Hex/rgba 与中点 `·`，亮/暗主题胶囊对比度 `>= 4.5:1`。
- **AC-5（全量校验与真实浏览器实测）**：高保真 HTML 演示、单测、类型检查、`build:all`、静态门禁与真实 Chromium（`ego-browser`）E2E 全部通过并附双主题截图证据。

## 回归验证

### `strip` 跨卡槽先连视频后连图片时的从左往右统一序号

- 输入范围：`strip` 多模态布局（`[reference_images, reference_videos]`）中 `reference_videos` 占用者 `vid-1` 的连线 `ordinal: 0` 先于 `reference_images` 占用者 `img-1` 的 `ordinal: 1`，覆盖无 `records` 的 `bindings` 入口、`orderMediaSlotItemsForDisplay`、非快照 `createMaterialGatewayExecutor` 路径以及混合手写 `@视频1` 与 `@ref[...]` 的 `compileMultimodalPrompt` 去重场景。
- 性质：`strip` 布局下跨参考卡槽必须先按 `layout.slots` 从左到右分槽（`reference_images` 优先于 `reference_videos`）、再按槽内 `ordinal` 排序，确保 UI 角标、提示词胶囊与非快照执行编译产物均固定为 `[img-1 -> 图片 1, vid-1 -> 视频 2]` 且同一素材不重复入 `references`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/graph/slotDisplayOrder.test.mjs`
- 撤回后失败：撤回 `slotDisplayOrder.ts` 中 `referenceEntries` 共享的 `compareEntries`（`slotRank` 优先）排序并运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/shared/graph/slotDisplayOrder.test.mjs`，`slotDisplayOrder.test.mjs:115` 报 `AssertionError [ERR_ASSERTION]: actual: [ [ 'reference_videos', 'vid-1', 1 ], [ 'reference_images', 'img-1', 2 ] ] vs expected: [ [ 'reference_images', 'img-1', 1 ], [ 'reference_videos', 'vid-1', 2 ] ]`（退出码 `1`）。
- 恢复后通过：恢复 `compareEntries` 并在 `multimodalCompiler.test.mjs` 及 `slotDisplayOrder.test.mjs` 复跑定向测试及 `omnimux-workflow` 全量单测，分别通过 `2 / 2`（退出码 `0`）及全量套件 100% 通过。

## 旧标准变更

由于本次需求将 `.wf-slot-well` 由 `44px × 44px` 升级为 `56px × 56px`，移除 `.wf-prompt-token__delete` 删除按钮，并将媒体 `@ref` 编号从分模态独立序号调整为从左到右全局连续序号（如 `[image, video, video]` 为 `图片 1 / 视频 2 / 视频 3`），以下既有测试断言已同步至新契约：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/issue739Acceptance.test.mjs` :: `TC-739-06: 视觉规格核查：44x44px 虚线加号框与样式规范`
  - 原断言：`themeCss` 匹配 `.wf-slot-well` 与 `.wf-slot-well--append` 的 `width: 44px`、`height: 44px`；必须改的理由：卡槽卡片规格升级为 `56px × 56px`（为左上角序号角标、中心播放键与左下角时长留足清晰间距）；新期望：收紧大括号内精确匹配 `width: 56px`、`height: 56px`（保留 `border-radius: 10px` 与虚线框、`Plus size={20}` 检查）。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/panelVisualRestoration.test.mjs` :: `TC-737-03: SlotWells 空态 44px 大方圆角虚线框且绝无截断文字`
  - 原断言：`themeCss` 匹配 `.wf-slot-well` `width: 44px` / `height: 44px`；必须改的理由：卡槽尺寸同步升级至 `56px × 56px`；新期望：精确匹配 `width: 56px`、`height: 56px`，其余空态隐藏文字与 `Plus size={20}` 契约不变。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs` :: `text references always receive slotIndex=-1 and never leak @ref syntax into resolveGenerationPrompt`
  - 原断言：`audRef.slotIndex === 0`（单模态独立从 0 编号）；必须改的理由：需求调整为从左到右全局连续媒体序号，音频位于图片右侧第 2 位；新期望：`imgRef.slotIndex === 0`、`audRef.slotIndex === 1`、`txtRef.slotIndex === -1`。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs` :: `currentReferenceCandidates scopes numbered ordinals per modality (first_frame + last_frame + video + audio) and MentionPopover matches @图片1`
  - 原断言：`refs.map(r => [r.nodeId, r.slotIndex])` 为 `[['ff', 0], ['lf', 1], ['vid', 0], ['aud', 0]]`；必须改的理由：四枚媒体卡槽从左到右统一连续编号；新期望：`[['ff', 0], ['lf', 1], ['vid', 2], ['aud', 3]]` 且 `@图片2`、`@视频 3`、`@音频 4` 均正确匹配。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs` :: `disabled editor blocks @ menu opening and disables token delete buttons`
  - 原断言：断言存在 `.wf-prompt-token__delete` 按钮且 `disabled === true`；必须改的理由：按需求移除胶囊上的 `×` 删除按钮；新期望：断言不渲染 `.wf-prompt-token__delete`，且在 `disabled` 状态下按 `Backspace` 与键入 `@` 均被拦截（既不删除胶囊也不弹菜单）。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs` :: `toggling disabled syncs mounted token delete buttons without remounting and stays guarded while value is unchanged`
  - 原断言：通过点击 `.wf-prompt-token__delete` 验证 `disabled` 切换对已挂载胶囊的同步守卫；必须改的理由：已移除 `.wf-prompt-token__delete` 删除按钮，改为键盘 `Backspace` 原子删除；新期望：断言不渲染 `.wf-prompt-token__delete`，并在 `disabled` 切换后通过键盘 `Backspace` 验证未重挂载状态下 `disabled=true` 阻止删除、`disabled=false` 整块删除胶囊。

- `plugins/plugins/omnimux-workflow/tests/e2e/canvas-mention-ux.e2e.test.mjs` :: `Issue #705 real-browser E2E: canvas @-mention flows across light/dark, multimodal, wiring, undo, and narrow viewports`
  - 原断言：在包含图片、音频的多模态节点中音频胶囊显示 `音频 1`，且不校验去掉删除按钮与大圆角；必须改的理由：需求改为从左往右全局序号、移除 `×` 按钮与改用 `>= 10px` 胶囊圆角，场景中 `aud-bgm` 在左起第 3 个媒体槽；新期望：验证卡槽角标从左往右为 `1`、`2`、`3`，音频胶囊同步为 `音频 3`、无 `.wf-prompt-token__delete`、圆角 `>= 10px` 且支持 `Backspace` 原子删除。

- `plugins/plugins/omnimux-workflow/tests/e2e/unified-text-audio-slot-wells.e2e.test.mjs` :: `Issue #339: unified text and audio slot wells render in top material bar across presets and themes`
  - 原断言：`assert.equal(tile.width, 44)` / `assert.equal(tile.height, 44)`（`strip` 节点下已填文本与音频卡槽尺寸）；必须改的理由：卡槽规格按需求统一升级为 `56px × 56px`；新期望：`assert.equal(tile.width, 56)` 与 `assert.equal(tile.height, 56)`，其余文本截断、不透明背景、顺序排布与悬浮预览对比度保持不变。
