# 全屏顶层图片预览与就地编辑闭环

关联工单：#1131

## 背景与问题

当前对话区与工作台内的图片预览存在层级受限与编辑链路割裂问题：

1. **工具卡预览困在局部堆叠上下文**：`plugins/plugins/omnimux-viewer/src/client/ViewerCard.tsx` 中的 `Lightbox` 未使用 `createPortal(..., document.body)`，直接挂载在会话消息流（`ConversationRoot` 具备 `z-index: 1` 与裁剪边界）内，放大预览会被左侧导航栏（`z-index: 1100–1200`）、右侧工作台与输入框压住或裁切。
2. **附件预览层级低于导航栏**：`plugins/plugins/omnimux/src/client/attachments/modalStyles.ts` 与 `styles.css` 中 `.omx-att-preview` 为 `z-index: 1000`，仍低于左侧导航栏（`1100–1200`）与 `sidebar-controller`（`100000`）。
3. **缺少就地编辑闭环**：预览图片时无法在全屏内直接复用「图像生成」输入框对当前图片发起涂鸦标注、打点评论或文本提示词编辑，也无法在全屏内查看生成进度与对比编辑版本。

## 已确认范围

- **统一接入入口**：
  1. 工具卡图片（`omnimux-viewer` `ViewerCard`：`display_file` / `read_image`）；
  2. 聊天附件纯图片（`omnimux` `AttachmentTray` / `userMessageAttachmentsEnhancer`；非图片或带 `details`、`textContent`、`fileList`、`audioSrc` 元数据的附件仍走 `AttachmentPreviewModal`，同时提层防遮挡）；
  3. 对话生图尾卡（`assistant-media-tail` 点击图片或图集主舞台开全屏并带同轮图片，悬浮「画布」按钮保持开右侧「图像生成」分栏 `focus: 'split'`，视频项保持开分栏）；
  4. 「图像生成」Tab（`MediaViewerTab` 工具栏补全「全屏预览」按钮）。
- **图下快捷工具条（零假入口）**：仅提供已闭环的两项能力——「标注」（Canvas 画笔自由涂鸦与矩形框选、3 色笔刷、撤销/清空，提交前合成到参考图，跨域污点画布自动降级为原图并附注归一化坐标提示）与「添加评论」（复用 `MediaViewerStore` 打点编号评论并同步提示词）。
- **底部编辑输入框与全屏结果闭环**：复用 `MediaViewerComposer`（新增 `variant="fullscreen-preview"`，隐藏左侧图像/视频模式轨，以居中 `max-width: 680px` 卡片停靠在图下工具条下方），自动将当前预览图绑定至卡槽 1；提交编辑后留在全屏内展示 `GeneratingStateCard` / `FailureCard`（支持重试）与新成图，左侧 1:1 版本缩略图条支持原图与各编辑版本切换对比并继续二改，同时同步写入 `MediaViewerStore` 的 `mediaList`（对齐会话「图像生成」记录）。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在不修改只读上游子模块 `app/deepseek-harness`、不新增跨包 `package.json` 导出或运行时依赖的前提下，统一对话与图像生成 Tab 的顶层全屏图片预览体验，复用现有 `MediaViewerComposer` 与 `MediaViewerStore` 完成就地编辑与版本对比闭环。

### 对标 1：上游共享原图浮层 `ImageLightbox`

