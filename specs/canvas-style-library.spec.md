# Spec: 画布节点风格库（Style Library）与提示词上下文拼接

- Issue：`#812`
- 任务：`canvas-style-library`
- 分支：`feat/canvas-style-library`
- 基线：`origin/main`

## 目标

1:1 对齐参考竞品的「风格库」调用入口、弹窗视觉结构与交互节奏，复用 OmniMux 现有 `CustomModal` 弹窗框架与 `--dsw-alias-*` 设计令牌体系，数据全量接入 `omnimux-assets` 云端与本地资产库；用户选择风格后将风格卡挂载到配置面板 47px 素材卡槽，并在生成提交时将风格的真实提示词上下文与用户输入提示词、上游文本共同拼接提交，打通完整端到端业务链路。

## 验收标准（AC）

- **AC-1（入口触发与工具栏对齐）**：生成型图片/视频/文本节点（非音频/ASR）的配置面板顶部工具栏 `.wf-prompt-toolbar` 按从左到右呈现「`画布参考` / `风格` / `预设提示词`」与右侧展开按钮，芯片高度保持 `28px`，零 `button[class*="add"]` 命名陷阱。
- **AC-2（1:1 弹窗结构与框架复用）**：点击「风格」通过 `MaterialNode` 挂载独立的 `StyleLibraryModal`（复用 `CustomModal.tsx`，不违背 `ConfigPanel/index.tsx` 禁含 `CustomModal` 的既有门禁），顶栏为「`我的风格库` / `官方风格库`（默认激活）/ `最近使用`」三页签 + 右侧关闭按钮；次行筛选栏在官方页签展示分类胶囊，右侧提供搜索展开输入框与包筛选下拉（「全部」及真实 `meta.pack` 集合）；正文为 6 列 3:4 竖版海报网格（响应式收窄为 4 / 3 / 2 列），悬停显露右上角收藏星标与右下角详情预览按钮。
- **AC-3（100% 真实资产库数据，禁止捏造指标）**：
  - 「官方风格库」真实读取 `/omnimux/assets/cloud/manifest.json`、`/omnimux/assets/cloud/style[/<sub_category>]/page-NNNN.json`、`/omnimux/assets/cloud/search?category=style` 与 `/omnimux/assets/cloud/media?id=...&which=cover`；无封面的云端风格显示干净的排版降级封面，不显示破图。
  - 「我的风格库」真实读取 `/omnimux/assets/library?type=style`、`/omnimux/assets/library/preview` 与可选文本文件 `/omnimux/assets/library/text`；点击云端卡片星标调用 `POST /omnimux/assets/cloud/save` 写入本地风格库并更新「已收藏」状态。
  - 「最近使用」持久化于本地 `styleRecentStore`，记录最近选中的风格以便快速复用。
  - 不捏造使用次数、作者名或商用标识。
- **AC-4（详情预览与键盘 ESC 层次）**：点击卡片右下角预览按钮打开模态内风格详情预览（大图/降级封面、分类/包/标签、完整风格提示词与「应用风格」按钮）；按 `Escape` 优先关闭包筛选菜单或详情预览，不连带误关整座风格库弹窗。
- **AC-5（47px 素材卡槽呈现与悬停交互）**：选中任意风格（含纯文生图/文生视频节点，即使无其他媒体卡槽）后，在 `.wf-config-panel__slot-row` 内渲染 `47px × 47px` 风格卡槽（封面缩略图/降级图标 + 底部「风格」标识 + 右上角 `×` 清除按钮）；鼠标/键盘悬停弹出不透明的 `StyleSlotHoverPreview`，展示完整风格提示词与「替换风格」「移除风格」操作；持久化随节点 `data.styleRefs` 保存与撤销/重做。
- **AC-6（端到端提示词拼接闭环）**：风格提示词仅作为上下文在编译与执行提交链路中参与拼接，不污染可见输入框正文（`data.prompt`），并剥离 `omnimux-assets` 写入的 `云端分类：`/`云端来源：` 内部元信息行；统一经由 `styleContext.ts` + `resolveGenerationPrompt` 注入 `buildCanvasUpstreamFingerprint`、`buildUiUpstreamFingerprint`、`prepareExecutionSlotGraph`（RunSnapshot）与 `collectLegacyMaterialSlotInputs`，避免快照路径与旧路径重复拼接（恰好出现 1 次）；保留 `@ref[...]` 多模态解析与音频节点豁免；取消风格后下一次提交不再携带该风格提示词。
- **AC-7（亮暗双主题/窄屏与设计系统门禁）**：所有新增浮层、卡片与弹窗均使用宿主已定义的 `--dsw-alias-*` 令牌，严禁裸写 hex/rgba、严禁 `backdrop-filter`、严禁中文间隔号 `·`、严禁 Show-Don't-Tell 冗余成功 Toast；支持暗色、亮色主题及 `640px` 窄屏无横向溢出，完成 Stage 1 HTML 演示与真实 Chromium E2E 全链路验收。

