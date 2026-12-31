---
title: "OpenReel 剪辑工坊引入契约"
id: "contract-openreel-vendor"
type: "contract"
status: "living"
authority: "L1"
date: "2026-11-21"
updated: "2026-12-31"
---

# OpenReel 剪辑工坊引入契约

剪辑工坊在 OmniMux 工作台中嵌入 OpenReel 的编辑器和渲染管线。该入口和画布合成节点使用同一套剪辑界面。固定上游版本见 [UPSTREAM_SHA](../../plugins/omnimux-clip/src/client/openreel/UPSTREAM_SHA)，许可与随包素材见 [第三方声明](../../plugins/omnimux-clip/THIRD_PARTY_NOTICES.md)。

## 1. 同步范围

更新上游时以固定提交对比上游旧版、上游新版和 OmniMux 实际改动。逐项核查本地安全补丁、画布桥、打包、项目兼容和应用内语言。上游布局和入口变动按当前工单的验收项处理。

工程导入、加载和恢复清空自定义表达式的执行授权。代码表达式的审批属于当前工程。独立 Motion Creator 随上游 1.0 退出工作区，现有工程的表达式计算沿用审批规则。

## 2. 宿主接口

Clip 路由保存在编辑器内部。构建脚本将导入的样式限定在 `.openreel-studio-root`。宿主提供主题和语言，菜单和浮层使用 Clip 内部容器。用户编写的内容和文件格式标准名保留原文。

