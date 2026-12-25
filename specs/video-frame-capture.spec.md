# 视频节点工具栏新增「片段截图」

- 关联工单：#1193
- 基准提交：`c68328fd0c16c5b10e0a93ef5c95937762a3dc2e`

## 背景与目标

用户需要在画布视频节点（`MaterialNode`，`materialType === 'video'`）的顶部悬浮工具栏（`FloatingTopPill`）直接点击 **片段截图**，打开菜单并选择：

1. **截取当前帧**（`current`）：读取当前 `<video>` 播放器播放头位置（`currentTime`），并妥善处理视频末尾（EOF：`currentTime >= duration - 0.05`）。
2. **截取首帧**（`first`）：精确截取视频第 0 帧。
3. **截取尾帧**（`last`）：精确截取视频最后一个可解码画面帧。

每次截取均通过 Host 后端 `videoProcess` 接缝调用 `omnimux-video` 的 `video_thumbnail_extract` 能力生成原始分辨率无损 PNG，并在画布右侧创建一个**新的独立图片节点**（`nodeKind: 'import'`，`materialType: 'image'`），不会覆盖历史截图节点，也不会写入源视频节点的运行或错误状态。

## 假设

1. **后端原生抽帧与无损分辨率**：通过 Host 后端 `videoProcess` 接缝调用 FFmpeg 抽帧可避免浏览器 `<canvas>.drawImage()` 的跨域污染（CORS taint）、编解码差异与播放头跳动，且可在 `originalResolution: true` 下完整保留视频原生宽高像素。
2. **独立导入图片节点（无执行连线）**：现有 `materialNodeSpec.ts` 中图片节点的 `acceptedInputTypes` 为 `['text', 'image']`，不包含 `'video'`，`isNodeConnectionValid` 会以 `type_contract` 拒绝 `video -> image` 连线；同时截图结果为静态导出的 PNG 资产而非生成流水线依赖，因此以 `addEdges: []` 创建独立 `import` 图片节点既符合现有图契约，也防止下游重跑意外触发源视频重新生成。
3. **悬浮工具栏 Portal 菜单保活**：`FloatingTopPill` 通过 `createPortal(..., document.body)` 渲染下拉菜单，未选中仅 hover 态视频节点时鼠标跨过间隙移入菜单会导致节点 `onMouseLeave`。由 `FloatingTopPill` 暴露 `onMenuOpenChange` 并以 `hovered: isHovered || pillMenuOpen` 传给 `shouldShowNodeToolbar`，即可确保鼠标移入菜单期间工具栏与菜单保持可见可点击。

## 证伪方式

若以下任一可观测结果出现，即证明对应假设不成立，需回退调整实现：

1. 对合成 3 色测试 MP4（0-1s 纯红 `#ff0000`、1-2s 纯绿 `#00ff00`、2-3s 纯蓝 `#0000ff`，分辨率 `640x360`）执行首帧、当前帧（`1.5s`）、尾帧与 EOF（`3.0s`）截取后，任一输出 PNG 不是 `640x360` 或像素主色不匹配（首帧非红、`1.5s` 非绿、尾帧或 EOF 非蓝）。
2. 连续执行 3 次截图后画布未产生 3 个互不重叠的新图片节点，或源视频节点被写入 `executionStatus: 'running' | 'error'`，或被添加了 `video -> image` 边。
3. 未选中视频节点 hover 后点击 **片段截图**，鼠标移向菜单途中工具栏或菜单提前消失；或 `200px` 窄视频节点下折叠进 **更多** 后无法触发全部 3 个截图子项。

可执行验证命令：

- `corepack pnpm --filter omnimux-video test`
- `corepack pnpm --filter omnimux-workflow test`
- `node --test plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs`
- `corepack pnpm --dir plugins run lint:i18n && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover`

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `omnimux-workflow` 既有视频节点悬浮工具栏与 `omnimux-video` 抽帧接缝内新增 **片段截图** 下拉菜单、`POST /omnimux-workflow/api/workspaces/:workspaceId/capture-frame` 请求 Schema 与独立图片节点导出，不新增插件、保持既有 `video_thumbnail_extract` 入参向后兼容、亮暗双主题与窄节点折叠兼容。

