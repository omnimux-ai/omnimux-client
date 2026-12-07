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
