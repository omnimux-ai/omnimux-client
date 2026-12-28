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

- 在 `omnimux-video/src/engine/capabilities/merge.test.js` 中验证默认 `mode='copy'` 行为不变、`mode='auto'` 规格一致走直拼、分辨率/帧率/音轨不一致转入统一转码且静音片段插入 `anullsrc`、`mode='normalize'` 强制重编码、`keepAudio: false` 输出 `-an`。
- 在 `videoMergeContract.test.mjs` 中验证 2 至 20 段范围校验、自动兼容 600 秒与仅无损直拼 3600 秒时长上限预检。
- 在 `videoMerge.test.mjs` 中验证跨来源写请求返回 403、远程链接/协议相对路径/目录穿越/虚拟媒体 `?path=` 走私/逃逸符号链接返回 400、超限阻断不触发 `video_merge`、`video-incompatible-streams` 映射为 422、异常错误码安全兜底及临时目录清理。
- 在 `tests/e2e/video-merge.e2e.test.mjs` 中使用真实 FFmpeg 验证同构直拼、异构（不同分辨率 + 一段静音）自动兼容转码、异构在直拼模式返回 422，以及 `keepAudio: false` 无音轨输出。
- 在 `planMultiSelectActions.test.mjs`、`planVideoMergeDownstream.test.mjs`、`FloatingSelectionToolbar.test.mjs` 与 `VideoMergeModal.test.mjs` 中验证多选过滤排序、共同父分组继承、非重叠槽位规划、无中点文案与弹窗交互。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不修改 `plugins/plugins/omnimux-video/src/index.js` 对外工具定义的前提下，为无限画布多选视频节点增加本地一键拼接路由与向后兼容的 `auto`/`normalize` 拼接模式；保证同构直拼无损、异构（分辨率/帧率/静音轨）自动兼容转码且总时长超限可拦截。

### 对标 1：FFmpeg concat demuxer 与 concat filter

- 来源：FFmpeg 官方文档（`ffmpeg-formats` concat demuxer 与 `ffmpeg-filters` concat filter）
- 固定版本：FFmpeg 6.x / 7.x 通用稳定参数契约（核查日期 2026-12-28）
- 证据引用：https://ffmpeg.org/ffmpeg-formats.html#concat 与 https://ffmpeg.org/ffmpeg-filters.html#concat（`-f concat -safe 0 -c copy` 与 `-filter_complex "...concat=n=N:v=1:a=1[vout][aout]"`）
- 证据等级：local-run
- 许可证核验：系统外部 CLI 调用，不复制或随仓分发任何 FFmpeg 源码
- 借鉴点：同构流优先走 concat demuxer 零重编码直拼；异构流或混合静音/有声片段统一经 `scale`、`pad`、`setsar=1`、`fps`、`aresample` 与 `anullsrc` 对齐后走单次 `concat` 滤镜图
- 不采用及原因：不采用多阶段生成中间临时 mp4 再直拼的做法，避免双倍磁盘 IO 和多次有损编码画质损失
- 反面样本或已知限制：concat demuxer 在帧率、编码、像素格式或音轨参数不一致时会产生花屏、音画不同步或报错退出，因此必须先用 `ffprobe` 完整校验

### 对标 2：仓内既有 `omnimux-video` `export.js` 与 `videoRetime` 架构

- 来源：`plugins/plugins/omnimux-video/src/engine/capabilities/export.js` 与 `plugins/plugins/omnimux-workflow/src/workflow/videoRetime/service.ts`
- 固定版本：基准提交 `e66b5c665`
- 证据引用：`plugins/plugins/omnimux-video/src/engine/capabilities/export.js`（`buildClipFilter`）、`plugins/plugins/omnimux-workflow/src/workflow/videoRetime/service.ts`（`resolveStrictLocalVideoPath`）与 Issue #1400
- 证据等级：source-read
- 许可证核验：仓内自有代码复用
- 借鉴点：复用既有安全路径解析器、单次 `filter_complex` 画布对齐策略、`VIDEO_LINEAGE_ORIGINS` 非执行血缘连线与下游原位重试架构
- 不采用及原因：不新建独立的拼接插件也不直接调用云端剪辑渲染接口，避免额外维护工具上下文预算与云端计费延迟
- 反面样本或已知限制：`export.js` v1 输出固定 `-an` 丢弃音频，不满足多选拼接默认保留音频诉求，因此本次在 `merge.js` 补齐有声/静音混合对齐逻辑

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，仅暴露原有 `copy` 模式） | 改动最小，零重编码 | 分辨率/帧率不同或含静音片段时直接失败，用户无法在画布内完成拼接 | 任意两段不同来源或含无声片头的视频必然报错退出 | 放弃 |
| 方案 B（`copy` 保留默认 + 新增 `auto`/`normalize` 单次滤镜对齐） | 兼容全部既有调用方；同构极速无损、异构与静音片段自动可播，零云端成本 | 异构长视频会占用本机 CPU 重编码（已加 600s 上限守卫） | 超 600s 异构拼接将被明确阻断并提示改用无损直拼 | 采用 |

