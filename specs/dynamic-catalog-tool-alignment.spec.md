# 动态对齐网关实时模型目录（工具列表、契约别名、错误推荐与预设模板）

- 关联工单：#1453
- 基准提交：c37aeb01ff1b7708206bf397d0d361237ad9fe90

## 假设

1. 当网关实时快照下架旧模型并更新 `defaults.chat` / `defaults.vision_chat` 后，`omnimux_text_complete` 的入参 `model.enum` 应仅暴露当前在售快照内且未被门禁禁用的文本模型，并把网关默认模型置顶，从而避免主模型从静态旧枚举首位顺手选中已下架型号。
2. 网关 Contract v2 将多模态输入合并到 `chat` 操作后，根据实际声明的输入模态派生只读兼容别名（含 `image`/`video` 派生 `vision_chat`，含 `document` 派生 `document_analyze`）可在不放宽纯文本模型边界的前提下让网关新增多模态模型兼容旧调用与查询。
3. SubmitGuard 的同家族替代建议若按本次提交的 `assets` 与 `prompt` 过滤兼容性，并在存在精确操作匹配兄弟模型时收敛到精确集合，可避免误推荐不支持目标模态或操作的型号，同时不破坏已退役操作名（如 `minimax-h3#end_frame`）的跨操作回退。
4. 内置工作流预设 `app-builtin-video-to-prompt` 移除硬编码文本模型后，运行时可统一跟随 `catalog.defaults`，且不会影响预设校验或模型对齐门禁。

## 证伪方式

- 将修改的源文件回退到基准提交 `c37aeb01ff1b7708206bf397d0d361237ad9fe90`，重跑新增回归测试；若新测试出现预期失败、恢复后全部通过，即证明回归用例确实捕获了对应缺陷。
- 使用含 `defaults.chat` 与新增多模态 `chat` 模型、不含旧模型的快照运行 `mountTextComplete`、`getRuntimeContractIndex`、`buildModelCatalog`、`omnimux_models_list` 与 `guardSubmit`，核对枚举剔除与置顶、别名按模态精准派生、同家族推荐排除不兼容兄弟模型。
- 实跑 `verify-cross-plugin-model-alignment.test.mjs`、`qa-verify-preset-workflow-standards.mjs`、`verify-plugin-load.mjs` 与 `test-agent-tools.mjs --all --budget`，确认 `budget-baseline.json` 未修改且无预算超限。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：contract
- 决策边界：仅收口 Hub 文本工具注册枚举、网关 Contract v2 文本操作别名、同家族错误建议过滤与一处内置预设硬编码；不改变公共工具入参字段、计费规则、授权流程或 `budget-baseline.json`。

### 对标 1：DeepSeek Harness 工具注册生命周期

- 来源：`app/deepseek-harness/packages/core/tools/src/index.ts`
- 固定版本：当前子模块 pin（基准提交 `c37aeb01ff1b7708206bf397d0d361237ad9fe90`）
- 证据引用：`app/deepseek-harness/packages/core/tools/src/index.ts` 中 `ToolsService.register()` 返回精确 disposer 并在 `ctx.effect` 中管理注销；同名重复注册会抛错，因此必须先注销旧定义再注册新定义。
- 证据等级：source-read
- 借鉴点：在 `mountTextComplete` 中保存 `disposeTool`，订阅 `omnimux/model-catalog-updated` 时先比较有序 `modelIds` 列表，仅在发生变化时先 dispose 再重注册，并通过 `ctx.effect` 确保卸载幂等。
- 不采用及原因：不每次事件无条件重注册，避免频繁替换工具定义导致上下文缓存前缀抖动；不引入全局轮询定时器，直接复用现有快照变更事件。

### 对标 2：Hub 目录默认解析与模态隔离

- 来源：`plugins/plugins/omnimux/src/catalog/list.js`
- 固定版本：基准提交 `c37aeb01ff1b7708206bf397d0d361237ad9fe90`
- 证据引用：`plugins/plugins/omnimux/src/catalog/list.js` 的 `buildModelCatalog` 以 `gatewayIds` 为成员真源筛选文本桶并同步 `defaultsByOperation`。
- 证据等级：source-read
- 借鉴点：让 `omnimux_text_complete` 的入参枚举与 `buildModelCatalog` 共享相同的快照在售过滤规则，离线无快照时回退到随包底稿；错误推荐与别名匹配复用同一契约输入模态真源。
- 不采用及原因：不直接删除本地 YAML 契约或随包离线底稿，确保无网与单测环境仍可启动运行。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅修改提示词/手工改静态底稿） | 改动表面最小 | 下次网关换代立刻再次漂移，仍会报下架与不支持操作错误 | 网关下架任意模型或新增多模态模型即失效 | 放弃 |
| 方案 B（按快照动态过滤置顶 + 按事件增量重注册 + 按模态派生别名与精准建议） | 一次根治静态枚举漂移、别名缺失与错误推荐误导，离线兜底与预算不变 | 需保证注销后重注册幂等且无变更跳过 | 若快照为空则自动退回启用的本地/底稿集合 | 采用 |

