# 规格：槽位化 Prompt 模板（`@图片N` / `@视频N` / `@音频N` / `【】`）与引用顺序/数量校验

## 目标

解决多图/多视频参考生成场景中提示词占位符遗漏、引用序号与实际连接槽位错配的问题（Issue #710），确保 `@视频N` / `@图片N` / `@音频N` 与上游分配顺序、数量一一对应，并在任何未填写 `【...】` 模板占位符或越界引用时于编排前、画布就绪校验与执行提交门禁三处统一阻断。

## 范围与契约

1. **共享纯函数解析与校验真源（`plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.ts`）**：
   - **支持语法**：
     - 槽位媒体引用：`[@＠](图片|图|视频|音频|image|img|video|vid|audio)(\d+)`，前驱不得为 `[A-Za-z0-9._%+-]`（防邮箱误触发），后继不得为 `[A-Za-z0-9_]`；1-based 序号映射到同模态已分配有序列表（`image` / `video` / `audio` 各自独立从 1 开始计数）。
     - 模板占位符：`【([^【】\n]*)】`。
     - **隔离保护**：扫描前先提取既有的 `@ref[nodeId:slotIndex:label]` 区间，跳过 `@ref[...]` 内部文本，避免节点文件名意外命中 `@图片1` 或 `【...】`；当 `ignoreMockSentinel: true`（来自上游合并输出而非本地用户输入）时，忽略 `mockGateway.ts` 的合成哨兵 `【mock 生成结果】`。
   - **阻断错误（`errors`）**：
     - 存在任意未填写 `【...】` 占位符 → `prompt_placeholder_unfilled`。
     - 槽位序号 `< 1` 或超出当前同模态已分配有效参考数量 → `prompt_slot_out_of_range`。
   - **非阻断顺序提示（`warnings`）**：
     - 同模态已分配引用在 Prompt 首次出现的唯一序号序列非严格递增（如先 `@图片2` 后 `@图片1`），或当该模态总参考数 `> 1` 且仅引用靠后序号而跳过更小序号（如仅写了 `@图片2` 未引用 `@图片1`） → `prompt_slot_order_mismatch`（仅警告提示，不阻断提交）。
2. **模型兼容分配与就绪校验联动（`compatKernel.ts`、`inputAssignment.ts`、`executionReadiness.ts`、`canvasSlotRecompute.ts`）**：
   - 在 `CompatReasonCode` 中增加 `prompt_placeholder_unfilled` 与 `prompt_slot_out_of_range`。
   - `resolveInputAssignment` 在选定 `selected` 方式后（绝不借模板错误切换模型或生成方式），采集 `selected.records` 中状态为 `ready | pending` 的 `image` / `video` / `audio` 已入槽输入，按序构建 `AssignedMediaSlotRef[]` 并校验 `effectiveFingerprint.prompt`；`templateValidation.errors` 直接进入 `blocked`，驱动 `ready`、`reasonCode`、`compat` 与 `findExecutionReadinessFailure` 自动阻断。
3. **多模态执行编译与网关提交前 Fail-Closed（`slotContractTypes.ts`、`multimodalCompiler.ts`、`materialGatewayExecutor.ts`）**：
   - `compileMultimodalPrompt` 接受可选 `assignedReferences?: AssignedMediaSlotRef[]` 与 `ignoreMockSentinel?: boolean`，统一运行 `validateSlottedPromptTemplate` 并将 `@ref[...]` 与 `@图片N`/`@视频N`/`@音频N` 按源码出现顺序一并编译为 `cleanedPrompt`、`resolvedReferences`（按顺序与去重键记录真实绑定媒体）及交错模态切片 `interleavedParts`；引用未就绪时平滑降级为文本标签而不崩溃，同时返回 `templateValidation`。
   - `materialGatewayExecutor` 按最终解析出的 `inputReferences` 顺序传入 `assignedReferences`，若 `compiled.templateValidation?.errors.length > 0` 则在 `gateway.submit` 之前直接抛出 `SeamGatewayError(err.code, err.message)`。
4. **画布 UI 反馈与跳转定位（`PromptTokenEditor.tsx`、`PromptTemplateStatusStrip.tsx`、`ConfigPanel/index.tsx`、`i18n`）**：
   - 仅当 Prompt 实际包含槽位引用或 `【...】` 时渲染紧凑状态条 `PromptTemplateStatusStrip`；普通纯文本 Prompt 返回 `null`，不引入多余视觉噪音。
   - 展示每个 `@图片N`/`@视频N`/`@音频N` 的实时绑定映射（`→ 文件名`）或错误状态（`未连接`/`超出 N 个`/`序号无效`）；未填写 `【...】` 渲染为可点击按钮胶囊，点击调用 `PromptTokenEditorRef.selectTextRange(start, end)` 直接选中对应占位符范围便于原地改写。
   - `GenerateButton` 禁用态及提示词容器边界与就绪态实时联动，完整复用现有 `--dsw-*` / `--wb-*` 语义样式 Token，覆盖亮/暗主题与窄屏，无中点分隔符。

## 假设

假设在 `shared/validation/promptTemplate.ts` 建立单一模板解析与校验真源，并在 `inputAssignment`（画布/执行前就绪与兼容）、`multimodalCompiler` + `materialGatewayExecutor`（运行编译与网关前 Fail-Closed 守卫）和 `PromptTemplateStatusStrip` + `PromptTokenEditor`（编辑期即时映射与定位）三层消费同一契约，即可在保持纯文本提示词、已有 `@ref[...]` 胶囊和模拟网关下游无副作用的前提下，彻底消除多参考顺序错配、越界引用与未填 `【】` 误提交。

## 证伪方式

以下任一情况即证伪上述假设：
1. 含有 `@图片3`（当前仅 2 张图）、`@视频1`（未连视频）、`@图片0` 或未填 `【运镜动作】` 的节点仍能通过 `findExecutionReadinessFailure`、界面「生成」按钮保持可点击，或触发了 `gateway.submit`。
2. 含有 `@图片2` 早于 `@图片1` 的提示词未能产出顺序告警，或错误地阻断了本身数量合法的生成，或 `@图片1`/`@图片2` 在 `multimodalCompiler` 中错配了媒体顺序。
3. 正常纯文本 Prompt、含 `@ref[id:slot:【示例】.png]` 的胶囊文本、邮箱地址或来自上游 mock 文本节点的 `【mock 生成结果】` 被误判为未填占位符或模板错误。
4. 既有 `omnimux-workflow` 测试或 `verify-test-standard-declarations.mjs`、`build:all` 出现回归失败。