## 技术方案与涉及文件

- **共享契约与提示词拼接 SSOT**：
  - `plugins/plugins/omnimux-workflow/src/shared/graph/styleContext.ts`（新增：`NodeStyleRef`、`normalizeNodeStyleRefs`、`stripCloudMetadataLines`、`extractCloudSourceIdFromAsset`、`formatStylePromptContext`、`composeLocalPromptWithStyles`）
  - `plugins/plugins/omnimux-workflow/src/shared/graph/generationPrompt.ts`（接入 `data.styleRefs`；音频节点忽略风格）
  - `plugins/plugins/omnimux-workflow/src/shared/validation/operationUi.ts`、`plugins/plugins/omnimux-workflow/src/shared/graph/feedSlot/assembleEffectiveInputs.ts`（透传 `styleRefs?: unknown`）
- **资产库桥接与本地最近使用**：
  - `plugins/plugins/omnimux-workflow/src/canvas/bridge/styleLibraryClient.ts`（新增）
  - `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/styleRecentStore.ts`（新增）
- **UI 组件与样式 / i18n**：
  - `plugins/plugins/omnimux-workflow/src/canvas/editor/components/StyleLibraryModal/StyleLibraryModal.tsx` & `index.ts`（新增，直接引入 `../../../ui/CustomModal.tsx`）
  - `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/StyleSlotHoverPreview.tsx`（新增）
  - `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx`（工具栏「风格」按钮、47px 风格卡槽行与指纹同步）
  - `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/index.tsx`（挂载 `<StyleLibraryModal />` 并处理撤销栈写入）
  - `plugins/plugins/omnimux-workflow/src/canvas/i18n/dict.zh.ts` & `dict.en.ts`、`plugins/plugins/omnimux-workflow/src/canvas/theme/components.css`
- **演示与测试**：
  - `ui-demo/canvas-style-library-demo.html`
  - `plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs`
  - `plugins/plugins/omnimux-workflow/tests/e2e/canvas-style-library.e2e.test.mjs`
  - `plugins/plugins/omnimux-workflow/tests/canvas-pick-ref-and-presets.test.mjs`（同步 `wf-config-panel__prompt-header` 判空条件）

## 假设

1. **单风格卡槽默认语义（可演进）**：参考竞品画布节点通常挂载 1 个活跃风格卡（再次选择风格时替换当前已挂风格，结构为 `styleRefs: NodeStyleRef[]` 以保留未来扩展多风格的兼容性）；若无显式需求，单次选择写为 `[styleRef]`。
2. **提示词无重复拼接不变量**：`buildCanvasUpstreamFingerprint`、`buildUiUpstreamFingerprint`、`prepareExecutionSlotGraph`（仅在读取 `nodeData` 计算 `localText` 时）和 `collectLegacyMaterialSlotInputs`（读取 `data`）传入完整 `styleRefs`，而 `effectiveSlotFingerprint` 与 `collectSnapshotInputs` 仅传 `{ prompt: localText, materialType }`（不传 `styleRefs`），因此现代快照路径与旧执行路径均保证风格提示词只拼接 1 次。
3. **`omnimux-assets` 数据边界**：云端目录已有 151 条带 `meta.prompt_text` 的风格记录和 6 个子分类；本地库保存云端条目后会写 `source: "cloud:<id>"` 与描述后缀，前端解析本地风格提示词时剥离元信息后缀可还原干净提示词。
4. **`ConfigPanel` 门禁兼容边界**：`StyleLibraryModal` 独立于 `ConfigPanel/index.tsx` 并直接引入 `CustomModal.tsx`（而非 `ui/index.ts`），同时保持现有工具栏从左到右 `[画布参考] [风格] [预设提示词]` 的 `height: 28px` 布局，因此 `configPanelExpand.test.mjs`、`group-operation-compat.e2e.test.mjs` 与 `canvas-composer-top-toolbar.e2e.test.mjs` 均可继续通过。