### 证伪条件与最小验证

- 推翻条件：如果 `test-agent-tools.mjs --all --budget` 报预算变更，或 `omnimux_text_complete` 在快照未变时重复注销重注册，或纯文本模型被赋予 `vision_chat` / `document_analyze` 别名，即回退重评。
- 最小实验：先跑定向单测与回滚对照，再跑完整插件构建、预算检查与 `omnimux` 全套测试。
- 原创与许可证声明：全部为仓内原创实现，未复制任何第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/client/projects/appOwnershipFork.test.mjs` :: `app-builtin-video-to-prompt 分析核心生成节点修正为合法的 text-to-text 工具，严禁 prompt-template`
  - 原断言：要求 `analysisNode.data.model === 'gemini-3.8-flash'` 与 `analysisNode.data.params.model === 'gemini-3.8-flash'`。
  - 变更原因：工单 #1453 移除内置文本预设中硬编码的已下架模型 ID，与视频预设节点一致改为运行时动态跟随 `catalog.defaults`。
  - 新期望证据：改为断言 `data.model === undefined` 与 `data.params.model === undefined`，且 `qa-verify-preset-workflow-standards.mjs` 同步强制禁止文本生成预设硬编码模型。
- `plugins/scripts/verify-cross-plugin-model-alignment.test.mjs` :: `baseline repository contracts pass cross-plugin model alignment verification`
  - 原断言：要求 `report.alignment.templateModelsChecked === 1`（对应 `presetWorkflows.js` 唯一残留的硬编码 `gemini-3.8-flash`）。
  - 变更原因：移除上述唯一硬编码文本模型后，预设模板不再声明静态模型 ID。
  - 新期望证据：改为断言 `report.alignment.templateModelsChecked === 0`，跨插件对齐脚本其余检查项均保持不变并通过。

## 回归验证

### 动态对齐网关实时模型目录与精准推荐

- 输入范围：含新默认推荐 `gemini-4-hydrogen` 且不含已下架 `gemini-3.8-flash` 的实时快照；含 `image`/`video`/`pdf` 输入的网关 Contract v2 `chat` 模型、仅含 `pdf` 模型与纯文本模型；带音频或视频附件的 `vision_chat` 拒绝请求；内置预设 `app-builtin-video-to-prompt`。
- 性质：`omnimux_text_complete` 的 `model.enum` 按快照剔除已下架型号并将网关默认置顶，仅在有序列表变更时注销并重注册、卸载后不再响应；网关多模态 `chat` 模型严格按输入模态派生 `vision_chat`/`document_analyze` 只读别名并同步至 `defaultsByOperation` 与 `omnimux_models_list`；SubmitGuard 同家族建议仅保留兼容当前素材且在存在精确操作匹配时收敛到精确集合；内置预设不再硬编码文本模型。
- 属性用例：plugins/plugins/omnimux/src/text/mount.test.js
- 撤回后失败：将 8 个产品源文件（`text/mount.js`、`catalog/gateway-contract.js`、`catalog/project.js`、`catalog/list.js`、`catalog/models-tool.js`、`catalog/contract/submit-guard/guard.js`、`catalog/contract/submit-guard/admission.js`、`presetWorkflows.js`）切回基准提交 `c37aeb01ff1b7708206bf397d0d361237ad9fe90` 后运行 5 份回归测试，结果为 `REVERT_EXIT=1`（55 通过 / 5 失败，5 处目标全部变红）。
- 恢复后通过：恢复 8 个产品源文件至 `HEAD` 后重跑相同 5 份测试，结果为 `RESTORE_EXIT=0`（69/69 通过，0 失败）；`omnimux` 全套测试（网络守卫 2/2、常规 4,742/4,742、Chromium E2E 117/117、跨插件媒体矩阵 2/2）0 失败、0 跳过。
- 兄弟路径排查：已检索全仓插件内工具 Schema `enum:`，确认仅 `omnimux_text_complete` 暴露模型 ID 列表；`omnimux_image_submit` / `omnimux_video_submit` / `omnimux_audio_submit` 均无静态模型枚举，引导调用 `omnimux_models_list`。
