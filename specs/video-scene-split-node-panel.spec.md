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

## 回归验证

### 草稿卸载后回填丢失

- 输入范围：拆分请求飞行期间草稿节点卸载并清空局部工作区引用，画布级实时工作区保持不变或切换为另一工作区。
- 性质：工作区未变时仍应完成扇出视频片段的回填结算；工作区已切换时应丢弃陈旧回填与错误提示。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useVideoSceneSplitAction.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/hooks/useVideoSceneSplitAction.test.mjs`，回填被错误丢弃导致 `mutations.length` 断言失败（实际 `1 !== 2`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0（1/1 pass）。

### 缺失源节点悬空连线

- 输入范围：拆分创建模式下传入的源视频节点编号已不存在于当前画布节点列表。
- 性质：计划器不应为已删除的源节点生成悬空血缘连线。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoSceneSplitDownstream.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoSceneSplitDownstream.test.mjs`，`planVideoSceneSplitProvisioning omits dangling lineage edges when source node is missing in create mode` 断言失败（实际 `1 !== 0`）。
- 恢复后通过：同一命令和输入全部通过，退出码为 0（4/4 pass）。
