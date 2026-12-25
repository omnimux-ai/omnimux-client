# 规格：画布多格式 `@` 素材引用自动适配与顶部统一气泡提示重构

- 关联工单：#1192
- 适用范围：`plugins/plugins/omnimux-workflow`

## 目标

1. 支持粘贴、键入与上下游图变更时自动适配常见 `@` 素材引用格式（`@Image1`、`@image 1`、`@img1`、`@图片1`、`@图1`、`@参考图1`、`@Video1`、`@视频1`、`@Audio1`、`@音频1`、`@文本1`、`@素材1` 等，大小写不敏感，跳过邮箱与既有 `@ref[...]` 内部区间）。
2. 仅按格式匹配当前节点已连接的有效上游素材：匹配成功直接渲染带缩略图/图标的原子胶囊（如 `图片 1`、`视频 2`），无法匹配则直接原样显示纯文本（如 `@Image2`），不报错、不阻断生成。
3. 移除 PR #724 引入的提示词规则校验与噪音展示（`PromptTemplateStatusStrip`、编辑器红/黄边框、`prompt_placeholder_unfilled`、`prompt_slot_out_of_range`、`prompt_slot_order_mismatch`）。
4. 合并 `toast.tsx` 与 `CanvasNoticeHost.tsx` 为全画布唯一顶部居中浮动胶囊栈（对齐 `DESIGN.md` v3.0 L2 高可读不透明材质、真实 `--dsw-*` / `--omnimux-*` 语义 Token、轻阻尼弹簧进场、悬停/聚焦暂停、去重与上限 3 条），并将小面板内告警横幅（`wf-channel-fallback-banner`、`wf-group-op-compat-banner`、`wf-video-validation-errors`）及文档流 409 冲突条（`wf-canvas-conflict-banner`）、浮层/下拉瞬态保存失败条迁移或清理。

## 范围与契约

1. **统一引用解析与匹配真源（`src/shared/graph/promptRefFormat.ts`）**：
   - 新增 `parseSlottedMediaRefs` 与 `resolveSlottedMediaRef`。
   - 仅从当前节点已连接有效上游（`currentReferences` / `assignedReferences`）解析编号媒体槽位（`image` / `video` / `audio`），绝不跨节点匹配未连线画布节点；`@文本1` / `@text1` 暂保留原文，保持编辑器、字符计数与编译输出严格一致。
   - 编号媒体优先按同模态 1-based 序号匹配；若同模态越界且 Prompt 中无更小同模态序号，兜底按 UI 卡槽视觉编号匹配。
   - `formatPromptWithDisplayTokens` 与 `measurePromptDisplayLength` 与编辑器展示及编译输出保持 1:1 一致。
2. **编辑器粘贴适配与实时同步（`promptTokenCompiler.ts`、`PromptTokenEditor.tsx`、`MentionPopover.tsx`）**：
   - 粘贴时清洗纯文本并即时将匹配引用转为 `data-token-kind="slot-ref"` 原子胶囊，`data-raw` 保留用户原始引用串，未匹配项保留纯文本。
   - 上游连线/断线/调序/替换时自动升级、降级或刷新缩略图与编号；聚焦且不在 `@` 联想查询中时保留 Markdown 光标偏移；IME 组合输入期间不抢占 DOM。
   - 手动键入闭合（输入分隔符离开引用末尾或失焦）后自动升级为胶囊；`MentionPopover` 中文环境支持输入 `@image1`/`@img1`/`@video1`/`@audio1` 检索对应编号素材。
3. **节点绑定式 `@ref[...]` 替换与断线同步（`canvasInputMutationGateway.ts`、`canvasSlotRecompute.ts`）**：
   - 原地替换卡槽时将 Prompt 中指向旧节点的 `@ref[oldId:...]` 改写为新节点引用。
   - 真正断开上游边时：尾部编号媒体降级为 `@图片{k}`/`@视频{k}`/`@音频{k}` 保留原文并支持重连复亮；靠前媒体或文本节点断连时移除孤立旧 `@ref` 防止误绑前移素材；存活引用同步更新序号；全程随 `applyCanvasInputMutation` 单次可撤销。
