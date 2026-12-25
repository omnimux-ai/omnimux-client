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
   - 仅从当前节点已连接有效上游（`currentReferences` / `assignedReferences`）解析匹配，绝不跨节点匹配未连线画布节点。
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
   - 全量使用宿主真实 `--dsw-*` 与 `--omnimux-*` 语义 Token，零幽灵 Token（移除 `--dsw-alias-bg-elevated`）、零裸 Hex，保留字段就近校验与节点生成失败卡片。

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
