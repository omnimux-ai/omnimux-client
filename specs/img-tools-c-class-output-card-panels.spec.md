# 高清放大、智能抠图与对口型改为输出卡片专属配置面板

## 假设

图片工具栏中的「高清放大」「智能抠图」「对口型」此前仍经 `ImageToolsOverlayHost` 弹出居中遮罩对话框，提交后才创建下游节点。本 PR 按 #1602 第 6 步改为 C 类交互：点击工具立即在右侧创建并选中对应输出类型的未提交下游卡片（`image_hd_upscale` 图片卡、`image_remove_background` 透明棋盘格图片卡、`video_lip_sync` 视频卡），由 `originPanelRegistry` 在新卡正下方渲染无多余弹窗的专属配置面板（宽 `420px`、`420px`、`480px`）。`ImageToolsOverlayHost` 仅保留 `CustomizeToolbarModal` 与 `ImageLightboxModal`，移除已无引用方的 `ImageUpscaleModal` 与 `ImageCutoutModal`（保留画布其他入口仍在使用的 `VideoLipSyncModal`）。

## 证伪方式

1. `specialPanels.test.mjs` 验证 `resolveConfigPanelShellWidth` 返回 `420` / `420` / `480`，三个规划器兼容 `model: null` 且不捏造模型 ID，`ImageUpscaleConfigPanel` 无提示词输入框并覆盖不可用/过期模型/默认参数补齐与提交，`ImageCutoutConfigPanel` 渲染透明 PNG 棋盘格徽标并同步 `cutoutSubjectHint` 与 `prompt`，`LipSyncConfigPanel` 展示 `[1]` 图片槽与输出视频徽标、选择音频节点后原子连线并写入 `slotBindings` 与 `sourceAudioNodeId`、未绑定音频时禁用生成。
2. `imageToolbarFoundation.test.mjs` 验证 `ImageToolsOverlayHost` 相关门户清单收缩为 `CustomizeToolbarModal.tsx` 与 `ImageLightboxModal.tsx`。
3. `originPanelRegistry.test.mjs`、`inlineCarrier.test.mjs`、`VideoLipSyncModal.test.mjs`、`group-operation-compat.e2e.test.mjs`、`verify-anti-slop.test.mjs`、`typecheck`、`omnimux-workflow` build、`verify:dsw-tokens` 与 `prepush:check` 全绿；`guard:popover` 改动文件零违规。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 6 步，沿用仓内已有的 `originPanelRegistry` / `ConfigPanelShell` 派发架构及 PRDs `15-hd-upscale`、`16-remove-background`、`20-lip-sync`，不新增外部依赖，不改变后端或网关协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs` :: `remaining unmigrated image-tool modal overlays portal to document.body with wf-canvas-root token scope`
  - 原断言：校验清单含 `CustomizeToolbarModal.tsx`、`ImageLightboxModal.tsx`、`ImageUpscaleModal.tsx`、`ImageCutoutModal.tsx`。
  - 变更理由：高清放大与智能抠图已迁移至输出卡片下方 `ConfigPanel` 专属面板并删除旧模态组件，不再使用 `getImageToolOverlayPortalRoot()`。
  - 新期望证据：清单收缩为 `CustomizeToolbarModal.tsx` 与 `ImageLightboxModal.tsx`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageUpscaleModal.test.mjs` :: `ImageUpscaleModal handles late hydration, multi-model switch default restoration, and preserves explicit default format`
  - 原断言：校验已移除的 `ImageUpscaleModal` 弹窗生命周期、迟到水合、多模型切换默认参数与默认格式保留。
  - 变更理由：`ImageUpscaleModal.tsx` 无任何剩余引用并已删除，对应能力由输出卡片专属面板 `ImageUpscaleConfigPanel.tsx` 承载。
  - 新期望证据：由 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/specialPanels.test.mjs` 覆盖不可用态、过期模型拦截、迟到水合默认参数补齐、分辨率切换与生成回调。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageCutoutModal.test.mjs` :: `ImageCutoutModal handles unavailable state, late catalog hydration, model switch defaults, Escape dismiss, and focus restore`
  - 原断言：校验已移除的 `ImageCutoutModal` 弹窗生命周期、不可用态、模型切换、Escape 关闭与焦点恢复。
  - 变更理由：`ImageCutoutModal.tsx` 无任何剩余引用并已删除，对应能力由输出卡片专属面板 `ImageCutoutConfigPanel.tsx` 承载。
  - 新期望证据：由 `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/specialPanels.test.mjs` 覆盖透明 PNG 徽标、不可用态、主体提示同步 `cutoutSubjectHint` 与 `prompt` 以及生成回调。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageCutoutModal.test.mjs` :: `image-tools.css enforces box-sizing: border-box on .wf-imgtool-cutout-input`
  - 原断言：位于已删除的 `ImageCutoutModal.test.mjs` 内，检查 `.wf-imgtool-cutout-input` 包含 `box-sizing: border-box;`。
  - 变更理由：旧弹窗测试文件随组件一并删除，该 CSS 盒模型约束已迁移保留至新面板测试文件。
  - 新期望证据：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/specialPanels.test.mjs` 新增同名 CSS 约束断言，继续检查 `.wf-imgtool-cutout-input` 声明 `box-sizing: border-box;`。
