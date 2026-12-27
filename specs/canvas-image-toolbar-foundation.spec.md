# 图片节点工具栏底座、自定义工具栏、全屏预览与旋转

## 假设

1. 现有 `MaterialNode/index.tsx` 已超过 2500 行，若将所有图片节点工具逻辑与 UI 直接写入该文件会显著增加维护风险；通过新建 `src/shared/imageTools/` 纯逻辑层与 `src/canvas/editor/components/ImageTools/` 组件层，并仅在 `MaterialNode` 挂接 `useImageNodeTools` 与 `ImageToolsOverlayHost`，可将 `MaterialNode` 净增量控制在 35 行以内。
2. `FloatingTopPill` 在不破坏现有视频、音频、文本节点行为的前提下，扩展可选的 `subItems`、`customSubContent`、`dividerBefore`、`menuCustomContent`，即可承载图片工具栏的多级菜单与自定义网格选择器，同时保持所有 Portal 浮层具备不透明语义背景并满足 `guard:popover`。
3. 顺时针旋转 90 度可通过浏览器 Canvas 2D 零依赖完成，复用现有 `importMediaBytes` 将 PNG 字节流安全落盘至当前项目 `assets/imported/` 并派生连线的下游 `material(image, import)` 节点，源节点状态全程不被修改。

## 证伪方式

1. `MaterialNode/index.tsx` 净增行数超过 40 行，或新增 `src/shared/imageTools/*` 模块反向引入 React / DOM 导致 `node --test` 失败。
2. `FloatingTopPill` 新增二级菜单在亮/暗主题出现透明背景透底、视口溢出裁切或破坏原有视频「片段截图」下拉行为（由 `guard:popover`、单测与隔离浏览器验证）。
3. `resolveImageEditModel` 硬编码具体模型 ID，或对缺少 `image_to_image` / `multi_reference` 能力的目录仍返回非空结果。
4. 旋转操作修改了源图片节点的 `executionStatus` / `mediaUrl`，或在跨域污染报错时留下永久 `running` 的下游节点。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：为 `omnimux-workflow` 无限画布图片节点建立可扩展工具栏子系统（`shared/imageTools` + `components/ImageTools`），支持 5 槽位自定义固定工具栏、二级 Portal 子菜单、全屏灯箱预览与本地 Canvas 2D 旋转 90 度派生节点；要求 `MaterialNode` 净增量不超过 40 行、全部色彩消费宿主语义 Token、不引入新运行时依赖。

### 对标 1：LibTV 无限画布图片节点工具栏

- 来源：LibTV 公开 Web 产品（`https://www.libtv.com`）
- 固定版本：2026-12-27 实机观察版本（Web v1.5.1）
- 证据引用：https://www.libtv.com（Issue #1252 记录的画布图片节点选中态悬浮胶囊工具栏、`更多` 二级菜单与「自定义工具栏」5 槽位配置弹窗实机观察）
- 证据等级：local-run
- 许可证核验：闭源商业产品，仅观察交互模式与信息架构，未复制任何代码、图标或视觉资产
- 借鉴点：将高频工具收拢于 5 个可自定义固定槽位，低频与分类工具收拢于 `更多` 二级菜单，右侧固定旋转、预览、下载、会话等通用图标；自定义弹窗提供所见即所得的 5 槽位排序与一键恢复默认。
- 不采用及原因：不照搬 LibTV 的服务端专用 Topazlabs 超分、图层分离与付费抠图入口（当前上游网关无对应 API 且不要求用户强依赖 GPU），也不引入 Mantine UI 运行时依赖，沿用本仓 `dsh-ui-kit` 与 `FloatingTopPill` 体系。
- 反面样本或已知限制：LibTV 在弹出二级模态或触发某些派生操作后，画布节点可能发生未预期缩放或需要手动清理临时节点；本实现坚持源节点零侵入与独立下游排布。

### 对标 2：Excalidraw / React Flow 工具注册表与命令分发模式

