# 视频节点工具栏底座、级联子菜单、自定义工具栏与全屏预览

- 关联工单：#1253
- 基准提交：`b100861cb`

## 背景与目标

为无限画布视频节点后续系列工具（片段截取、画面裁切、去字幕、分离音视频、提示词反推、逐帧拉片、片段重拍、智能续写、元素替换、创意片头）建立统一、低耦合、可扩展的模块化底座，避免继续向已达 2511 行的 `MaterialNode/index.tsx` 堆积业务逻辑。

本期（PR 1/11）交付：
1. `src/shared/videoTools/` 纯逻辑层：`registry.ts`（声明式工具注册表与 5 槽默认钉选）、`preferences.ts`（`localStorage` 持久化与脏数据自愈）、`lineageOrigins.ts`（统一非执行溯源边 `origin` 集合）；配套 `src/canvas/editor/utils/videoToolDownstreamPlanner.ts`（标签清理、高度估算、连线与分组扩容辅助，并将无重叠纵排建槽委托给 #1249 既有 `toolbarDerivedTaskContract.ts` 的 `findDerivedDownstreamPosition`）。
2. `src/workflow/media/resolveSafeVideoSource.ts` 共享异步安全视频源路径解析器（零主线程同步文件 I/O，防御 `../` 与符号链接逃逸），后续 PR 2–7 统一复用。
3. `FloatingTopPill` 扩展可选 `subItems` 与 `dividerBefore`（L2 高不透明 Portal 级联子菜单，支持 hover/click 展开、视口翻转、键盘左右箭头导航与 `onMenuOpenChange` 保活），完全向后兼容既有调用点。
4. `src/canvas/editor/components/VideoTools/` 视图层：`VideoToolbarCustomizeModal.tsx`（5 槽自定义工具栏：拖拽或按钮调序、移除/添加、恢复默认、取消/保存）、`VideoPreviewModal.tsx`（全屏暗房视频灯箱：Escape 关闭与焦点恢复）、`VideoNodeInlineToolHost.tsx`（内联工具互斥宿主容器）与独立样式 `videoTools.css`（挂载于 `injectStyles.ts`）。
5. `src/canvas/editor/hooks/useVideoNodeTools.tsx` 编排 Hook，遵循 #1249 纯触发按钮契约（不禁用按钮、不在工具栏展示任务运行态文案），收口视频节点 `FloatingPillAction[]` 构造，使现有 5 项视频工具（内容拆解、分镜表、提取音频、深度视频、片段截图）与新增「预览」「自定义工具栏」统一经注册表调度；任务活跃登记与失联自愈直接复用 #1249 既有 `derivedTaskActivity.ts`。

## 假设

1. **声明式注册表与 5 槽定制兼容窄节点**：默认钉选 5 个工具（`deconstruct-video`、`storyboard-video`、`extract-audio`、`depth-video`、`capture-frame`）可保证既有 350px 视频节点体验零退化，同时让用户在 `更多 -> 自定义工具栏` 中自由替换与排序；200px 窄节点仍复用 `FloatingTopPill` 既有溢出折叠逻辑进入 `更多` 菜单。
2. **级联子菜单不破坏 hover-only 保活**：`FloatingTopPill` 通过 `createPortal(..., document.body)` 渲染主下拉与级联子菜单，两者均受 `anyMenuOpen` 与 `useCanvasDismissLayer` 统一管理，Escape 逐层关闭且鼠标跨间隙移入子菜单不触发工具栏收起。
3. **非执行溯源边集中收口**：把 `origin` 白名单收口到 `lineageOrigins.ts` 后，现有 `connectionConfig.ts` 与 `subgraph.ts` 的 `video_frame_capture` 语义完全保持不变，并为后续 `video_trim` / `video_crop` / `video_remove_subtitle` / `video_separate_av` / `video_depth` / `video_reverse_prompt` 提供唯一真源。
4. **独立 CSS 注入**：`build-canvas.mjs` 对 `.css` 使用 `text` loader，新增 `src/canvas/theme/videoTools.css` 并在 `src/canvas/injectStyles.ts` 显式注入可确保生产 bundle 与 dev harness 样式顺序一致，且不污染 13000 行的 `components.css`。

## 证伪方式

若出现以下任一可观测现象即证明设计假设失效：

