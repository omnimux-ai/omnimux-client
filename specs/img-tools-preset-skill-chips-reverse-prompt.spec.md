# 预设技能芯片条、比例卡片与提示词反推快捷操作

## 假设

图片工具栏的「九宫格（11 项预设）」「人像调节」「720 度全景图」虽已支持立即新建下游图片卡，但缺乏结构化预设元数据、配置面板内的技能芯片、人像质感强度档位、与目标比例匹配的初始卡片尺寸及比例回退提示；同时「提示词反推」完成后的文本卡片缺少「复制提示词」和「继续创作图片」快捷动作。本 PR 按 #1602 第 7 步补齐上述体验，不引入任何居中弹窗，也不自动发起生成扣费。

## 证伪方式

1. `presetWorkflows.test.mjs` 验证 `resolvePresetLaunchConfig` 返回 `presetMeta`、`preferredAspectRatio`、`aspectRatioSnappedFrom`、`2:1` 宽幅尺寸（`420×210`）及人像质感三档提示词拼装。
2. `PresetSkillChipBar.test.mjs` 验证技能芯片展示、移除芯片清理 `presetMeta`/`preferredAspectRatio`、人像三档强度同步 `prompt` 与 `portraitIntensity`、恢复默认提示词，以及仅在 `actualAspectRatio !== aspectRatioSnappedFrom` 时渲染非阻断比例回退提示。
3. `ReversePromptActionsBar.test.mjs` 验证复制提示词写入剪贴板并切换临时已复制态，以及「继续创作图片」创建连线的未运行下游图片卡（`autoRun: false`）且不修改源文本卡。
4. `omnimux-workflow` `typecheck`、`build`、`verify:dsw-tokens` 与 `corepack pnpm prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 7 步，沿用现有 `presetWorkflows.ts`、`ConfigPanel` 与文本卡片渲染架构及 PRDs `17-nine-grid-presets`、`18-portrait-adjust`、`19-panorama-720`、`21-reverse-prompt`，不新增外部依赖，不改变后端或网关协议。