- 来源：`app/deepseek-harness/packages/client/ui-primitives/src/client/ImageLightbox.tsx`
- 固定版本：`22a53e17f6`
- 证据引用：`app/deepseek-harness/packages/client/ui-primitives/src/client/ImageLightbox.tsx:56-72` 与 `app/deepseek-harness/packages/client/ui-primitives/src/client/ImageLightbox.module.css:1-54`
- 证据等级：`source-read`
- 许可证核验：上游只读子模块 `app/deepseek-harness`，仅观察 Portal 挂载与焦点恢复模式，未复制代码或视觉资产。
- 借鉴点：使用 `createPortal(..., document.body)` 脱离祖先 transform/filter/z-index 堆叠上下文；打开时记录 `document.activeElement` 并在关闭时恢复焦点；`Escape` 逐级拦截与关闭。
- 不采用及原因：上游 `ImageLightbox` 的 `z-index: 1000` 低于 OmniMux 桌面壳左轨与覆盖层（`1100–1200` 及 `100000`），且只读展示图片、不支持画布涂鸦、打点评论、版本缩略图与底部编辑输入框，因此不能直接套用，需要在 `omnimux-viewer` 内实现专用顶层全屏宿主。
- 反面样本或已知限制：上游组件没有内置多图切换、缩放平移或编辑提交状态机。

### 对标 2：仓内既有 `MediaViewerTab` 与 `MediaViewerComposer`

- 来源：`plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerTab.jsx`
- 固定版本：`aa96bdd79`
- 证据引用：`plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerTab.jsx:1060-1210`、`plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposer.jsx:90-140` 与 `plugins/packages/client-shared/src/media-viewer-store.js:113-220`
- 证据等级：`source-read`
- 许可证核验：本仓自有插件源码（`omnimux-client` 同一仓库），通过模块抽取复用而非复制第三方代码。
- 借鉴点：复用既有 `MediaViewerStore`（评论打点、缩略图切换、跨图锁定缩放、`mediaList` 持久化）与 `MediaViewerComposer`（模型目录、渠道参数、参考图卡槽、提示词拼装与 `/omnimux/api/media/generate` 直连提交），保证工具卡/附件/尾卡/画布四处编辑语义一致。
- 不采用及原因：不复制第二套模型选择器或生图表单，也不让全屏预览在未打开时预先挂载 `MediaViewerComposer`（避免冷启动无效拉取模型目录及破坏 `viewer-card` 离线验收入口）。
- 反面样本或已知限制：既有的 `MediaViewerTab` 内嵌于右侧分栏，无法覆盖全视口；其 `materializeAssetFile` 仅接受带 `.file` 对象的本地上传或远端 URL，无法直接物化无 `.file` 的 `blob:` 预览图，且 `MediaViewerComposer` 切换原图若仅展开旧槽位对象容易残留上一张图的 `localPath`/`mime`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅给 `Lightbox` 加 Portal 和提高 `z-index`） | 改动行数最少，可快速解决遮挡 | 无法在预览内就地编辑、涂鸦标注、打点评论或查看生成进度与新版本，未满足用户核心诉求 | 用户点击对话图想局部改图时仍需跳出预览再手动搬运参考图 | 放弃 |
| 方案 B（新建独立全屏编辑宿主 `FullscreenImagePreview` + 复用 `MediaViewerComposer` + 扩展 `MediaViewerStore` 非持久化全屏态） | 彻底脱离局部堆叠上下文，统一 4 大入口体验，零复制模型/提交逻辑，编辑结果原地对比且同步画布 | 需抽取 `direct-submit.js` 处理无 `.file` 的 `blob:` 预览图物化，并处理跨域 Canvas 污点降级 | 若 `open === false` 时提前挂载输入框会产生多余请求，通过条件渲染早退规避；跨域图片若服务器禁 CORS 则退回原图 + 归一化坐标提示 | 采用 |

### 证伪条件与最小验证

- 推翻条件：① 在包含 `nav-rail (z-index: 1200)`、`ConversationRoot (z-index: 1)`、`sidebar-controller (z-index: 100000)` 的真实桌面壳 DOM 中，打开全屏预览后 `elementFromPoint` 未命中 `.omx-fp-overlay`；② `MediaViewerComposer` 在 `fullscreen-preview` 模式下提交 `blob:` 或带涂鸦合成图被前端校验拦截或请求体缺失参考图；③ `viewer-card` 离线 QA 因新增导入失败或产生控制台错误。
- 最小实验：先交付仓外高保真 HTML 演示并在亮/暗主题与 `1440x900` / `390x844` 实看，再运行真实 Chromium E2E（覆盖 `elementFromPoint`、标注绘制/合成、评论打点、mock 提交与双向证伪）。
- 原创与许可证声明：全部交互、样式与 Canvas 矢量合成代码均为本仓原创实现，严格复用 OmniMux `DESIGN.md` 与宿主语义 Token，未复制第三方代码或视觉资产。