1. 在真实浏览器亮/暗双主题中，`VideoToolbarCustomizeModal` 或 `VideoPreviewModal` 出现透明穿透、裸色偏色、文字对比度不足或 `390px` 窄屏横向溢出。
2. 鼠标从视频节点 `更多` 菜单移向 `subItems` 三级子菜单途中菜单提前关闭，或在视口右侧边缘被裁切；或按一次 Escape 直接取消选中视频节点。
3. 修改自定义工具栏 5 槽顺序并保存后刷新页面，槽位顺序未按 `localStorage` 持久化结果恢复；或损坏 `localStorage` JSON 时工具栏崩溃而非自动回退默认 5 槽。
4. 既有的 `video-frame-capture`、`FloatingTopPill` 溢出与 `canvasDismissLayer` 回归测试出现失败。

可执行验证命令：
- `corepack pnpm --dir plugins run build:all`
- `corepack pnpm --filter omnimux-workflow typecheck && corepack pnpm --filter omnimux-workflow test`
- `corepack pnpm --dir plugins run lint:i18n && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run check:boundaries`
- `corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `omnimux-workflow` 内部建立视频节点工具栏声明式架构、三级级联菜单、5 槽定制弹窗、全屏暗房预览与共享安全视频源路径解析器，不新增插件、不改变既有模型协议或已有 5 项视频工具行为，保持 `FloatingTopPill` API 向下兼容。

### 对标 1：仓内既有 `FloatingTopPill` 与 `injectStyles` 架构

- 来源：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/FloatingTopPill.tsx` 与 `plugins/plugins/omnimux-workflow/src/canvas/injectStyles.ts`
- 固定版本：`e2bebd523`
- 证据引用：`FloatingTopPill.tsx`（`createPortal` + `useCanvasDismissLayer` + `MeasurePillButton`）与 `injectStyles.ts`（`STYLESHEETS` 数组化单点注入）
- 证据等级：source-read
- 许可证核验：仓内自有源码，直接增量扩展并复用现有原语，未复制外部代码。
- 借鉴点：保持单一通用 `FloatingTopPill` 组件与单一 `STYLESHEETS` 注入点；沿用 `useCanvasDismissLayer` 实现 Escape 逐层退出与外部点击不误取消节点选中。
- 不采用及原因：不另起第二套视频专属浮层工具栏组件（已有单测明确禁止维护两份工具栏），也不把新样式追加到已超过 1.3 万行的 `components.css`。
- 反面样本或已知限制：当前 `FloatingTopPill` 仅支持一级 `menuItems`，不支持三级级联子菜单与菜单项分组分割线；本次仅以可选字段增量扩展，避免影响 `TableNode`、`ComfyPage`、`GroupNode` 等调用方。

### 对标 2：LibTV 视频节点悬浮工具栏与自定义弹窗（只读交互观察）

- 来源：https://www.libtv.com/（公开产品页，2026-12-27 实测观察）
- 固定版本：2026-12-27（v1.5.1）
- 证据引用：视频节点顶部胶囊栏、`更多` 级联菜单（`分离音视频>` / `主体消除>`）与「自定义工具栏」5 槽弹窗（支持拖拽排序、移除/添加、恢复默认、取消、保存）
- 证据等级：official-doc
- 许可证核验：闭源产品仅观察交互模型与信息架构，未复制任何代码、图标、配色或文案资产。
- 借鉴点：5 个可钉选高频槽位 + `更多` 级联收纳 + 右侧固定辅助图标（截图、下载、预览）的分层信息架构，显著降低视频节点顶栏拥挤度。
- 不采用及原因：不复制 LibTV 的蓝色装饰渐变背景或积分图标角标，统一遵守本仓 `DESIGN.md` v3.0 中性 L2 浮层与克制减法规范。
- 反面样本或已知限制：LibTV 自定义弹窗仅支持鼠标拖拽调整顺序，对键盘与触控不够友好；本实现同时支持拖拽排序和无障碍上移/下移按钮。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（现状最小改动：继续在 `MaterialNode/index.tsx` 内联堆叠按钮与弹窗） | 初期少建几个文件 | `MaterialNode/index.tsx` 膨胀至 3500+ 行，后续 10 个 PR 极易冲突且无法纯函数单测 | 任意两个功能 PR 同时改动主组件即触发大面积冲突与回归风险 | 放弃 |
| 方案 B（推荐：`shared/videoTools` + `VideoTools/` + `useVideoNodeTools` + `FloatingTopPill` 级联扩展） | 逻辑与视图彻底解耦、可独立单测、后续 10 个 PR 各增一文件零膨胀 | 需在 PR 1 建立注册表、样式文件和 Hook 边界 | 需仔细保持 `FloatingTopPill` 与既有 5 项动作 100% 行为兼容 | 采用 |

### 证伪条件与最小验证

