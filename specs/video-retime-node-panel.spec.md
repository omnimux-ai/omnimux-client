# video-retime-node-panel

将视频节点「变速慢放」（`video-retime`）从旧居中弹窗 `VideoRetimeModal` 迁移到范式 A 下游视频草稿节点 + 底部配置面板 `VideoRetimeConfigPanel`（经 `originPanelRegistry` 注册），与 `video_depth` 等本地派生视频工具保持一致交互。

## 目标与范围

1. 点击视频节点工具栏「变速慢放」后，在源节点右侧新建 `nodeKind: 'import'`、`origin: 'video_retime'`、`status: 'empty'`、`executionStatus: 'idle'` 的草稿视频节点并自动连线选中。
2. 底部 `ConfigPanelShell` 渲染 `VideoRetimeConfigPanel`，直接读写草稿节点 `retimeDraft`、`retimeManualMode`，支持倍速预设、滑块与数字框、帧处理方式自动推荐与手动覆盖、音频保留开关、实时预计时长与越界校验。
3. 提交执行原地更新该草稿节点为运行态，并读取实时 store 最新参数校验通过后再调用本地 `retime-video` 路由。
4. 保留 `videoTools.css` 中共享的 `.wf-video-upscale-source*` 样式区块，避免影响 `VideoUpscaleConfigPanel.test.mjs`。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoRetimeModal.test.mjs` :: `VideoRetimeModal`
  旧弹窗组件已按范式 A 迁移退役，套件已替换为 `VideoRetimeConfigPanel.test.mjs` 与 `planVideoRetimeDownstream.test.mjs`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoRetimeModal.test.mjs` :: `switches mode automatically on preset change, honors manual override, and submits draft`
  原断言验证弹窗内预设切换与提交；现迁移至 `VideoRetimeConfigPanel.test.mjs` 验证底栏面板内倍速预设、自动推荐与手动覆盖、`keepAudio` 开关与 `onRun` 提交。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoRetimeModal.test.mjs` :: `disables submit when projected duration exceeds 600s and closes on Escape`
  原弹窗 Escape 关闭已不适用（底栏随选中节点出现/收起），超 600s 与空输入/1x 校验现由 `VideoRetimeConfigPanel.test.mjs` 覆盖。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/VideoTools/VideoRetimeModal.test.mjs` :: `videoTools.css retime section uses opaque border-box styling and real accent tokens`
  原断言匹配弹窗 CSS 分节；现迁移至 `VideoRetimeConfigPanel.test.mjs` 校验底栏面板 CSS 分节与无裸色/无中点/保留共享 `.wf-video-upscale-source` 规则。

## 验收口径

- `VideoRetimeConfigPanel.test.mjs`、`planVideoRetimeDownstream.test.mjs`、`VideoUpscaleConfigPanel.test.mjs` 及工作流画布回归测试全部通过。
- 暗色默认、暗色越界校验态、亮色默认、390px 窄屏四态真实浏览器截图目检通过，无裸色、无中点、无原生 `<select>`。