## 假设

1. 将全屏预览挂载为 `document.body` 下的 Portal（`z-index: 2147482500`、`-webkit-app-region: no-drag`），并将 `AttachmentPreviewModal` 提层至 `z-index: 2147482400`，可确保所有图片预览与非图片附件预览均位于左轨（`1100–1200`）、对话流（`1`）、右侧工作台与悬浮控件（`100000`）之上，且不遮挡后续顶层系统 Toast 与菜单（`2147483000+`）。
2. 在 `MediaViewerStore` 中维护非持久化的 `fullscreenPreview` 状态切片与 `hostCount` 引用计数，并在 `updateMedia(id, patch)` 时镜像更新 `fullscreenPreview.items`，可让 `runGenerationTask` 无改造同时驱动全屏预览与「图像生成」Tab 的生成态、失败重试态和完成态，同时避免刷新页面误弹全屏。
3. 将 `materializeAssetFile` 抽取到 `direct-submit.js` 并支持把无 `.file` 对象的 `blob:` 图片 URL 转码为 Base64 Data URL，同时对 `MediaViewerComposer` 放行 `isCanvasModel && url.startsWith('blob:')` 提交校验，可让 `ViewerCard` 持久化附件和聊天原生附件无缝进入 `/omnimux/api/media/generate` 编辑链路。
4. 在 `FullscreenImagePreview` 关闭态直接返回 `null`（不渲染 `MediaViewerComposer`），可保持零空闲模型目录请求与 `viewer-card-qa-entry.mjs` 兼容。

## 证伪方式

1. **真实 Chromium 堆叠命中与几何验收**：在加载宿主真实样式与构建产物的无头 Chromium 中构造包含 `nav-rail (z-index: 1200)`、`ConversationRoot (z-index: 1)`、`sidebar-controller (z-index: 100000)` 与右侧栏的桌面壳 DOM，在亮/暗双主题及 `1440x900`、`768x900`、`390x844` 视口下验证：
   - 点击 `ViewerCard` 图片后 `.omx-fp-overlay` 挂于 `document.body`、覆盖 `100vw × 100vh`，视口关键点 `elementFromPoint` 全部命中全屏浮层内部而非被侧栏或工作台遮挡；
   - 顶栏（缩放下拉打开态、打开、下载、在画布打开、关闭）、图下工具条（标注画笔/矩形绘制与撤销清空、添加评论落点与同步提示词）、居中编辑框（自动绑定当前预览图且无左侧图像/视频模式轨）无重叠、无横向溢出；
   - 提交编辑请求体真实携带参考图（含画笔合成图 `data:image/...`），全屏内展示生成进度并切换至新成图，左侧缩略图条支持原图与新版本对比切换，且 `mediaList` 同步包含新成图。
2. **双向证伪**：临时撤回 Portal / `z-index` 顶层修复后重跑真实浏览器 E2E，验证 `elementFromPoint` 命中与覆盖范围断言真实失败；恢复修复后全量单测、E2E 与静态门禁全部通过。
3. **契约与静态门禁**：执行 `build:all`、`@omnimux/client-shared` 与 `omnimux-viewer` 的 `typecheck` / `check` / `test`、`verify:stages`、`guard-no-transparent-popover`、`verify-dsw-tokens`、`verify-decision-research`、`verify-tracked-media`、`verify-anti-slop`、`bundle-lock` / `workspace-check`。

## 验收标准