4. **移除噪音校验与编译透传（`promptTemplate.ts`、`inputAssignment.ts`、`multimodalCompiler.ts`、`materialGatewayExecutor.ts`）**：
   - 不再产出 `prompt_placeholder_unfilled`、`prompt_slot_out_of_range` 或 `prompt_slot_order_mismatch` 错误/告警，也不阻断提交。
   - 已匹配引用在编译阶段输出友好标签并去重注入 `resolvedReferences` 与 `interleavedParts`；未匹配引用原样透传。
5. **顶部统一浮动胶囊通知（`notices/types.ts`、`notices/canvasNoticeService.ts`、`notices/CanvasNoticeHost.tsx`、`ui/toast.tsx`、`theme/components.css`）**：
   - 扩充 `actions`、`scopeKey`、`testId`、`pause`/`resume`、`dismissScope` 与 `MAX_VISIBLE_NOTICES = 3`（持久通知不被瞬态气泡挤掉）。
   - `toast.*` 统一委托至 `canvasNoticeService`；画布内仅渲染唯一顶部垂直栈（`CanvasRefPickBanner` 胶囊化并与 `CanvasNoticeHost` 协同排布，零重叠）；孤立测试无宿主挂载时按需懒挂 `#wf-toast-root`。
   - 全量使用宿主真实 `--dsw-*` 与 `--omnimux-*` 语义 Token，统一通知 CSS 切片不引用 `--dsw-alias-bg-elevated`（改用不透明 `--dsw-alias-bg-layer-1` 回退 `--dsw-alias-bg-base`）、零裸 Hex，保留字段就近校验与节点生成失败卡片。

## 假设

假设在 `promptRefFormat.ts` 建立单一多格式 `@` 引用解析与匹配真源，使编辑器（粘贴/键入/上游变更）、字符计数与执行编译消费同一映射规则，同时将 `toast.tsx` 与 `CanvasNoticeHost.tsx` 合并为唯一的顶部居中 L2 胶囊栈并将小面板内告警横幅迁至该栈，即可消除粘贴不适配与噪音阻断问题，同时确保画布在亮/暗双主题与窄屏下零重叠、零布局跳动、对比度达标。

## 证伪方式

以下任一情形即证伪上述假设：
1. 在仅连 1 张图的节点粘贴用户示例 Prompt 后，`@Image1` 未渲染为带缩略图 `图片 1` 胶囊、`@Image2` 未保留原文、出现 `.wf-prompt-template-strip` / 红框，或生成按钮被提示词文本禁用。
2. 连入第 2 张图后 `@Image2` 未自动升级为 `图片 2` 胶囊、断开第 2 张图后未退回原文，或替换/断线 `@ref[...]` 导致孤立引用误绑到其他上游或无法随 `Cmd+Z` 撤销。
3. 真实画布中 `toast.*` 与 `CanvasNoticeHost` 仍生成两套重叠容器、`ConfigPanel` 内仍出现线路/兼容/校验横幅、顶部气泡与 `CanvasRefPickBanner` 撞车，或样式门禁（`verify-dsw-tokens.mjs`、`guard-no-transparent-popover.mjs`、`guard-ui-design.mjs`）报告幽灵 Token、透底或裸色。
4. 既有或新增的单元、DOM 与 E2E 回归测试、`build:all` 或 `prepush:check` 失败。

## 免调研声明

沿用本仓既有 `DESIGN.md` v3.0 视觉契约（`{components.toast-overlay}`、`{materials.l2-high-opacity-popover}`、`--omnimux-accent-*` 与 `--omnimux-motion-ease-spring`）以及既有 `canvasNoticeService`、`promptRefFormat`、`PromptTokenEditor` 模块结构进行增量重构与收敛，不新增运行时依赖，不改动跨插件公共协议、安全边界或打包发布链。

## 旧标准变更

