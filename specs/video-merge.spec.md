# 多选视频本地一键拼接（`video-merge`）规范

## 目标与边界

在无限画布多选 2 个及以上就绪本地视频节点时，在多选浮动胶囊工具栏提供中性「拼接视频」入口，并弹出精简排序弹窗，调用本地 `omnimux-video` 的 `video_merge` 能力把多段视频按序拼接为新的独立下游视频节点。

- 不修改 `plugins/plugins/omnimux-video/src/index.js`（保持视频插件工具描述文本与上下文预算不变）。
- 仅在 `plugins/plugins/omnimux-video/src/engine/capabilities/merge.js` 以向后兼容方式扩展可选 `mode?: 'copy' | 'auto' | 'normalize'`（默认保持 `'copy'`，不影响任何既有调用方与测试）。
- 仅处理工作区、项目绑定目录或插件媒体目录内的本地视频文件；拒绝远程协议、协议相对路径、目录穿越、虚拟媒体 `?path=` 走私与逃逸符号链接。
- 不修改任何源视频节点，始终新建独立下游导入视频节点并从各源视频节点建立非执行血缘连线；支持失败原位重试和刷新后失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且包含 `media_metadata` 与 `video_merge` 能力。
2. 当视频规格（编码、宽高、像素格式、帧率及可选音轨参数）一致时，FFmpeg concat demuxer 无损直拼（`-c copy`）可在毫秒级完成且不损失画质。
3. 当分辨率、帧率或音轨存在差异时，单一 FFmpeg `filter_complex` 统一缩放补黑边、固定帧率并对齐音频（静音片段用 `anullsrc` 补齐）可稳定输出可播 MP4，同时「仅无损直拼」模式会严格拒绝异构输入并返回 422 提示用户切换为「自动兼容」。

## 证伪方式

- 在 `omnimux-video/src/engine/capabilities.test.js` 中验证默认 `mode='copy'` 行为不变、`mode='auto'` 规格一致走直拼、分辨率/帧率/音轨不一致转入统一转码且静音片段插入 `anullsrc`、`mode='normalize'` 强制重编码、`keepAudio: false` 输出 `-an`。
- 在 `videoMergeContract.test.mjs` 中验证 2 至 20 段范围校验、自动兼容 600 秒与仅无损直拼 3600 秒时长上限预检。
- 在 `videoMerge.test.mjs` 中验证跨来源写请求返回 403、远程链接/协议相对路径/目录穿越/虚拟媒体 `?path=` 走私/逃逸符号链接返回 400、超限阻断不触发 `video_merge`、`video-incompatible-streams` 映射为 422、异常错误码安全兜底及临时目录清理。
- 在 `tests/e2e/video-merge.e2e.test.mjs` 中使用真实 FFmpeg 验证同构直拼、异构（不同分辨率 + 一段静音）自动兼容转码、异构在直拼模式返回 422，以及 `keepAudio: false` 无音轨输出。
- 在 `planMultiSelectActions.test.mjs`、`planVideoMergeDownstream.test.mjs`、`FloatingSelectionToolbar.test.mjs` 与 `VideoMergeModal.test.mjs` 中验证多选过滤排序、共同父分组继承、非重叠槽位规划、无中点文案与弹窗交互。

## 调研依据

级别：`L2-Light`（模块内增量交互与既有能力扩展，复用仓内已验证方案）。

- 复用 `plugins/plugins/omnimux-video/src/engine/capabilities/merge.js` 既有 concat demuxer 无损直拼实现，参照同目录 `export.js` 与 `drive-prep.js` 的统一画布 `scale` + `pad` + `setsar=1` + `concat` 滤镜写法补齐异构自动兼容模式。
- 复用 `FloatingSelectionToolbar`（中性胶囊按钮）、`videoToolDownstreamPlanner`、`VIDEO_LINEAGE_ORIGINS`、`DERIVED_TASK_ORIGINS`、`resolveStrictLocalVideoPath` 与 `useVideoRetimeAction` 的安全路径/重试/失联自愈架构。
- 未引入新外部依赖、云端付费接口或重度 GPU 模型。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 22 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `22`。
  - 修改理由：本 PR 新增多选视频派生操作 `video-merge`（`origin: 'video_merge'`），注册表数量按设计从 `22` 增至 `23`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 23 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
- `VIDEO_LINEAGE_ORIGINS` 与 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 新增 `'video_merge': 'video'`。