- 推翻条件：`FloatingTopPill` 新增级联子菜单后导致既有 `video-frame-capture` / `pill-overflow` / `canvasDismissLayer` 测试失败，或 `videoTools.css` 触发 `verify:dsw-tokens` / `guard:popover` 违规。
- 最小实验：先跑 `shared/videoTools` 纯逻辑单测和 `FloatingTopPill` 级联交互验证，再在隔离浏览器中实测亮/暗主题与 `390px` 窄屏下的弹窗与三级菜单。
- 原创与许可证声明：本模块全部为仓内原创实现，仅复用 Lucide 既有图标依赖与仓库内共享设计 Token。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/tests/e2e/video-depth-node.e2e.test.mjs` :: `E2E 接线：视频节点胶囊 → 深度视频请求 → 路由 → video_depth 能力`
  - 原断言：直接匹配 `MaterialNode/index.tsx` 中的 `key: 'depth-video'` 与 `t('pill.depthVideo')`。
  - 变更原因：视频节点胶囊声明已迁入单一声明式注册表 `src/shared/videoTools/registry.ts` 并由 `useVideoNodeTools` 统一组装，避免继续向 `MaterialNode/index.tsx` 内联堆叠按钮。
  - 新期望证据：改为校验 `registry.ts` 声明 `id: 'depth-video'` 与 `labelKey: 'pill.depthVideo'`，同时保留 `MaterialNode/index.tsx` 调用 `useVideoNodeTools(`、`handleDepthVideo`、`planVideoDepthProvisioning` 与 `convertVideoToDepth` 的完整接线断言。

- `plugins/plugins/omnimux-workflow/tests/e2e/video-frame-capture.e2e.test.mjs` :: `E2E 接线：片段截图胶囊、Portal 菜单保活、隐藏测量副本隔离与路由注册`
  - 原断言：直接匹配 `MaterialNode/index.tsx` 中的 `key: 'capture-frame'` 及三个子菜单项 key。
  - 变更原因：片段截图及其首帧/当前帧/尾帧子菜单项已迁入 `src/shared/videoTools/registry.ts` 并由 `useVideoNodeTools.tsx` 绑定回调。
  - 新期望证据：改为校验 `registry.ts` 包含 `capture-frame` 及三个子项、`useVideoNodeTools.tsx` 渲染对应子项回调、`MaterialNode/index.tsx` 挂载 `useVideoNodeTools`，并完整保留 Portal 菜单保活、隐藏测量副本隔离、API 与路由注册及禁止冗余成功 Toast 断言。

- `plugins/plugins/omnimux-workflow/tests/toolbar-unified-task-cards.e2e.test.mjs` :: `E2E: 全部 7 个工具栏胶囊按钮均为纯触发器，无禁用态和运行中状态文案`
  - 原断言：在 `MaterialNode/index.tsx` 内逐一正则查找全部 7 个胶囊键（含 5 个视频工具键）并确认无 `disabled` 或运行态文案。
  - 变更原因：5 个视频工具胶囊的声明与渲染已分别迁入 `src/shared/videoTools/registry.ts` 与 `src/canvas/editor/hooks/useVideoNodeTools.tsx`。
  - 新期望证据：保留 `extract-video`、`speech-to-text` 在 `MaterialNode/index.tsx` 的纯触发断言，对 5 个视频工具校验其存在于 `VIDEO_TOOL_REGISTRY`、由 `MaterialNode/index.tsx` 通过 `useVideoNodeTools(` 装配，且 `useVideoNodeTools.tsx` 零 `disabled`、零 `isExtracting|isConverting|extractingMedia|running`，并继续保留 `MaterialNode/index.tsx` 中无旧运行锁状态的断言。

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/extractAudioIsolatedNode.test.mjs` :: `MaterialNode 工具栏提取音频按钮纯触发契约：不禁用、不切换进行中提示`
  - 原断言：在 `MaterialNode/index.tsx` 内切片查找 `key: 'extract-audio'` 对象字面量。
  - 变更原因：提取音频按钮声明与渲染已迁入 `src/shared/videoTools/registry.ts` 与 `src/canvas/editor/hooks/useVideoNodeTools.tsx`。
  - 新期望证据：改为校验 `registry.ts` 声明 `id: 'extract-audio'`、`labelKey: 'pill.extractAudio'`、`iconKey: 'Music'`，`MaterialNode/index.tsx` 调用 `useVideoNodeTools(`，且 `useVideoNodeTools.tsx` 为 `section: 'primary'`、`title: t(def.labelKey)`、零 `disabled:`、零 `isExtractingAudio`。