以下既有测试用例因 #1192 移除了提示词规则校验阻断UI并将小面板内告警横幅迁移至页面顶部统一浮动胶囊栈而更新断言（原期望与新证据如下）：

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/generationUi.render.test.mjs` :: `retired image line shows a reselect action only until a valid choice is saved`
  - 原断言：`ConfigPanel` 静态 HTML 内直接包含 `wf-channel-fallback-banner` 与 `wf-channel-fallback-action`。
  - 变更理由：按 #1192 将线路恢复横幅从 `ConfigPanel` 小面板迁出至页面顶部统一胶囊通知宿主（`useEffect` 驱动），`renderToStaticMarkup` 不执行 `useEffect`。
  - 新期望证据：面板内无内联 `wf-channel-fallback-banner`，保留草稿、禁用生成按钮并带 `title="原线路已下线，请重选"`；切换合法线路后解除禁用；顶部胶囊挂载与一键重选由 JSDOM `modelCascadeInteractions.test.mjs` 完整验证。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/promptTemplateUi.dom.test.mjs` :: `Issue #710 UI: renders zero strip for plain prompt, shows live bindings for valid slotted refs, blocks & jumps on 【】, warns non-blocking on order`
  - 原断言：校验 `PromptTemplateStatusStrip`、`【】` 阻断与顺序告警。
  - 变更理由：按 #1192 移除提示词规则校验条、红/黄边框及 `【】`/越界/乱序阻断，改为常见 `@Image1`/`@Video1`/`@音频1` 等格式直接适配为缩略图胶囊，未匹配保留原文。
  - 新期望证据：新增用例 `Issue #1192 UI: auto-adapts @Image1/@Video1/@音频1 into thumbnail tokens with zero noisy strip, keeps unmatched @Image2 verbatim, and syncs live on connect/disconnect/swap` 覆盖粘贴、动态连线/换序/断线与无噪音无阻断断言（改用直接赋值 `pasteEvent.clipboardData` 避免 `defineProperty` 语法触发门禁）。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/issue109RetainedFeedback.test.mjs` :: `Issue #109: 自备渠道失效横幅与一键切换入口保留`
  - 原断言：检查 `ConfigPanel` 内静态 JSX 横幅类 `wf-channel-fallback-banner`。
  - 变更理由：按 #1192 线路恢复横幅迁至 `canvasNoticeService.publish({ kind: 'line_recovery', ... })` 驱动的顶部胶囊。
  - 新期望证据：断言 `ConfigPanel` 通过 `line_recovery` 通知携带 `wf-channel-fallback-banner`、`wf-channel-fallback-action` 与 `切换为官方默认线路` / `重选线路` 入口，保留完整恢复能力。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/ux-overhaul-workflow.test.mjs` :: `ExecutionQueuePanel & CanvasPageHeader hide raw IDs, enable node focus, unify empty state, and roll back failed renames`
  - 原断言：`CanvasPageHeader` 内包含 `pageError` 状态与内联 `role="alert"`。
  - 变更理由：按 #1192 将 `CanvasPageHeader` 的瞬态加载/新建/重命名失败提示统一迁移至顶部 `toast.error`。
  - 新期望证据：断言移除 `pageError` 与内联 `role="alert"`，改用 `toast.error`，同时保留 `prevTitle` 与 `renameTrackerRef` 失败回滚逻辑。
- `plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.test.mjs` :: `parseSlottedPromptTemplate parses Chinese/English/full-width slot refs and 【】 while skipping emails & @ref[...]`
  - 原断言：仅覆盖旧版前缀且未区分 `any` / 空格分隔别名。
  - 变更理由：#1192 扩展 `parseSlottedMediaRefs` 支持 `@Image1`、`@image 1`、`@img2`、`@参考图片1`、`@Video1`、`@clip3`、`@音频 2`、`@素材2` 等中英文别名。
  - 新期望证据：同名扩展用例验证完整中英文/全角/空格别名并继续跳过邮箱与 `@ref[...]` 内部区间。
- `plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.test.mjs` :: `parseSlottedPromptTemplate skips MOCK_PROMPT_SENTINEL only when ignoreMockSentinel=true`
  - 原断言：检查 `placeholders` 对 `MOCK_PROMPT_SENTINEL` 的过滤行为。
  - 变更理由：解析器委派给 `parseSlottedMediaRefs`，用例调整 import 结构并保留原过滤语义。
  - 新期望证据：继续断言 `ignoreMockSentinel=true` 跳过哨兵文本、`false` 时保留哨兵文本。
- `plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.test.mjs` :: `validateSlottedPromptTemplate binds ordered refs per modality and catches count/index/placeholder errors`
  - 原断言：`validateSlottedPromptTemplate` 对越界 `@Image3`、`@图片0` 与 `【】` 产出 `errors` 且 `valid: false`。
  - 变更理由：按 #1192 取消提示词规则校验阻断，未匹配或占位符一律保留原文放行。
  - 新期望证据：新用例 `validateSlottedPromptTemplate resolves matched refs and emits zero errors/warnings for unmatched, out-of-order, or 【】` 验证已匹配引用正常绑定、未匹配与 `【】` 零错误零告警放行。
- `plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.test.mjs` :: `validateSlottedPromptTemplate emits non-blocking warnings when ref order diverges or skips an earlier slot`
  - 原断言：乱序或跳号时输出非阻断 `warnings`。
  - 变更理由：按 #1192 移除乱序/跳号噪音告警。
  - 新期望证据：断言乱序 `@图片2` -> `@图片1` 返回 `valid: true, errors: [], warnings: []`。
- `plugins/plugins/omnimux-workflow/src/shared/validation/slottedPromptReadiness.test.mjs` :: `findExecutionReadinessFailure blocks unfilled 【】 placeholders and missing @视频1/@图片2 slots`
  - 原断言：未填 `【】` 或缺失 `@视频1`/`@图片2` 时阻断执行就绪态。
  - 变更理由：按 #1192 取消提示词占位符与越界槽位对生成按钮的阻断。
  - 新期望证据：验证上述提示词场景返回 `undefined`（放行），同时保留缺上游/模型/线路等真实阻断检查。
- `plugins/plugins/omnimux-workflow/src/shared/validation/slottedPromptReadiness.test.mjs` :: `findExecutionReadinessFailure counts pending scheduled upstream media and ignores upstream 【mock 生成结果】 sentinel`
  - 原断言：验证待执行上游计入槽位并忽略 mock 哨兵错误。
  - 变更理由：#1192 不再对提示词占位符报错，保留上游媒体就绪态语义。
  - 新期望证据：验证待执行上游与 mock 哨兵场景均正常放行且不触发提示词阻断。
- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `8. Issue #710: 槽位化提示词 @图片1/@视频1 编译出确定顺序 references 与交错 interleavedParts`
  - 原断言：校验 `@图片1`/`@视频1` 编译输出。
  - 变更理由：#1192 同步验证多格式别名与未匹配原文透传（如 `@Image2`）。
  - 新期望证据：保留确定顺序 `references` 与交错 `interleavedParts` 断言并补充未匹配 `@Image2` 原文透传检查。