画布合成通过宿主预约版本化 MP4，用浏览器支持的编码选项保留 seek 和 truncate，再上传原始字节。宿主校验并保存成片后按固定画布绑定提交下游。手工和 Agent 共用导出世代与任务顺序。手工导出可显式取消上传和 Host 任务，退出 Portal 后已预约的任务可继续。旧 `/save-export` 继续服务兼容调用。独立剪辑工坊提供各编码器支持的文件导出选项。[阶段 2 的 MP4 契约](clip-live-control.md#mp4-与画布提交)

供应商请求、密钥和模型路由由执行中心负责。OmniMux 宿主禁用上游浏览器剪辑对话、自备密钥直连、第三方生成提交与轮询，以及外部协作邀请和房间。旧设置迁移移除连接字段，旧生成占位素材按 Host `mediaResolver` 恢复，缺少源文件时在画布模式优先通过薄注入打开 OmniMux 画布同步与重连面板（`CanvasRelinkDialog.tsx`，复用 `dsh-ui-kit` 与语义 Token），替换缩短素材时由 `media-slice.ts` 收敛引用片段的入出点；`media-import-service.ts` 在 `mediabunny` 已读出音频轨数且本地/内存无快探测时跳过冷拉取远端 `ffmpeg-core.wasm` 的二次音轨计数；`separate-audio.ts` 通过 `extract-audio-stream.ts` 优先使用 `mediabunny` 对容器切片流式探测并无损重封装抽轨（含 `edts` 负起始时间戳归一化与 `MediaBunnyEngine`/`clipVault.js` `audio/mp4` 支持），避免冷拉取 `ffmpeg-core.wasm` 与同步阻塞全长波形生成；`ffmpeg-fallback.ts` 为核心文件下载实施 20s 单次超时保护，`audio-engine.ts`、`load-audio-buffer.ts` 与 `native-analyze.ts` 优先走 `decodeAudioBufferStreaming`；`clip-slice.ts` 与 `ClipContextMenu.tsx` 暴露响应式 `separatingClipIds`、接入 `backgroundTasks` 并在分离期间禁用菜单项与展示简体中文状态/报错；`store-helpers.ts`（`syncOverlayEnginesFromProject`）与 `native-export.ts` 通过 `src/client/live/speed-sync.ts`（`syncSpeedEngineForProject`）在工程载入、撤销/重做及渲染导出前统一回填 `speedKeyframes`、`freezeFrames` 与 `pitchCorrection`，修复变速曲线在重载与导出时的丢失问题。独立工坊继续保留本地目录重连回退。现有本地编辑、浏览器端媒体处理和宿主 Clip 工具继续通过原入口工作。近期局部兼容性补丁还包括：紧凑预览工具条裁切与标记防重叠（`#1124`，`Timeline.tsx`、`MarkerIndicator.tsx`、`marker-layout.ts`、`editor-responsive.css`）、WebGPU 多层预览覆盖/缩放与顺序播放解码（`#1127`，`webgpu-renderer-impl.ts`、`playback-frame-cursor.ts`、`renderer-resize.ts`）、播完后重播自动回到起点（`#1144`，`master-timeline-clock.ts`、`playback-controller.ts`、`playback-bridge.ts`、`playback-loop.ts`），以及原生播放按精确轨道顺序合成与图像租约管理（`#1170`，`Preview.tsx`、`bitmap-cache.ts`、`native-image-lease.ts`、`native-layer-order.ts`）。多轨预览播放与内存治理 P0 优化在 Clip 宿主 `/health` 暴露只读 `systemMemoryBytes` 并由 `src/client/live/host-memory.js` 回填至 `MemoryGovernor`（`<= 16 GB` 保持原上限，高内存桌面单调放宽至 6 GB），新增 `estimatePlaybackDecoderBytes` 按原片 DPB 与降分辨输出表面分层核算，在切点通过 `decoder-lifecycle.ts` 先释放离开片段解码器再并行打开新片段；同时移植上游 `ed150e89` 关键播放优化（小图层半分辨率解码 `playback-sink-size.ts`、逐层前向流式解码 `playback-canvas-stream.ts`、按实际素材尺寸准入的预热调度 `playback-lookahead.ts`、`WebGPURenderer.endFrame()` 零回读 `transferToImageBitmap()` 与合成通道去二次预乘、`renderAllLayersWithGPU` 修复透明度平方、短时缺帧衔接 `layer-frame.ts`、去除每帧 `lastGoodFrameRef` 拷贝与帧号去重，同时保留 `#1127` 多层 uniform 隔离与 `#1144` 播完停靠终帧），并将 `omnimux-clip` 自身 `mediabunny` 升级至 `^1.66.8` 以原生释放 `BlobSource` 流读取器（不改动中心插件 `omnimux` 固定 `1.55.3`）。宿主本地代理转码服务（`src/media/proxyTranscode.js`）经 `GET /media/proxy/capabilities`、`POST /projects/:id/media/:mediaId/proxy` 与 `POST /media/proxy` 提供受鉴权、方向自适应、2 GiB/128 条 LRU 磁盘缓存（`<dsh home>/omnimux/clip/proxies/`）及多等待方独立取消的 H.264 MP4 代理生成，由 `src/client/live/host-proxy.js` 接入 `preview-proxy-store.ts`（宿主报告缺 FFmpeg 时仅允许浏览器原生编码器回退而不冷拉取远端 `ffmpeg-core.wasm`）与 `proxy-ingest.ts` 缓存回填；同时在 `Preview.tsx` 仅新增两处最小声明式接缝（底部 `[data-preview-tools]` 挂载简易模式专用的外部适配器 `src/client/preview/PreviewPlaybackMenu.jsx`，原 bare 告警 div 替换为外部适配器 `src/client/preview/DecoderLimitNotice.jsx`），`ProxyToggleButton.tsx` 改为统一 `<ClipTooltip>` 与中英文无中点文案，并保持 `.workspace-preview-header` 为专业模式独占。当静帧进入可见的「无法预览」回退态时，`Preview.tsx` 将脱敏、去重且限频的诊断上报委托给外部辅助模块 `src/client/preview/preview-failure-telemetry.js`，通过 `console.error` 输出 `[omnimux-clip] preview unavailable:` 记录以便正式版桌面诊断日志保留，不改变任何界面 DOM、样式或文案。

## 3. Vendor 根

上游实现位于 `plugins/omnimux-clip/src/client/openreel/`（相对插件工作区）。已清理的旧版 `src/client/engine/openreel/` 目录已从源码树移除，[插件静态扫描](../../scripts/auto-qa-scan.mjs)仍保留对这两条路径的识别规则以向后兼容既有扫描用例。宿主桥、应用入口和宿主 token 映射仍按产品规则检查。

### 3.1 简易模式 (`data-clip-ui-mode`) 五处声明式接缝

桌面独立工坊与工作流画布共用一套正交双轴契约：入口轴 `data-clip-mode="standalone" | "canvas"`，复杂度轴 `data-clip-ui-mode="simple" | "pro"`（默认 `simple`，持久化键 `omnimux.clip.uiMode`）。状态、持久化、专业态收敛 (`reconcileSimpleModeState`) 与样式全部位于 `openreel/` 外部适配器 `src/client/simple-mode/`（`uiModeStore.js`、`ClipModeToggle.jsx`、`ClipDrawerToggle.jsx`、`SimpleInspectorChrome.jsx`、`simple-mode.css`），入口壳 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 同步挂载 `data-clip-ui-mode`。

`openreel/web/components/editor/` 仅保留以下 5 处最小声明式接缝，升级上游 `UPSTREAM_SHA` 时只需对照清单与 `simple-mode-contract.test.js` 逐项复核：

1. **布局壳层 (`EditorInterface.tsx`、`tour/useTour.ts`)**：订阅 `useClipUiMode()`，在 `!compact && isSimple` 时将左抽屉四项导航横置于 38px 顶部栏并支持折叠、无选区自动折叠右侧属性栏、隐藏底栏 (`data-clip-pro-only="true"`)，同时向 `registerSimpleModeStores` 注册实时 store 以便从 `pro` 切回 `simple` 时收敛状态（切模式不卸载 `<OpenReelApp />`）；`tour/useTour.ts` (`shouldAutoStartTour`) 在 `uiMode === "simple"` 时跳过自动弹出被动引导弹窗。
2. **顶栏 (`Toolbar.tsx`)**：外置 `<ClipDrawerToggle />`，给仅专业菜单/切换器/规格/队列/备份打上 `data-clip-pro-only="true"` 与 `.openreel-toolbar-brand-block`，并在右段 `<EditorExportControl>` 前接入 `<ClipModeToggle />`（严格保持画布导出与纯文本退出按钮契约）。
3. **左侧导航 (`EditorActionRail.tsx`)**：按 `SIMPLE_RAIL_SECTIONS` 为四项核心分区（`media` / `text` / `recipes` / `versions`）渲染 `.clip-rail-label` 并加 `data-clip-section`，其余分区打 `data-clip-pro-only="true"`。
4. **预览监看 (`Preview.tsx`、`PreviewTransportControls.tsx`、`preview/ProgramMonitorOverlays.tsx`)**：隐藏扩展头部栏、技术信息条、逐帧/出入点、循环钮与虚假色叠加触发器 (`data-clip-pro-only="true"`)，并通过 `useClipUiMode()` 在 `ProOnlyDroppedFrameIndicator` 中仅于专业模式渲染掉帧指示。
5. **时间轴、素材与属性 (`Timeline.tsx`、`timeline/TrackHeader.tsx`、`timeline/track-badge.ts`、`AssetsPanel.tsx`、`InspectorPanel.tsx`、`inspector/shell/InspectorClipHeader.tsx`)**：时间轴保留 6 项核心操作并将扩展工具/序列Tab/声道表标记为 `data-clip-pro-only`；轨道头左侧首元素仅渲染语义类型图标（`SquarePlay`/`Music`/`Type`/`Image`/`Shapes`，由 `resolveTrackDisplayKind` 解析，不显示轨道名或 `V1`/`A1` 编号胶囊，保留右键重命名输入框与行 `aria-label`），并将锁定（`Lock`/`LockOpen`）、显隐（`Eye`/`EyeOff`）、静音（`Volume2`/`VolumeX`）与带安全确认的删除（`Trash2`）在宽屏简易、窄屏紧凑及专业模式下保持常驻可点击；素材面板在 `missingAssetsCount === 0` 时折叠顶部排序/代理/序列区、存在断链时继续透出重连；属性面板接入 `<SimpleInspectorCloseButton />` 与 `<SimpleInspectorFooter />`。

上游同步核对命令：`corepack pnpm --dir plugins --filter omnimux-clip test`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`node scripts/workspace-check.mjs --check`。

### 3.2 素材卡片资产库 16:10 展台与全画幅接缝 (`theme/media-gallery-card.css`)

素材卡片排版、16:10 圆角展台、`object-fit: contain` 等比完整居中、分离式双行底栏与「添加媒体」对齐规则全部置于 `openreel/` 外部样式表 `src/client/theme/media-gallery-card.css`（并在 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 中按 `index.css` → `dsw-map.css` → `media-gallery-card.css` → `track-header.css` → `simple-mode.css` 顺序加载）。`openreel/web/components/editor/` 内仅维护以下最小同步点（由 `media-gallery-card.test.js` 与 `media-gallery-card.e2e.test.js` 守护）：

1. **素材网格卡片与列表缩略图 (`AssetsPanel.tsx`)**：`.workspace-media-tile` 下分离 `.clip-media-card-tray-wrap`（16:10 展台 + `.clip-media-card-stage` / `.clip-media-card-img` + 兄弟 `.clip-media-card-corner` 悬停入轨 `+` 与类型胶囊）与 `.clip-media-card-body`（单行标题 + `...` 菜单 + 无中点等宽元数据），尾部「添加媒体」卡片采用 `.clip-media-add-tray`（禁用硬编码 `h-[78px]`），列表缩略图采用 `.workspace-media-list-thumb-img` (`contain`)。
2. **虚拟网格与列表缩略图 (`project-panel/MediaGridView.tsx`、`MediaListView.tsx`)** 与 **文件夹卡片 (`project-panel/BinViews.tsx`)**：`gridMetrics(width)` 按 `PAD_X=12`、`GAP_X=10`、`GAP_Y=14`、`FOOTER_HEIGHT=46` 与 `(tileWidth * 10) / 16` 计算行高；`MediaListView` 行内缩略图采用 `object-contain`；`BinTile` 复用同构 16:10 展台与双行底栏。
3. **资产库导入弹窗 (`AssetLibraryPicker.tsx`、`asset-bridge.css`)**：`.clip-library-card-preview` 与 `.clip-library-card-stage` 统一为 `aspect-ratio: 16 / 10` 与 `object-fit: contain`，图像加载完成后隐藏底层类型占位图标避免透叠。

### 3.3 轨道左侧栏与实时静音同步 (`theme/track-header.css`)

时间轴左侧轨道头的三档列宽与紧凑圆形图标尺寸（紧凑 `132px`：`22×22` 按钮 / `13px` 图标；桌面简易 `144px`：`22×22` 按钮 / `14px` 图标；桌面专业 `180px`：`18×18` 按钮 / `12px` 图标）、双主题语义配色覆盖、粗指针 `::after` 扩展热区与防透视删除确认气泡样式均置入外部作用域样式表 `src/client/theme/track-header.css`（并在 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 中置于 `media-gallery-card.css` 与 `simple-mode.css` 之间；`theme/apple-hig.css` 同步移除旧版编号胶囊样式）。`openreel/web/components/editor/` 内仅维护以下最小同步点（由 `track-header-controls.test.js` 与 `track-header-controls.e2e.test.js` 守护）：

1. **类型解析 (`src/client/track-display-kind.js`、`timeline/track-badge.ts`)**：纯函数 `classifyTrackDisplayKind`、`getTrackKindLabelKey` 与 `getTrackKindShortKey` 置于供应商目录外的 `src/client/track-display-kind.js`，`timeline/track-badge.ts` 的 `resolveTrackDisplayKind(project, track)` 仅负责读取轨道项与视音频能力并委托归类，按角色、类型与轨道内片段内容区分 `video`、`audio`、`text`、`image`、`graphics` 五类语义图标。
2. **轨道头控制 (`timeline/TrackHeader.tsx`)**：移除常驻 `.workspace-track-name`、`V1`/`A1` 编号文字及窄屏 `MoreHorizontal` 折叠下拉菜单（移除 `hidden={compact}`），保留 `aria-label`、可点击轨道目标与右键重命名 `<Input>`；锁定开关升级为全模式常驻 `Lock` / `LockOpen`（`data-testid="track-lock-btn"`），显隐为 `Eye` / `EyeOff`（`data-testid="track-hide-btn"`），含音频能力轨道为 `Volume2` / `VolumeX`（`data-testid="track-mute-btn"`），右侧为 `Trash2` 删除按钮（`data-testid="track-delete-btn"`，锁定禁用、空轨直删可撤销、含片段轨打开非阻塞锚定确认气泡 `data-testid="track-delete-confirm-popover"`）；简易与紧凑态使用 `.clip-track-action-spacer` 对齐列。
3. **三档列宽 (`Timeline.tsx`)**：`headerWidth = phone ? 0 : compact ? 132 : uiMode === "pro" ? 180 : 144`，统一驱动视口尺寸、标尺角标、标记带表头、轨道头列表与播放头偏移。
4. **播放期间实时静音同步 (`Preview.tsx`)**：监听 `timelineTracks` 变更并在 `audioGraphRef.current` 已激活时调用 `syncTrackStates(...)`，确保视频与音频轨在播放中一键静音或取消静音即时生效。

### 3.4 时间轴存为配方最小接缝 (`Toolbar.tsx`)

触发按钮与导出弹窗实现全部位于 `openreel/` 外部目录 `src/client/recipes/`（`ClipExportRecipeButton.tsx`、`ClipExportRecipeDialog.tsx`、`clip-export-recipe.css`，消费 `dsh-ui-kit` 与 allowlist 语义 `--dsw-*` Token）。`openreel/web/components/editor/Toolbar.tsx` 仅保留 `<ClipExportRecipeButton />` 与按需懒加载 `<ClipExportRecipeDialog />` 的声明式挂载接缝。

### 3.5 时间轴 Agent 存在感最小接缝 (`presence/`)

状态管理、覆盖层与主题样式全部位于 `openreel/` 外部目录 `src/client/presence/`（`agentPresenceStore.js`、`AgentTimelineOverlay.tsx`、`agent-presence.css`，仅消费 allowlist 语义 `--dsw-alias-brand-primary` Token 并以 `inset` 轮廓兼容 `overflow-hidden`），并通过 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 在 `theme/apple-hig.css` 之后加载。`live-channel.js` 在执行 `clip_edit` / `clip_view` / `clip_analyze` / `clip_export`（显式排除只读 `clip_get`）期间按 `requestId` 激活并在失败、释放租约或卸载时立即清理；`openreel/web/components/editor/` 仅维护 5 处最小声明式接缝：

1. **轨道扫描覆盖层 (`Timeline.tsx`)**：在 `<BeatMarkerOverlay />` 之后挂载非阻塞 `<AgentTimelineOverlay pixelsPerSecond={pixelsPerSecond} totalHeight={totalTracksHeight} originX={timelineInset} projectId={project.id} />`。
2. **四类片段节点属性 (`timeline/ClipComponent.tsx`、`timeline/TextClipComponent.tsx`、`timeline/GraphicClipComponent.tsx`、`timeline/ShapeClipComponent.tsx`)**：订阅 `useAgentClipPresence(...)` 并在根节点挂载 `data-agent-presence={agentPresence ?? undefined}`。

### 3.6 Apple HIG 视觉精修接缝 (`theme/apple-hig.css`)

桌面与紧凑分屏的 Apple HIG 胶囊控件语法、中性面层差、光学居中与渐进披露样式全部置于 `openreel/` 外部作用域样式表 `src/client/theme/apple-hig.css`（并在 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 中置于 `simple-mode.css` 之后、`agent-presence.css` 之前，由 `apple-hig-clip.test.js` 与 `apple-hig-clip.e2e.test.js` 守护；零裸色字面量、零 `backdrop-filter`、零 `transition: all`）。`openreel/web/components/editor/` 仅维护以下最小声明式接缝：

1. **底栏 3 列胶囊 Dock (`EditorInterface.tsx`、`editor-responsive.css`)**：移除 4 列网格留空，增加 `.editor-workspace-tabs-track` 3 列居中轨道与 `Film` / `FolderOpen` / `SlidersHorizontal` 图标及 `data-active` 状态。
2. **顶栏与播放光学居中 (`Toolbar.tsx`、`PreviewTransportControls.tsx`)**：移除 `.workspace-project-meta` 中点分隔符；主播放键新增 `data-play-state` 以便仅在暂停态对播放三角形做 `+1.5px` 光学右移。
3. **时间轴缩放组、入出点双行、标尺刻度、标记带、转场浮标、片段标题条与双主题色板 (`Timeline.tsx`、`timeline/TimelineRange.tsx`、`timeline/TimeRuler.tsx`、`timeline/MarkerIndicator.tsx`、`timeline/TransitionHandle.tsx`、`timeline/ClipComponent.tsx`、`timeline/Playhead.tsx`、`timeline/RenderStatusBar.tsx`、`reference-workspace.css`、`openreel/web/index.css`)**：缩放滑块包入 `.workspace-timeline-zoom-group` 配 `ZoomOut` / `ZoomIn`（仅在简易模式或 `<= 1100px` 摘要隐藏时右对齐，专业宽屏紧随 `.workspace-timeline-summary` 右侧）；入出点拆为两行非折行读数并去除 `· Out`；标尺增加 `data-ruler-tick` 主/次刻度线；章节标记传递 `--marker-color` 与 `data-marker-strip-pill` / `data-marker-guide` 呈 Tonal 风格与 `1px` 柔弱对齐线；转场把手新增 `data-has-transition` / `data-transition-active` 并采用圆形渐进披露（已应用转场为 `6px` 圆角浮起胶囊）；图片片段标题条改用 `var(--c-text)`；播放头增加 `.workspace-playhead-cap` / `.workspace-playhead-line`；渲染状态分段增加圆角；`openreel/web/index.css` 补齐暗色 `--c-video`/`--c-text`/`--c-audio`/`--c-music` 与波形色板并提升亮色对比度。
4. **导出视频弹窗收敛 (`ExportDialog.tsx`、`ExportPresetManager.tsx`、`core/device/device-capabilities.ts`、`theme/apple-hig.css`、`i18n/zh/*.js`)**：将导出模式分段切换收入弹窗顶栏，降级「匹配源素材」为轻量次级条，按需折叠管理预设、存为预设、底部「更多选项」（导出范围、保存位置、烧录时间码、复用预渲染帧与设备预估）及自定义页专业分组（编码与色彩、音频、字幕、提高质量），去除中点分隔符与机翻词条，并在 `theme/apple-hig.css` 下补齐双主题中性面层、胶囊/连续圆角与窄分屏容器响应式规则。

### 3.7 非全屏纯图标与统一悬停提示接缝 (`theme/ClipTooltip.jsx`、`useHostNonFullscreenSplit.js`)

宿主右栏非全屏分栏态监听 (`useHostNonFullscreenSplit.js`) 与统一防裁切悬停提示封装 (`theme/ClipTooltip.jsx`、`theme/splitShortcutLabel.js`) 置于 `openreel/` 外部，`OpenReelStudioTab.jsx` 在右栏 `.openreel-studio-root` 挂载 `data-clip-non-fullscreen`（画布态 `ClipStage.jsx` 位于主画布容器，仅随 `.editor-compact` 收敛）；`theme/apple-hig.css` 在 `.editor-compact` 或 `data-clip-non-fullscreen="true"` 下收敛顶栏按钮（AI 剪辑、存为配方、备份、导出空闲态、保存状态正常态）、时间轴添加轨道按钮、媒体导入按钮与窄屏底栏页签为纯图标形态，并保留错误态、导出进度态及 `简易 | 专业` 文本。`openreel/ui/` 与 `openreel/web/` 仅维护以下最小声明式接缝：

1. **Tooltip 与 Popover Portal 及边界配置 (`openreel/ui/components/tooltip.tsx`、`openreel/ui/components/popover.tsx`、`AppProviders.tsx`)**：两者均经 `EditorRadixPortal` 限制在编辑器容器内，通过 `useEditorPortalRoot()` 绑定 `collisionBoundary` 并默认设置 `collisionPadding={8}`（`TooltipProvider` 配置 `delayDuration={180}` / `skipDelayDuration={260}`）；`theme/apple-hig.css` 将编辑器弹层基础 `max-width` 约束在 `calc(100cqi - 24px)`，仅对 `top`/`bottom` 弹层叠加 `var(--radix-popover-content-available-width)` 取最小值（避免左右侧弹层在窄分屏下被触发器侧边余量压窄），并让时间轴扩展工具条在窄分屏下自动换行。
2. **标签插槽与提示替换 (`WorkspaceSaveStatus.tsx`、`EditorExportControl.tsx`、`Toolbar.tsx`、`PreviewTransportControls.tsx`、`Preview.tsx`、`Timeline.tsx`、`EditorInterface.tsx`、`AssetBridgeControls.tsx`)**：保留可读文本 span（`.workspace-saved-label`、`.workspace-export-label`、`.workspace-share-label`、`.workspace-track-trigger-label`、`.editor-workspace-tab-label`、`.clip-media-import-label`），为 `.workspace-share` 补 `Archive` 图标、为导入按钮补 `Upload` 图标，将 `[data-tip-bottom]` 与重复原生 `title` 统一替换为 `<ClipTooltip>`，并在 `Record` 与 `ClipDrawerToggle` 使用无内置 Tooltip 的 `Button` 避免双层气泡；画布「退出编辑」保持纯文本无图标。

## 4. 验收

合入前以工作树候选构建验证宿主样式、亮暗菜单和弹窗、窄屏、中英文切换、旧工程加载、空时间轴首个视频入轨和画布导出。时间轴调整、拖动和修剪期间检查宿主 `body` 的内联样式。画布分别核对源流重封装和逐帧编码输出，检查浏览器播放、`moov`、回执及关联节点。真实浏览器结果、构建和单测分别记录。[插件开发与交付](../../README.md#本地开发与交付)
