# video-merge-node-panel

将多选工具「拼接视频」（`video-merge`）从旧居中弹窗 `VideoMergeModal` 迁移到范式 A 多源下游 `video_merge` 草稿节点 + 底部配置面板 `VideoMergeConfigPanel`。

## 目标与范围

1. 多选悬浮栏点击「拼接视频」后直接创建一个 `nodeKind: 'import'`、`status: 'empty'`、`executionStatus: 'idle'`、`origin: 'video_merge'` 的下游视频节点并连入全部源视频边（含 `__workspaceId`、`{ undoStep: true }`）。
2. `VideoMergeConfigPanel` 支持片段排序、移除片段（最少保留 2 段并同步移除对应入边）、拼接模式（自动兼容/无损直拼）、音频保留开关、实时预计总时长与越界校验。
3. 提交执行从 live store 读取最新排序与参数，校验总时长上限并重算节点标题，校验通过后再调用本地拼接路由。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoMergeModal.test.mjs` :: `VideoMergeModal`
  旧弹窗已按范式 A 迁移退役，套件替换为 `VideoMergeConfigPanel.test.mjs` 与 `planVideoMergeDownstream.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoMergeModal.test.mjs` :: `reorders clips, enforces min-2 removal, switches mode & keepAudio, and submits updated payload`
  原断言验证弹窗交互；现迁移至 `VideoMergeConfigPanel.test.mjs` 并额外覆盖移除片段时同步解除对应连线边。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoMergeModal.test.mjs` :: `blocks auto-mode over-limit duration in English locale with localized alert and guards backdrop drag-out`
  原遮罩拖拽守卫仅适用于模态弹窗；英文超限告警已迁移至 `VideoMergeConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoMergeModal.test.mjs` :: `uses distinct track/active tokens in light mode without bare hex or rgba, and symmetrical zh/en i18n`
  原断言匹配弹窗 CSS 分节；现迁移至 `VideoMergeConfigPanel.test.mjs` 校验底栏面板 CSS（含主按钮悬停令牌）与中英文对称文案。

## 验收口径

- `VideoMergeConfigPanel.test.mjs`、`planVideoMergeDownstream.test.mjs`、`useVideoMergeAction.test.mjs` 及画布回归套件全绿，`prepush:check` 通过。
- 暗色默认、暗色超限/悬停态、亮色默认、390px 窄屏四态真实浏览器截图目检通过。

## 回归验证

### 多段拼接静默丢弃异常源片段

- 输入范围：包含 3 段源视频的拼接草稿节点，中间实时源节点处于离线、远端链接或缺失 `data` 字段状态。
- 性质：提交拼接时应显式报错拦截，不得静默跳过异常源节点、不得改写草稿为剩余 2 段并留下悬空入边。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useVideoMergeAction.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useVideoMergeAction.test.mjs`，断言 `must not silently merge remaining 2 clips` 失败（实际 `1 !== 0`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0（1/1 pass）。