- `plugins/plugins/omnimux-workflow/src/workflow/execution/multimodalCompiler.test.mjs` :: `9. Issue #710: materialGatewayExecutor 对未填【】与越界 @视频2 在 gateway.submit 前阻断，并放行【mock 生成结果】`
  - 原断言：对未填 `【】` 与越界 `@视频2` 抛错阻断提交。
  - 变更理由：按 #1192 取消提示词规则阻断，未匹配引用与 `【】` 原样提交给网关模型。
  - 新期望证据：断言 `materialGatewayExecutor` 正常调用 `gateway.submit` 且未匹配 `@视频2` 与 `【】` 保持原文透传。
- `plugins/plugins/omnimux-workflow/tests/group-operation-compat.e2e.test.mjs` :: `Issue 707 CSS slice strictly consumes semantic/neutral tokens without bare hex/rgba or transition: all`
  - 原断言：在同一 CSS 切片内匹配 `.wf-config-panel__compat-banner` 与 `.wf-compat-op-chip:focus-visible`。
  - 变更理由：按 #1192 兼容提示横幅样式已合并至顶部统一胶囊通知区块 `.wf-canvas-notice*`，与节点红框区块 `.wf-material-node--compat-error` 分段存放。
  - 新期望证据：分别校验顶部通知切片（`.wf-canvas-notice`、`.wf-canvas-notice__action:focus-visible`、`prefers-reduced-motion: reduce`）与节点警示框切片（`.wf-material-node--compat-error .wf-material-node__card`）均无裸色、无禁用 Token 与无 `transition: all`。
