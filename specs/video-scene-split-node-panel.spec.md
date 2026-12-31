# video-scene-split-node-panel

将视频节点「按镜头自动拆段」（`video-scene-split`）从旧居中弹窗 `VideoSceneSplitModal` 迁移到范式 A 下游配置草稿节点（`video_scene_split_draft`）+ 底部配置面板 `VideoSceneSplitConfigPanel`，点击确认后在单次画布事务中原子移除草稿节点并扇出所选数量的独立 `video_scene_split` 视频节点。

## 目标与范围

1. 拆分配置草稿节点采用独立来源标识 `video_scene_split_draft`，避免已完成的单个切分视频节点（`video_scene_split`）在选中时误展开批量检测面板。
2. `VideoSceneSplitConfigPanel` 挂载后自动触发 `detectVideoScenes`（支持 `AbortController` 取消、拒绝远端视频路径、工作区变更守卫、灵敏度/最短时长重检、相邻镜头合并保留未勾选态、音频保留开关及中英文错误本地化）。
3. 提交执行时先同步写入最新勾选片段与参数，再原子移除草稿节点并扇出 N 个 `video_scene_split` 视频节点（含 `__workspaceId` 与 `{ undoStep: true }`）。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `VideoSceneSplitModal`
  旧弹窗已按范式 A 迁移退役，测试已替换为 `VideoSceneSplitConfigPanel.test.mjs` 与 `planVideoSceneSplitDownstream.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `auto-detects shots, merges adjacent shot, toggles keepAudio, re-detects on sensitivity change, and submits`
  原断言验证弹窗交互；现迁移至 `VideoSceneSplitConfigPanel.test.mjs` 验证底栏面板内自动检测、灵敏度重检、合并保留、开关切换与提交。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `shows localized English over-20-clips error, guards backdrop drag-out, and restores focus`
  原遮罩拖拽与焦点恢复仅适用于模态弹窗；超 20 段本地化错误校验已迁移至 `VideoSceneSplitConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `preserves unchecked selection across merge and rejects remote videoPath locally`
  原契约已完整迁移至 `VideoSceneSplitConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `aborts stale detection responses, closes on workspace switch, triggers detect when workspace resolves, and localizes server errors in English`
  原弹窗自动关闭不适用于底栏面板；取消请求与英文错误码本地化已迁移至 `VideoSceneSplitConfigPanel.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoSceneSplitModal.test.mjs` :: `uses light-mode safe segmented control tokens without bare hex/rgba and symmetrical zh/en i18n`
  原断言匹配弹窗 CSS 分节；现迁移至 `VideoSceneSplitConfigPanel.test.mjs` 校验底栏面板 CSS 与中英文对称文案。

## 验收口径

- `VideoSceneSplitConfigPanel.test.mjs`、`planVideoSceneSplitDownstream.test.mjs` 及画布回归套件全绿，`prepush:check` 通过。
- 暗色检测列表态、暗色报错态、亮色默认态、390px 窄屏四态真实浏览器截图目检通过。
