# 提示词反推改为新建待反推文本节点与底部配置面板

## 变更目标

将视频节点「提示词反推」工具（`video_reverse_prompt`）由源节点锚定弹窗（`VideoReversePromptModal`）迁移为 Paradigm A：点击工具栏按钮后创建下游待反推文本草稿节点（`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_reverse_prompt'`），并在该节点正下方 `ConfigPanelShell` 内渲染 `VideoReversePromptConfigPanel` 完成身份处理模式（`character_lock` / `describe_anonymous` / `structure_only`）与商品替换文案配置并触发运行。

## 兼容与保留边界

- 保留 `planVideoReversePromptProvisioning`、`planVideoReversePromptSettlement` 与既有失败重试、失联自愈行为不变。
- 新增纯函数 `planVideoReversePromptDraft` 与 `spawnReversePromptDraft` 生成待反推文本草稿节点与溯源连线。
- 保留共享 `.wf-video-anchor-*` 与 `.wf-video-intro-input` 样式供其他弹窗复用。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/VideoToolsAdvancedOptions.test.mjs` :: `VideoDepthModal, VideoReversePromptModal, and VideoSubtitleRemoveBar interactive flows`
  - 原断言：挂载 `VideoReversePromptModal` 弹窗并断言选择 `[data-reverse-identity-mode="describe_anonymous"]`、输入商品替换文本并点击 `[data-reverse-confirm="true"]` 后触发 `onConfirm({ identityMode: 'describe_anonymous', productOrPropSwap: '银色防晒喷雾' })`。
  - 必须改的理由：`VideoReversePromptModal.tsx` 已随 Paradigm A 迁移退役删除，交互入口迁至新建待反推文本节点底部的 `VideoReversePromptConfigPanel`；原弹窗组件已不存在，断言必须同步切换到新面板的受控状态与提交契约。
  - 新期望证据：`VideoToolsAdvancedOptions.test.mjs` 改为挂载 `VideoReversePromptConfigPanel` 受控宿主，断言 `data-reverse-identity-mode="describe_anonymous"` 更新提示文本并写回 `reversePromptIdentityMode`、输入 `data-reverse-product-swap` 写回 `reversePromptProductSwap`、点击 `data-reverse-confirm="true"` 调用 `onRun` 一次；另新增 `VideoReversePromptConfigPanel.test.mjs` 覆盖忙碌禁用、草稿节点规划与旧弹窗退役检查，并通过真浏览器双主题与 `390px` 窄屏验收。