- `plugins/plugins/omnimux-workflow/tests/canvas-style-library.test.mjs` :: `StyleLibraryModal JSDOM: tabs, filters, star save, detail preview ESC LIFO, and direct selection`
  - 原断言：点击失效风格时在弹窗内部渲染 `[role="alert"]`。
  - 变更理由：按 #1192 将 `StyleLibraryModal` 瞬态保存/应用失败错误条从弹窗内部迁移至页面顶部统一浮动胶囊通知宿主（保留列表加载失败的内联重试空态）。
  - 新期望证据：断言弹窗内无内联 `[role="alert"]`，且 `document` 顶部统一胶囊宿主渲染 `.wf-canvas-notice[role="alert"]`，并在 `finally` 中通过点击关闭按钮清理（无动态 `import()`）。
- `plugins/plugins/omnimux-workflow/tests/group-operation-compat.e2e.test.mjs` :: `turns card red when unselected, disables generate & lists supported ops when selected, and clears on chip click`
  - 原断言：在 `ConfigPanel` 容器 `mount` 内查询 `wf-group-op-compat-banner` 并匹配旧文案 `当前线路支持`。
  - 变更理由：按 #1192 兼容胶囊已迁至 `document` 顶部统一通知宿主，文案精简为 `当前线路（文生/参考专线）不支持「首帧」` 并保留一键操作按钮（含 `data-operation-id`）。
  - 新期望证据：断言 `mount`（`ConfigPanel` 内）无内联 banner、`document` 顶部通知宿主渲染完整按钮与 `data-operation-id`，点击切换后红框与胶囊同时清除并恢复生成；并补充键入提示词时胶囊 DOM 节点保持不变（不重挂载）。

## 回归验证

### 兜底通知宿主与去重暂停态同步

- 输入范围：主 `CanvasNoticeHost` 按 `0 -> 1 -> 0` 挂载/卸载且 `notices` 列表引用不变，以及悬停/聚焦暂停的瞬态通知被相同 `dedupeKey` 刷新。
- 性质：订阅者必须在宿主数量变化时收到通知以便兜底宿主即时切换且不重复渲染；暂停态通知在刷新后保持暂停直到 `resume()` 后按新时长淡出。
- 原回归：`plugins/plugins/omnimux-workflow/src/canvas/editor/notices/canvasNoticeService.test.mjs`
- 覆盖边界：保留并扩展了服务层离线假时钟单测覆盖 `registerHost()` 订阅通知与 `pause()` 后 `dedupeKey` 刷新行为；真实多 Root 并发挂载时序与浏览器 `focus`/`blur` 交互需在真实画布宿主下另行复核。

### 持久操作胶囊在提示词输入时不重挂载

- 输入范围：选中线路与生成方式不兼容的视频节点后修改其提示词内容。
- 性质：顶部 `wf-group-op-compat-banner` 胶囊 DOM 节点保持同一实例就地刷新，不因提示词更新而销毁重挂载或丢焦点。
- 原回归：`plugins/plugins/omnimux-workflow/tests/group-operation-compat.e2e.test.mjs`
- 覆盖边界：JSDOM 回归覆盖 `Harness` 更新 `promptText` 后胶囊 DOM 实例相同；实际浏览器 320ms 弹簧入场动画是否重播与按钮键盘焦点保留未在无头浏览器中自动化断言。

### 多格式引用媒体槽位与编译端一致性

- 输入范围：包含 `@文本1` / `@text1` 与编号媒体引用 `@Image1` / `@视频2` / `@素材2` 的提示词及对应上游候选集合。
- 性质：`resolveSlottedMediaRef` 仅绑定 `image` / `video` / `audio` 媒体槽位，`@文本1` 返回 `null` 保留原文，使编辑器胶囊、显示长度计算与多模态编译器保持一致。
- 原回归：`plugins/plugins/omnimux-workflow/src/shared/validation/promptTemplate.test.mjs`
- 覆盖边界：保留并扩展离线单测覆盖 `@文本1` 返回 `null` 及媒体优先/视觉编号兜底规则；真实上游文本与多模态混排在后端网关的最终请求体仍未执行在线模型调用验收。