## 证伪方式

1. 若 `styleRefs` 在快照或旧路径中被拼接 0 次、2 次或混入 `云端来源：` 元信息，`canvas-style-library.test.mjs` 与 E2E `GenerationGateway.submit` 捕获断言将直接失败。
2. 若 `StyleLibraryModal` 间接导致 `CustomModal` 进入 `ConfigPanel/index.tsx`、引入 `ui` barrel 破坏 `group-operation-compat.e2e.test.mjs` 或改变现有工具栏位置，既有单测 `configPanelExpand.test.mjs`、`group-operation-compat.e2e.test.mjs` 与 `canvas-composer-top-toolbar.e2e.test.mjs` 将直接失败。
3. 若风格库弹窗、包筛选菜单或 47px 卡槽悬停预览使用裸色或透明背景/backdrop-filter，静态门禁 `verify:dsw-tokens` / `guard:popover` 与 E2E 不透明度计算校验将直接失败。
4. 若未挂载真实 `omnimux-assets` HTTP 路由（清单、分页、搜索、媒体代理、保存到本地、读取本地 `type=style`），E2E 测试中的分类筛选、搜索、星标收藏到「我的风格库」以及无封面降级渲染将直接失败。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/canvas-pick-ref-and-presets.test.mjs` :: `AC-1 & AC-6: ConfigPanel places compact triggers in prompt-header-actions with zero height regression and zero button[class*="add"] traps`
  - 原断言：`panelSrc` 中 `.wf-config-panel__prompt-header` 的 `--empty-slots` 修饰符判断精准匹配 `!hasSlots && !textOnlySources.length && !documentSources.length`。
  - 必须改的理由：纯文生图/文生视频节点本身没有传统媒体或文本连线卡槽，挂载风格卡槽（`attachedStyleRefs.length > 0`）时必须展开 `.wf-config-panel__slot-row` 并移除 `--empty-slots` 紧凑修饰符，因此判空条件需纳入 `&& !attachedStyleRefs.length`（而在无任何风格与卡槽时仍保持原 `--empty-slots` 紧凑表现）。
  - 新期望证据：`canvas-pick-ref-and-presets.test.mjs` 更新后通过、`canvas-composer-top-toolbar.e2e.test.mjs`（校验空槽节点仍省略 `wf-prompt-slot-row`）与 `canvas-style-library.e2e.test.mjs`（校验纯文生图/文生视频节点选中风格后出现 47px `wf-style-slot`）均全绿通过。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/textSlotAcceptance.test.mjs` :: `TC-T02-02: ConfigPanel 对纯文本模型追加 wf-config-panel__prompt-header--empty-slots 且不渲染空 span`
  - 原断言：校验 `ConfigPanel/index.tsx` 中 `--empty-slots` 的修饰符拼接正则仅包含 `!hasSlots && !textOnlySources.length && !documentSources.length`。
  - 必须改的理由：同上，纯文本模型或文生图模型在未附带风格卡槽（`!attachedStyleRefs.length`）时仍保持原 `--empty-slots` 高度收紧表现；挂载风格卡槽后需同步展示 47px 风格卡槽行。
  - 新期望证据：`textSlotAcceptance.test.mjs` 更新正则后通过，且全量 `omnimux-workflow` 单测套件全绿通过。

## 回归验证

### ASR 转写节点与风格上下文隔离对称性

- 输入范围：携带非空 `styleRefs` 的 `materialType: 'audio'` 音频节点及 `materialType: 'text', selectedTool: 'audio-transcription'` 语音转写节点输入与本地 `prompt` 文本。
- 性质：`resolveGenerationPrompt` 与配置面板 `supportsStyleLibrary` 保持对称，对音频与 `audio-transcription`（ASR）节点均不拼接任何风格提示词上下文。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs`
- 撤回后失败：在工作树隔离撤回 `generationPrompt.ts` 中 `data.selectedTool === 'audio-transcription'` 排除分支后，执行 `node --test plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs` 失败（6/7 通过，1 项失败），行 209 抛出 `AssertionError [ERR_ASSERTION]`，实际值为 `听写校正要求\n\n日系赛璐珞，日系平涂插画风格， 2D` 而非期望值 `听写校正要求`。
- 恢复后通过：恢复 `generationPrompt.ts` 完整条件并执行同一命令 `node --test plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs`，全部 7/7 用例通过，退出码为 0。
