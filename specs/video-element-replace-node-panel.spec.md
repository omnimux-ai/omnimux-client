# 元素替换与动作迁移改为新建待生成视频节点与底部配置面板

## 变更目标

将视频节点「元素替换与动作迁移」由源节点锚定弹窗（`VideoElementReplaceModal`）迁移为 Paradigm A：点击工具栏按钮后创建下游待生成视频草稿节点（`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_element_replace'`），并在该节点下方 `ConfigPanelShell` 内渲染 `VideoElementReplaceConfigPanel` 完成双模式切换、画布参考图动态连边、模板/指令编辑与提交生成。

## 兼容与保留边界

- 保留 `planVideoElementReplaceNode` 既有契约不变；新增 `planVideoElementReplaceDraft` 与 `syncReferenceImageEdges`。
- 切换模式时若目标模式无可用 live 模型，显式清除 `model` / `operation` / `routing` 并禁用提交按钮，禁止静默沿用旧模型。
- 保留 `computeAnchorCardPosition`、连线杆对齐与 `videoTools.css` DESIGN.md 守卫用例不变。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCards.test.mjs` :: `VideoElementReplaceModal anchors beside node, removes header model badge, enforces maxRefs across tabs, and keeps unavailable notice`
  - 原断言：挂载 `VideoElementReplaceModal` 弹窗并校验侧边锚定翻转、参考图上限裁剪、模板填入及无模型提示。
  - 必须改的理由：`VideoElementReplaceModal.tsx` 已随 Paradigm A 迁移退役删除，配置入口迁至新建待生成视频节点下方 `VideoElementReplaceConfigPanel`。
  - 新期望证据：新增 `VideoElementReplaceConfigPanel.test.mjs` 覆盖双模式切换与 `origin`/参数同步、参考图动态增删上限裁剪、不可用模型显式清空参数并禁用提交、快捷模板与 `onGenerate` 提交、`planVideoElementReplaceDraft` 及旧弹窗退役检查，并通过真浏览器双主题与 `390px` 窄屏验收。
- `plugins/plugins/omnimux-workflow/tests/VideoInlineConfigCardsPolish.test.mjs` :: `VideoElementReplaceModal preserves DOM node instance and textarea focus when crossing the 640px breakpoint`
  - 原断言：验证 `VideoElementReplaceModal` 跨 640px 断点锚定与居中切换时不卸载 DOM 节点且保持焦点。
  - 必须改的理由：`VideoElementReplaceModal.tsx` 已退役删除，不再存在跨断点锚定弹窗切换逻辑。
  - 新期望证据：`VideoElementReplaceConfigPanel` 固定挂载于节点下方 `ConfigPanelShell` 内，无断点卸载问题，并已由 `VideoElementReplaceConfigPanel.test.mjs` 与 `ego-browser` 真浏览器验收验证。