- 来源：仓内现有 `omnimux-workflow` 视频工具栏架构与 [FloatingTopPill.tsx](../plugins/plugins/omnimux-workflow/src/canvas/editor/components/FloatingTopPill.tsx)
- 固定版本：本仓基准提交 `e2bebd523`（2026-12-27）
- 证据引用：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/nodeMediaOperations.ts` 与 `plugins/plugins/omnimux-workflow/src/canvas/editor/utils/planVideoFrameCaptureDownstream.ts`
- 证据等级：source-read
- 许可证核验：Apache-2.0（本仓自有代码与模式复用，未引入第三方源码或新运行时依赖）
- 借鉴点：复用「源节点永不置为 running/error，新建右侧无重叠下游节点并在父分组内自动扩展包围盒」的成熟模式，并将纯图规划函数抽离至无 React 依赖的 `shared/` 目录以便 `node --test` 直接校验。
- 不采用及原因：不把图片工具继续塞入 `MaterialNode/index.tsx` 或 `nodeMediaOperations.ts` 形成新的超大文件；通过声明式注册表 `shared/imageTools/registry.ts` 按 PR 增量挂载。
- 反面样本或已知限制：既有 `MaterialNode/index.tsx` 达 2511 行，继续内联 UI 状态与 Canvas 处理会加重重渲染与评审成本。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动，直接写入 `MaterialNode/index.tsx`） | 初期少建几个文件 | 叠加 12 个模块后单文件将突破 5000 行，难以评审、测试和隔离重渲染 | 多工具并存时状态串扰且单测无法脱离 React 覆盖核心算法 | 放弃 |
| 方案 B（推荐方案：`shared/imageTools/` 纯逻辑 + `components/ImageTools/` UI + 声明式注册表 + `FloatingTopPill` 二级菜单） | 职责清晰、单文件体量可控、纯逻辑可离线单测、后续 11 个 PR 可低冲突增量注册 | 首期需设计统一类型与扩展 `FloatingTopPill` 浮层契约 | 若样式忘记注册到 `injectStyles.ts` 会导致生产包缺样式，故需在验证步骤与测试中显式校验 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若扩展 `FloatingTopPill` 导致既有视频/文本节点测试回归，或 `importMediaBytes` 无法在画布上下文落盘 Canvas 2D 生成的 PNG Blob，则停下重审浮层或落盘契约。
- 最小实验：先在仓外构建覆盖亮/暗主题、自定义 5 槽位弹窗、灯箱预览与二级菜单的交互 HTML 演示完成浏览器验证，再在工作树通过 `build:all`、`typecheck`、`test`、`guard:popover`、`test:ui` 与隔离画布 harness 验证。
- 原创与许可证声明：全部源码、样式、图标调用（`lucide-react`）与文案均为本仓原创实现，未复制第三方闭源或开源代码及视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/materialNodeReplaceState.test.mjs` :: `MaterialNode 契约：顶部操作栏（pillActions）在生成状态下不提供 replace-media`
  原因：图片节点顶部工具栏 `pillActions` 构造迁移至 `ImageTools/useImageNodeTools.ts`，原正则断言改为同时校验 `MaterialNode/index.tsx` 传入 `isGenerating` 与 `useImageNodeTools.ts` 在 `isGenerating` 时提前返回并阻断 `replace-media`，门禁约束严格不减弱。

## 回归验证

### 工具栏评审发现防御修复

- 输入范围：图片节点工具栏悬浮胶囊（展开或溢出菜单状态）、Canvas 2D 图片旋转导出、下游云端生图启动Promise、灯箱滚轮与快捷键事件、同帧连击旋转与预览地址清空。
- 性质：`handleOpenSubmenu` 仅在 `if (!visible) return null;` 之前声明 1 次且 3 个菜单 Portal 共用 `portalContainer`；`blob:` 对象地址仅在 `canvasToPngBlob` 完成后的 `finally` 释放且清空画布尺寸；`startNodeExecution` 拒绝被 `.catch()` 转发给 `onError`；灯箱滚轮使用 `{ passive: false }` 并阻止 `+`/`=`/`-`/`0` 快捷键冒泡；旋转使用 `rotatingRef` 锁防止同帧重入，并在 `previewUrl` 清空时自动退出灯箱。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs`
- 撤回后失败：核对修复前提交 `2cd5be615`，`FloatingTopPill.tsx` 含 3 处 `const handleOpenSubmenu = useCallback`（预期为 1）、`imageCanvasProcessor.ts` 第 33 行在 `canvasToPngBlob` 前即调用 `URL.revokeObjectURL(objectUrl)`、`derivedImageNodeRunner.ts` 含 0 处 `.catch(`（预期 ≥ 1），业务契约断言不成立。
- 恢复后通过：运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/imageToolbarFoundation.test.mjs`，5/5 用例全部通过，退出码为 0。
