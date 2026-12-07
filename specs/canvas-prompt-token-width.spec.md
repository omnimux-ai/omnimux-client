# 规格：画布提示词 `@` 引用胶囊短标签（`图片 N` / `视频 N` / `音频 N`）、字数统计一致性与默认输入框加宽 (#763)

> Issue: [#763](https://github.com/omnimux-ai/omnimux-client/issues/763)

## 研究依据与设计取舍

- **现状问题与实测定位**：
  1. 当前 `PromptTokenEditor` 将媒体类 `@ref[nodeId:slotIndex:label]` 渲染为原始素材文件名 + `#N` 序号徽标（例如 `[thumb] 分镜2关键帧｜双人偶教... #3 ×`），同时 `PromptTokenEditor.visualLength` 剥离 `@ref` 壳后按**原始文件名字符长度**累加计数，导致长文件名素材在视觉上被截断成同一前缀，却在右下角统计为大量虚高字符（实测截图 46 字正文 + 2 枚引用计数高达 `100/7000`）。
  2. 执行编译器 `multimodalCompiler` 的传统标签路径将 `@ref[...]` 替换为 `[参考图: fileName]`、`[参考视频: fileName]`、`[参考音频: fileName]`，与输入框胶囊展示形式及字符统计口径均不一致；而视频参数字数验证 `validateVideoParamsForUi` 与音频读数闸门 `resolveAudioPromptGate` 又各自直接统计原始字符串长度。
  3. `ConfigPanelShell` 默认宽度固定为 `480px`，在包含槽位卡槽行、操作胶囊（画布点选/预设/展开）、带引用胶囊的多行提示词以及底部模型与四段式参数栏时横向局促，中文长句频繁折行。
- **方案选型与对标**：
  - 对标同类分镜与多参考视频编辑器（如 Seedance/Higgsfield 多模态参考语法及本仓既有 `@图片1`/`@视频1`/`@音频1` 槽位协议 `promptTemplate.ts`）：在富文本胶囊内使用按模态独立编号的短标签 `图片 1` / `视频 1` / `音频 1`（英文 `Image 1` / `Video 1` / `Audio 1`），移除冗余 `#N` 后缀徽标；保留底层 `@ref[nodeId:slotIndex:label]` 作为持久化身份真源（保证撤销、重排、跨节点复制粘贴与执行解析不丢绑定），并将原始素材文件名保留在悬停 `title`（无中点分隔符）与 `@` 候选菜单副文本中。
  - 在共享纯模块 `src/shared/graph/promptRefFormat.ts` 建立单一展示与计数真源：`PromptTokenEditor` 胶囊渲染与右下角计数、音频/视频长度闸门、`multimodalCompiler` 编译结果全部消费同一格式化输出，使输入框可见字数与模型收到的有效提示词字符数严格一致（1:1 对齐）。
  - 将 `ConfigPanelShell` 默认宽度从 `480px` 放宽至 `600px`，并增加纯函数 `resolveConfigPanelWidth(preferredWidth, viewportWidth)` 在窄视口（如 `540px` / `390px`）自动收敛至 `Math.max(320, viewportWidth - 24)`，兼顾桌面舒适输入宽度与小屏零横向溢出。

## 假设

如果将媒体类 `@ref` 胶囊展示文案、提示词长度计算真源、`videoParamAdapter`/`audioParamAdapter` 长度闸门与 `multimodalCompiler` 输出格式统一收口到共享模块 `src/shared/graph/promptRefFormat.ts`（按模态输出 `图片 N` / `视频 N` / `音频 N` 及英文对等短语，保留 `@ref[nodeId:slotIndex:label]` 持久化身份与原始文件名提示），并将 `ConfigPanelShell` 默认宽度提升到 `600px` 且按视口宽度自适应限宽，那么用户在输入框内看到的是干净一致的 `图片 1` / `视频 1` / `音频 1` 短标签，字数统计与实际提交到模型侧的 Token 字符数严格一致，且默认编辑区在桌面宽屏更从容、在窄视口下也不发生裁切或溢出。

## 证伪方式

以下任一观测结果出现，即证伪上述假设：
1. 输入框中媒体引用胶囊仍展示原始文件名（如 `hero.png`）或残留 `.wf-prompt-token__slot-tag`（`#N`）徽标，或拖放/调整槽位顺序/从画布新建连线后胶囊序号与当前槽位顺序不一致。
2. 同一条包含媒体 `@ref[...]` 的提示词，在 `PromptTokenEditor` 右下角计数器显示的字数、文本输入总字符长度（正文 + 可见胶囊标签 `图片 1`）、`resolveAudioPromptGate` / `validateVideoParamsForUi` 校验长度，以及 `compileMultimodalPrompt().cleanedPrompt` 的字符数之间出现任何偏差。
3. 桌面视口（≥ 768px）下默认 `ConfigPanelShell` 宽度仍为 `480px` 而非 `600px`，或在窄视口（`540px` / `390px`）下 `.wf-panel-shell` 超出视口边界或产生水平滚动溢出。
4. 亮/暗双主题、多行换行、邮箱防误触、单步撤销或既有 `omnimux-workflow` 单元测试/类型检查/全量构建/真实浏览器 E2E 测试出现回归失败。

## 验收标准

- **AC-1（胶囊标签规范化与实时同步）**：`image` / `video` / `audio` 媒体类 `@ref` 胶囊在中文下显示 `图片 1` / `视频 1` / `音频 1`（英文 `Image 1` / `Video 1` / `Audio 1`），无 `#N` 徽标；悬停 `title` 显示 `图片 1 (原文件名)`（无中点 `·`）；文本/JSON 文档类引用继续保持节点名且无 `#N`；当槽位重排或未连线节点刚连入并分配槽位时，已挂载胶囊文案与编号自动就地刷新且不丢失光标。
- **AC-2（`@` 选择菜单可识别性）**：`MentionPopover` 中「当前参考素材」里的媒体项主标题展示 `图片 1` / `视频 1` / `音频 1`，副标题展示原始素材名，支持按 `@图片1`、`@图片 1` 与原始文件名搜索过滤并高亮匹配片段；「从画布添加」未连线候选保留原始素材名。
- **AC-3（字数统计与提交文本一致）**：`PromptTokenEditor` 右下角计数器、`resolveAudioPromptGate`、`validateVideoParamsForUi` 与 `multimodalCompiler.cleanedPrompt` 共用同一展示格式，使长文件名素材不再导致虚高字数，可见标签长度与实际提交文本长度 1:1 一致。
- **AC-4（默认宽度放宽与窄视口适配）**：`ConfigPanelShell` 默认宽度为 `600px`（`marginLeft: -300px`），窄视口按 `Math.min(width, Math.max(320, viewportWidth - 24))` 自动收敛并响应 `resize`，不破坏现有显式传 `width` 用例。
- **AC-5（质量闭环与双主题）**：新增及既有单元测试、类型检查、`build:all`、真实 Chromium（`ego-browser`）E2E 与亮/暗双主题截图验收全部通过。

## 旧标准变更

由于本次需求将媒体 `@ref` 胶囊文本与执行输出从原始文件名 + `#N` 徽标收口为模态编号短标签（`图片 N` / `视频 N` / `音频 N`），并将默认面板宽度从 `480px` 放宽至 `600px`，以下既有测试断言已同步至新契约：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/ConfigPanelShell.followNode.test.mjs` :: `mounts inline inside owner node below card (+12px) and never mutates .wf-canvas-editor into dock split mode`
  - 原断言：`shell.style.width === '480px'` 与 `shell.style.marginLeft === '-240px'`；必须改的理由：`ConfigPanelShell` 默认宽度放宽至 `600px`；新期望：`600px` / `-300px`，且新增窄视口响应式限宽回归用例通过。

- `plugins/plugins/omnimux-workflow/tests/canvas-config-panel-follow-node.e2e.test.mjs` :: `选中分组内节点时面板直接渲染于节点正下方 12px，画布无 dock 属性与预留高度变量`
  - 原断言：`inlineShell.style.marginLeft === '-240px'`；必须改的理由：`ConfigPanelShell` 默认宽度升级为 `600px`；新期望：`inlineShell.style.width === '600px'` 与 `inlineShell.style.marginLeft === '-300px'`。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/PromptTokenEditor/mentionUxRegression.test.mjs` :: `multimodal token spans render distinct icons/badges and omit #N on text tokens`
  - 原断言：媒体胶囊显示原始文件名、`#2` 后缀徽标与按文件名累加的字数；必须改的理由：媒体胶囊改为 `图片 N` / `视频 N` / `音频 N`，移除 `#N` 徽标并把原始文件名保留在 `title` 中，计数器同步按展示长度统计；新期望：`视频 1` / `音频 1` / `图片 2`、无 `.wf-prompt-token__slot-tag`、`title === '图片 2 (主图.png)'` 与对齐后的可视字数计数。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/managedVideoExecution.test.mjs` :: `managed video uses selected references and runs only active pending upstream images`
  - 原断言：`capture[0].prompt` 匹配 `/active-a/`（旧 `[参考图: active-a.png]`）；必须改的理由：`input-b` 为槽位 1、`input-a` 为槽位 2，编译输出对齐输入框展示为 `'Use 图片 2 and ignore .'`；新期望：精确断言 `capture[0].prompt === 'Use 图片 2 and ignore .'`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `1. Interleaved 多模态切片编译（图文交错结构）`
  - 原断言：`cleanedPrompt` 为 `[参考图: hero.png]` / `[参考图: cyberpunk_city.jpg]`；必须改的理由：`multimodalCompiler` 统一消费 `图片 N` 格式使编译字符与输入框保持 1:1；新期望：`开头特写：图片 1 随后转场至 图片 2 结束画面。` 并断言与 `measurePromptDisplayLength` 相等。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `2. 传统模型纯文本清洗与 resolvedReferences 提取`
  - 原断言：`cleanedPrompt` 含 `[参考图: character_sheet.png]`；必须改的理由：同上统一编号标签契约；新期望：`生成电影级特写：参考 图片 1 的角色形象与着装。`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `3. 混合模态引用（图片 + 音频 + 视频）编译`
  - 原断言：`cleanedPrompt` 含 `[参考图: main.png]` / `[参考视频: camera.mp4]` / `[参考音频: bgm.mp3]`；必须改的理由：同上统一编号标签契约；新期望：`主体参考 图片 1，运镜参考 视频 2，背景音 音频 3。`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `4. 缺失素材平滑降级容错（不抛出致命异常）`
  - 原断言：降级文本与 `interleavedParts` 匹配 `[参考图: ...]` / `deleted.png`；必须改的理由：缺失素材平滑降级同样使用 `图片 1` / `图片 2` / `图片 3` 短标签；新期望：`存在素材 图片 1 和缺失素材 图片 2 以及未连入 图片 3`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `5. slotState 备用查找（在 upstreamOutputs 缺失时能从卡槽状态恢复）`
  - 原断言：`cleanedPrompt` 为 `基于 [参考图: fallback.png] 生成场景`；必须改的理由：同上统一编号标签契约；新期望：`基于 图片 1 生成场景`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `6. MultimodalCompiler 类静态包装与工具函数契约`
  - 原断言：`formatFriendlyTag` 返回 `[参考图: photo.jpg]` 等；必须改的理由：`formatFriendlyTag` 对外统一返回按模态编号短标签；新期望：`formatFriendlyTag('image', 'photo.jpg', 0) === '图片 1'`、未带序号返回 `'图片'`、`cleanedPrompt === '参考 图片 1'`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `7. 集成调度：materialGatewayExecutor 运行时自动触发编译并注入 cleanedPrompt 与 references`
  - 原断言：`req.prompt` 为 `根据 [参考图: character.png] 的外观生成机甲战士`；必须改的理由：同上统一编号标签契约；新期望：`根据 图片 1 的外观生成机甲战士`。

- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `8. Issue #710: 槽位化提示词 @图片1/@视频1 编译出确定顺序 references 与交错 interleavedParts`
  - 原断言：混入的旧 `@ref[legacy_1:0:bg.png]` 编译为 `[参考图: bg.png]`；必须改的理由：同上统一编号标签契约；新期望：混入编译为 `图片 1` 且验证长文件名混编后展示长度与 `cleanedPrompt` 相等。