### 证伪条件与最小验证

- 推翻条件：真实 FFmpeg 在单次 `filter_complex` 中处理「有声 640×360 + 静音 480×360」输出时长偏差超过 ±0.3s、丢失音轨或崩溃。
- 最小实验：通过 `tests/e2e/video-merge.e2e.test.mjs` 与真实浏览器 QA 执行同构直拼、异构静音自动兼容转码、直拼报错 422 与 `keepAudio: false`，并用 `ffprobe` 校验分辨率、时长与音视频轨。
- 原创与许可证声明：全部新增代码均为仓内原创实现，未复制任何第三方代码或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/toolbarDerivedTaskContract.test.mjs` :: `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 22 个工具栏派生操作并满足统一契约`
  - 原断言：要求 `TOOLBAR_DERIVED_ACTION_REGISTRY` 长度及唯一 id 数为 `22`。
  - 修改理由：本 PR 新增多选视频派生操作 `video-merge`（`origin: 'video_merge'`），注册表数量按设计从 `22` 增至 `23`。
  - 新期望证据：同名测试更新为 `TOOLBAR_DERIVED_ACTION_REGISTRY: 覆盖全部 23 个工具栏派生操作并满足统一契约`，并与 `DERIVED_TASK_ORIGINS` 全量对齐。
- `VIDEO_LINEAGE_ORIGINS` 与 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 新增 `'video_merge': 'video'`。

## 回归验证

### 静音直拼输出音频状态探测与静默异常日志修复

- 输入范围：两段无音轨兼容本地 MP4 在 `mode: 'copy'`、`keepAudio: true` 下的最终输出元数据探测，以及输出元数据探测失败分支。
- 性质：输出探测必须传 `mediaKind: 'auto'` 并读取 `has_audio` 字段，全静音直拼返回 `hasAudio: false`；探测异常必须记录 `logger.warn` 而非空 `catch` 静默吞错。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/videoMerge/videoMerge.test.mjs`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-workflow/src/workflow/videoMerge/videoMerge.test.mjs`（仅将 `service.ts` 中 `out.has_audio` 撤回为 `out.hasAudio`），用例 `videoMerge copy mode reports hasAudio false for silent outputs via mediaKind auto probe` 失败（退出码 1），报 `AssertionError: Expected values to be strictly equal: true !== false`。
- 恢复后通过：恢复为 `out.has_audio` 后执行同一命令，7/7 全部通过，退出码为 0。

### 亮色分段控件、工作区切换清理与英文报错回归覆盖

- 输入范围：亮色主题下分段控件轨道/激活项令牌对比、打开拼接弹窗时切换工作区、英文语言下超过 600s 自动兼容总时长告警以及背景拖拽防误关。
- 性质：轨道与激活态使用不同语义令牌，切换工作区清空弹窗片段且 `onConfirm` 二次校验工作区一致，英文告警不包含中文字符。
- 原回归：`plugins/plugins/omnimux-workflow/src/shared/videoTools/videoToolsFoundation.test.mjs`
- 覆盖边界：原回归校验视频工具注册表、血缘来源与安全路径契约基线；新增的拼接交互（排序、删除下限、英文告警、背景防误关、焦点恢复）与亮色令牌对比由 `VideoMergeModal.test.mjs` 验证，静音直拼探针与异常码净化由 `videoMerge.test.mjs` 验证，真实 FFmpeg 同构直拼/异构静音补轨/422 拒收由 `tests/e2e/video-merge.e2e.test.mjs` 验证。完整桌面壳多级分组拖拽及在线云端视频导入不在无头夹具范围内，需在真实宿主复核。
