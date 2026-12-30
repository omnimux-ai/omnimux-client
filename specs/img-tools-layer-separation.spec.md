# 图层分离内联工具与多图层媒体输出支持

## 假设

画布图片工具栏「更多」菜单首项此前缺少「图层分离」（`layer_separation`），且底层 `omnimux` 媒体采集链路仅提取单个输出 URL（`pickMediaUrl`），无法把 `layer_decomposition` 接口返回的多张透明图层一次带回给工作流。本 PR 按 #1602 第 8 步在 `omnimux` 与 `omnimux-workflow` 侧补齐完整链路：

1. `omnimux` 契约目录与提交映射新增 `layer_decomposition`（`promptPolicy: "optional"`），`vendors/omnimux.js`、`protocols/openai-media.js`、`collect.js`、`execute.js` 新增多 URL 去重采集并返回 `urls` 数组，兼容既有单 URL 返回。
2. `omnimux-workflow` 新增纯契约（`layerSeparationContract.ts`）、下游分镜组与透明图层卡片规划器（`planLayerSeparationDownstream.ts`）、宿主路由 `/layer-separation`（本地源图校验、逐层下载失败隔离、限制非 `http:`/`https:` 协议与 `image/svg+xml`、项目媒体落盘与容器路径兜底）以及原节点内联编辑器 `ImageLayerSeparationOverlay.tsx`（顶栏 `[× | 图层分离 | 撤销 | 重做]`、居中框选引导、底栏 480px 可选提示词与实时枚举的清晰度档位，无可用模型时显式提示并禁用拆分按钮）。
3. 零居中遮罩弹窗、零重复图片渲染、零硬编码模型 ID 或点数，并让 `image_layer_separation` 卡片复用透明棋盘格背景。

## 证伪方式

1. `plugins/plugins/omnimux/src/media/layer-decomposition.test.js` 验证 `pickMediaUrls` 多源去重排序、`executeOmnimuxImage` 返回 `urls` 以及 `runSubmitGuard` 对 `layer_decomposition` 的参数映射。
2. `layerSeparationContract.test.mjs` 与 `planLayerSeparationDownstream.test.mjs` 验证实时目录过滤、官方渠道筛选、框选归一化、提示词拼装与多图层下游分组布局。
3. `src/workflow/layerSeparation/service.test.mjs` 验证跨源 403 拦截、多图层落盘以及单层下载失败隔离。
4. `ImageLayerSeparationOverlay.test.mjs` 验证内联槽位无遮罩渲染、无重复 `<img>`、不可用态禁用提交、框选绘制与撤销重做、清晰度切换、`Escape` 关闭（忽略 `repeat`）与提交参数。
5. `inlineCarrier.test.mjs`、`omnimux` test、`omnimux-workflow` typecheck/build、`verify:dsw-tokens` 与 `corepack pnpm prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划的最后一步，沿用仓内已有的内联工具宿主（`ImageNodeInlineToolHost`）、`imageGenerate` 接缝、`videoToolRoutes` 路由分组及 PRD `04-layer-separation`，不新增外部依赖，不改变 `omnimux-gateway` 协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs` :: `isMigratedInlineImageToolMode activates all 11 B-class inline tools by PR 5`
  - 原断言：已迁移内联模式清单为 11 项（不含 `layer_separation`），未检查 `resolveInlineBottomPanelWidth('layer_separation')`。
  - 变更理由：本 PR 新增第 12 个 B 类原节点内联工具 `layer_separation`（底栏宽度 `480`）。
  - 新期望证据：用例更新为 `isMigratedInlineImageToolMode activates all 12 B-class inline tools including layer_separation`，校验 12 项清单及 `resolveInlineBottomPanelWidth('layer_separation') === 480`。