- **AC-1（全屏顶层零遮挡）**：从 `ViewerCard`、聊天纯图片附件、对话生图尾卡、「图像生成」Tab 打开图片时，预览均挂在 `document.body` 顶层（`z-index: 2147482500`），覆盖全视口不被左轨、右栏、输入框或 `sidebar-controller` 遮挡；非图片或带元数据附件的 `AttachmentPreviewModal` 层级提升至 `2147482400`。
- **AC-2（统一入口与兜底）**：对话生图尾卡点击图片/图集主舞台打开全屏（含同轮图片），悬浮「画布」按钮保持打开右侧分栏（`focus: 'split'`）；视频尾卡与无全屏宿主时安全回退到原有分栏或 Portal 版 `Lightbox`。
- **AC-3（图下工具条真实闭环）**：图下悬浮胶囊只含「标注」（画笔/框选、3 色、撤销/清空）与「添加评论」（打点编号、输入/删除/清空），标注可真实合成进参考图，跨域污点画布显式降级为原图 + 归一化坐标提示。
- **AC-4（就地编辑与版本对比）**：底部居中复用 `MediaViewerComposer`（无左侧模式轨），自动绑定当前预览图到卡槽 1；支持 `blob:` 预览图物化提交，生成期间留在全屏显示 `GeneratingStateCard` / 失败重试，完成后追加至左侧版本缩略图条并同步至当前会话 `mediaList`。
- **AC-5（键盘、焦点与关闭安全）**：打开保存焦点、关闭恢复焦点；`Escape` 按「草稿评论 → 标注/评论模式 → 缩放菜单 → 关闭全屏」逐级退出；标注态 `Cmd/Ctrl+Z` 撤销；拖拽平移或画笔松手不误触遮罩关闭。
- **AC-6（双主题与多视口）**：亮/暗双主题、`1440x900` / `768x900` / `390x844` 视口下文案可读、对比度合格、浮层不透底、无横向溢出。
- **AC-7（无回归与零副作用）**：`open === false` 时不渲染 `MediaViewerComposer`、不触发空闲模型目录请求；`locales.ts` 中英文键严格对称。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/attachments/assistantMessageMediaEnhancer.test.ts` :: 图片尾卡点击断言
  - 原断言：点击图片尾卡始终调用 `openWorkbench({ tabId: 'omnimux:media-viewer', focus: 'split' })`。
  - 变更理由：按已确认范围 A1，当全屏预览宿主已挂载（`hasFullscreenHost() === true`）时，点击图片尾卡/主舞台改开全屏顶层预览并带同轮图片，悬浮「画布」按钮与视频项仍走 `focus: 'split'`，无全屏宿主时仍回退 `focus: 'split'`。
  - 新期望证据：补充双分支用例分别覆盖有宿主（开全屏、不调 `openWorkbench`；点「画布」按钮仍调 `openWorkbench({ tabId: 'omnimux:media-viewer', focus: 'split' })`）与无宿主（回退 `openWorkbench` 分栏）。
- `plugins/plugins/omnimux/src/client/attachments/breakdown-priority.e2e.test.js` :: `AC-2`
  - 原断言：点击普通生成图片尾卡打开右侧分栏。
  - 变更理由：无全屏宿主场景仍保持打开右侧分栏（行为不变），若挂载宿主则开全屏预览。
  - 新期望证据：保留无宿主分栏断言，在 `fullscreen-image-preview.e2e.test.js` 覆盖有宿主全屏路径。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `MediaViewerComposer 模特原图注入增加空 URL 阻断防污染契约`
  - 原断言：校验 `MediaViewerComposer.jsx` 中精确字符串 `if (!expectedUrl) {`。
  - 变更理由：全屏预览模式允许将本地 `blob:` 原图作为 `effectiveUrl` 注入 Slot 1 并于提交前物化，分支守卫更新为 `if (!effectiveUrl) {`，但仍保留 `const rawUrl = activeItemUrl || ''` 与 `const expectedUrl = isAllowedReferenceUrl(rawUrl) ? rawUrl : ''` 的严格校验。
  - 新期望证据：测试断言接受 `if (!effectiveUrl) {` 并继续核验 `expectedUrl` 的 `isAllowedReferenceUrl` 校验与空值清理分支。
- `plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js` :: `审秋毫 12 项整改专项闭环验证`
  - 原断言：直接读取 `MediaViewerTab.jsx` 中的 `materializeAssetFile` 函数体源码字符串进行校验。
  - 变更理由：`materializeAssetFile` 与直连提交逻辑已抽取到共享模块 `direct-submit.js` 供 `MediaViewerTab` 与 `FullscreenImagePreview` 复用，避免双端逻辑漂移。
  - 新期望证据：测试改为读取 `direct-submit.js`（及 `MediaViewerTab.jsx` 复用点），保留全部 `asset.type === 'image'` 与 `5MB` 安全边界断言。
- `plugins/plugins/omnimux-viewer/src/media-viewer/viewer-generation-recovery-3054.test.js` :: `real Tab rejection releases composer lock and retains draft for a subsequent accepted attempt`
  - 原断言：从 `MediaViewerTab.jsx` 源码切片构造 `handleDirectSubmit` 执行验证。
  - 变更理由：直连提交流程已抽取至共享模块 `direct-submit.js` 的 `submitDirectMediaGeneration`，`MediaViewerTab.jsx` 与 `FullscreenImagePreview.jsx` 共同调用该函数。
  - 新期望证据：测试直接导入 `submitDirectMediaGeneration`（注入 `materializeImpl`）验证拒绝后释放锁并保留草稿的完整行为。
- `plugins/plugins/omnimux-viewer/src/media-viewer/viewer-generation-recovery-3054.test.js` :: `real composer asynchronous double click produces one task and clears only accepted draft`
  - 原断言：从 `MediaViewerTab.jsx` 源码切片构造 `handleDirectSubmit` 执行验证。
  - 变更理由：直连提交流程已抽取至共享模块 `direct-submit.js` 的 `submitDirectMediaGeneration`，避免双端实现重复。
  - 新期望证据：测试直接导入 `submitDirectMediaGeneration` 验证异步双击只产生一个任务且仅清理已接受草稿。
- `plugins/plugins/omnimux-viewer/src/media-viewer/viewer-generation-recovery-3054.test.js` :: `real composer asynchronous double click produces one task and preserves newer draft`
  - 原断言：从 `MediaViewerTab.jsx` 源码切片构造 `handleDirectSubmit` 执行验证。
  - 变更理由：直连提交流程已抽取至共享模块 `direct-submit.js` 的 `submitDirectMediaGeneration`，避免双端实现重复。
  - 新期望证据：测试直接导入 `submitDirectMediaGeneration` 验证异步双击只产生一个任务且保留提交期间新输入的草稿。

## 回归验证与双向证伪

- **输入范围**：包含 `nav-rail (z-index: 1200)`、`ConversationRoot (z-index: 1)`、`right-panel (z-index: 40)`、`sidebar-controller (z-index: 100000)` 的桌面壳 DOM，以及 `1440x900` / `390x844` 亮暗双主题。
- **性质**：点击 `ViewerCard` 图片打开的全屏预览挂于 `document.body` 顶层，视口四个关键探测点（左轨、顶中 `sidebar-controller`、右侧栏、底部）`elementFromPoint` 均命中 `.omx-fp-overlay` 内部，打点评论同步提示词、画笔标注合成入槽、编辑提交携带参考图 `data:image/` 并更新版本缩略图与 `mediaList`。
- **撤回后失败**：临时将 `.omx-fp-overlay` `z-index` 从 `2147482500` 降为 `1` 后运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/fullscreen-image-preview.e2e.test.js`，退出码 `1`，报错 `AssertionError [ERR_ASSERTION]: Overlay must capture hits over nav-rail, right-panel, and sidebar-controller`（实测 `[false, false, false, true]`，预期 `[true, true, true, true]`）。
- **恢复后通过**：恢复 `z-index: 2147482500` 后重跑全部构建、单测、浏览器 E2E 与静态门禁（见 PR 验收记录）。