### 对标 1：仓内既有 `FloatingTopPill` 与 `directorOutputPlan`

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/FloatingTopPill.tsx` 与 `plugins/plugins/omnimux-workflow/src/canvas/bridge/directorOutputPlan.ts`
- 固定版本：`c68328fd0c16c5b10e0a93ef5c95937762a3dc2e`
- 证据引用：`FloatingTopPill.tsx` 的 `createPortal` 与 `useCanvasDismissLayer` 菜单模式，以及 `directorOutputPlan.ts` 的 `freshNodeId` 每次截图创建新图片节点语义
- 证据等级：source-read
- 许可证核验：仓内自有源码（遵循仓库现有许可条款），仅复用既有组件与创建语义，未复制外部代码或视觉资产。
- 借鉴点：复用统一 Portal 菜单、`useCanvasDismissLayer` 逐层关闭（Escape 与外部点击保留节点选中）、`--dsw-*` L2 高不透明浮层样式与独立新建导入图片节点字段规范。
- 不采用及原因：不采用 `planVideoDepthDownstream.ts` 的「单一下游节点复用覆盖」策略，也不建立 `video -> image` 执行连线；原因是用户明确要求每次截取保存为新的图片节点，且 `connectionConfig.ts` 拒绝视频到图片类型连线。
- 反面样本或已知限制：`FloatingTopPill` 的 Portal 菜单与工具栏之间存在 DOM 间隙，仅 hover 态节点在鼠标移入菜单时可能触发 `onMouseLeave` 导致工具栏提前收起；且 `200px` 窄视频节点下工具栏宽度受限，若不折叠内联子项会导致菜单项不可达，因此本实现补齐 `onMenuOpenChange` 保活与 `更多` 菜单内联分组展开。

### 对标 2：FFmpeg 官方精确 seek 与尾帧输出参数

- 来源：https://ffmpeg.org/ffmpeg.html
- 固定版本：2026-12-25（FFmpeg 7.1.5）
- 证据引用：https://ffmpeg.org/ffmpeg.html#Main-options 中输入/输出选项 `-ss` 混合精确查找语义与 image2 `-update 1` 单文件覆写末帧机制
- 证据等级：official-doc
- 许可证核验：官方命令行文档参考（未复制或静态链接 FFmpeg 源码），运行期仅通过外部 CLI 进程调用用户本机已安装的 FFmpeg。
- 借鉴点：超过 3 秒时采用 `-ss (t-2) -i <file> -ss 2` 混合精确 seek 兼顾速度与帧精度；尾帧采用末尾窗口 `-ss (duration-2)` + `-vsync 0 -update 1`（失败或无输出时回退全片扫描），并优先读取视频流 `streams[0].duration` 以避开音轨长于视频轨时的 EOF 偏差。
- 不采用及原因：不采用 `-vf reverse` 全片解码反向缓存（长视频/高分辨率会造成内存暴涨与超时），也不采用仅前端 `<video>` + `<canvas>.drawImage()` 截图（存在跨域污染、编码兼容性差与 EOF 黑帧问题）。
- 反面样本或已知限制：单纯把 `-ss` 作为输入选项会按关键帧回退造成时间偏移；当容器音轨长于视频轨（`format.duration > streams[0].duration`）时若按 `format.duration` 计算尾帧窗口会落入无视频帧区间；此外本机未安装 FFmpeg 时无法执行抽帧，接口须返回 503 并在新建图片节点错误态提供重试入口。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（现状最小改动：前端 `<canvas>.drawImage`） | 零后端改动、即时同步 | 跨域视频触发 CORS taint；不同内核在尾帧/EOF 易截黑或偏差；无法稳定获取原生帧 | 远程视频或 `currentTime` 位于末尾时抛出安全错误或输出空/旧帧 | 放弃 |
| 方案 B（推荐：Host `videoProcess` 扩展 + `FloatingTopPill` 下拉菜单） | 无损原生分辨率、统一 SSRF/鉴权守卫、零 CORS 污染、兼容亮暗主题与窄节点折叠 | 需扩展 `omnimux-video` `thumb.js` 与新增 workflow 路由 | 本机缺 FFmpeg 时返回 503 并在新建节点错误态提供可恢复重试入口 | 采用 |

### 证伪条件与最小验证

- 推翻条件：在本地 FFmpeg 7.1.5 上 `-vsync 0 -update 1` 无法稳定输出真实尾帧 PNG，或 `FloatingTopPill` 下拉菜单在 350px 节点上溢出胶囊容器。
- 最小实验：对 3 秒红/绿/蓝合成 MP4 运行 `executeVideoProcess` 的 `first`/`time`/`last` 模式并校验像素与尺寸，同时在真实浏览器验证 350px 与 200px 视频节点亮暗主题交互。
- 原创与许可证声明：本功能为仓内原创实现，未复制第三方代码或视觉资产；仅复用 Lucide `Focus` / `ChevronDown` 既有依赖图标。

## 用户操作旅程与接口契约

1. 鼠标悬停或选中已有在线视频节点，顶部工具栏显示 5 个主操作胶囊：`内容拆解`、`分镜表`、`提取音频`、`深度视频`、`片段截图`（含下拉箭头），右侧分隔线后保留「添加到会话」图标。
2. 点击 **片段截图**：触发按钮切换打开态并旋转箭头，弹出高不透明 L2 菜单（支持 `ArrowDown` / `ArrowUp` / `Home` / `End` 键盘导航、外部点击与 `Escape` 逐层关闭且不取消视频节点选中）。
3. 菜单项固定 3 项：
   - **截取当前帧**（读取 `videoElRef.current?.currentTime ?? 0`）
   - **截取首帧**（`mode: 'first'`）
   - **截取尾帧**（`mode: 'last'`）
4. 点击任一菜单项后菜单收起，立即在源视频右侧无重叠空槽预建一个新的导入图片节点（`executionStatus: 'running'`，不写入源视频节点，不建边），并请求：
   - `POST /omnimux-workflow/api/workspaces/:workspaceId/capture-frame`
   - 入参：`{ nodeId, videoPath, mode: 'current' | 'first' | 'last', timeSeconds?, title? }`
   - 校验：仅允许本地来源（`assertLocalWrite`）；控制字符、非法 `mode`、负数/非有限 `timeSeconds` 返回 400；缺失源视频返回 404；缺 `videoProcess` 或 FFmpeg 返回 503。
5. 成功后就地把新图片节点收敛为 `status: 'ready'`、`executionStatus: 'completed'`，按真实 PNG 宽高计算 `nodeHeight`（夹取 `[80, 800]`），不弹冗余成功 Toast（Show, Don't Tell）；失败时仅把新图片节点置为 `error` 并支持点击重试，同时弹错误 Toast。
6. 页面重载后，若仍有无活跃请求的 `origin === 'video_frame_capture'` `running` 节点，自动收敛为可重试错误态（`captureFrame.toast.interrupted`）。
7. `200px` 窄视频节点下 **片段截图** 折入 **更多** 菜单，菜单内以分组标题列出 **截取当前帧 / 截取首帧 / 截取尾帧**，全部 3 项仍可直接点击。

## 9 态契约与视觉检查项

- **Default**：标准 `350px` 节点下 5 个主胶囊 + 分隔线 + 会话图标单行完整居中，零折行溢出。
- **Hover**：按钮切换 `--dsw-alias-interactive-bg-hover`。
- **Focus-Visible**：键盘聚焦清晰可见；`Escape` 关闭菜单后焦点回到触发按钮。
- **Active / Open**：打开态按钮使用 `--dsw-alias-interactive-bg-active`，下拉箭头旋转 180°。
- **Selected**：新生成的图片节点被选中，源视频节点保持无运行态污染。
- **Disabled**：离线/运行中视频节点不展示截图入口；窄节点与无视频来源路径安全拦截。
- **Loading**：新图片节点保留按视频宽高比估算的几何占位骨架。
- **Empty**：无可用视频地址时提示 `captureFrame.noVideo` 并拒绝创建空节点。
- **Error**：新图片节点显示可读错误信息与原地重试按钮，源视频节点不受影响。

## 验收清单

- [x] `omnimux-video` `thumb.js` 向后兼容支持 `mode: 'first' | 'last' | 'time'`、`originalResolution: true`、`exactTime: true`。
- [x] `omnimux-workflow` 异步服务与 `capture-frame` 路由零主线程同步文件 I/O，通过鉴权、参数、404/503/502 与路径安全测试。
- [x] `FloatingTopPill` 支持 `menuItems` Portal 下拉菜单、键盘导航、`onMenuOpenChange` 保活与窄节点 **更多** 菜单内展开。
- [x] 连续点击截取首帧、当前帧、尾帧生成 3 个独立无重叠图片节点，无 `video -> image` 连线，无冗余成功 Toast，中英文词典 100% 对齐且无中点 `·`。
- [x] 亮/暗双主题、200px 窄节点、hover-only 跨间隙交互与真实 3 色 MP4 FFmpeg 像素校验全部通过。
