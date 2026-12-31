# 图层分离内联工具与多图层媒体输出支持

## 假设

画布图片工具栏「更多」菜单首项此前缺少「图层分离」（`layer_separation`），且底层 `omnimux` 媒体采集链路仅提取单个输出 URL（`pickMediaUrl`），无法把 `layer_decomposition` 接口返回的多张透明图层一次带回给工作流。本 PR 按 #1602 第 8 步在 `omnimux` 与 `omnimux-workflow` 侧补齐完整链路：

1. `omnimux` 契约目录与提交映射新增 `layer_decomposition`（`promptPolicy: "optional"`），`vendors/omnimux.js`、`protocols/openai-media.js`、`collect.js`、`execute.js` 新增多 URL 去重采集并返回 `urls` 数组，兼容既有单 URL 返回。
2. `omnimux-workflow` 新增纯契约（`layerSeparationContract.ts`）、下游分镜组与透明图层卡片规划器（`planLayerSeparationDownstream.ts`）、宿主路由 `/layer-separation`（本地源图校验、逐层下载失败隔离、限制非 `http:`/`https:` 协议与 `image/svg+xml`、项目媒体落盘与容器路径兜底）以及原节点内联编辑器 `ImageLayerSeparationOverlay.tsx`（顶栏 `[× | 图层分离 | 撤销 | 重做]`、居中框选引导、底栏 480px 可选提示词与实时枚举的清晰度档位，无可用模型时显式提示并禁用拆分按钮）。
3. 零居中遮罩弹窗、零重复图片渲染、零硬编码模型 ID 或点数，并让 `image_layer_separation` 卡片复用透明棋盘格背景。

## 证伪方式

1. `plugins/plugins/omnimux/src/media/layer-decomposition.test.js` 验证 `pickMediaUrls` 多源去重排序（含混合回退层级不产生幽灵图层）、`executeOmnimuxImage` 返回 `urls` 以及 `guardSubmit` 对 `layer_decomposition` 的参数映射。
2. `layerSeparationContract.test.mjs` 与 `planLayerSeparationDownstream.test.mjs` 验证实时目录过滤、官方渠道筛选、框选归一化、提示词拼装与多图层下游分组布局（含 `GroupNode` `isCollapsed`/`minWidth`/`minHeight`/`expandedBounds`/`nodeIds`）。
3. `src/workflow/layerSeparation/service.test.mjs` 验证跨源 403 拦截、路径段解码 400、不存在工作区 404、SVG `data:`/私网环回 URL/超大响应/非位图载荷拒绝、请求取消透传、多图层落盘以及单层下载失败隔离。
4. `ImageLayerSeparationOverlay.test.mjs` 验证内联槽位无遮罩渲染、无重复 `<img>`、不可用态禁用提交、框选绘制与撤销重做、清晰度切换、`Escape` 关闭（忽略 `repeat`）与提交参数。
5. `inlineCarrier.test.mjs`、`omnimux` test、`omnimux-workflow` typecheck/build、`verify:dsw-tokens` 与 `corepack pnpm prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划的最后一步，沿用仓内已有的内联工具宿主（`ImageNodeInlineToolHost`）、`imageGenerate` 接缝、`videoToolRoutes` 路由分组及 PRD `04-layer-separation`，不新增外部依赖，不改变 `omnimux-gateway` 协议。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/shared/imageTools/inlineCarrier.test.mjs` :: `isMigratedInlineImageToolMode activates all 11 B-class inline tools by PR 5`
  - 原断言：已迁移内联模式清单为 11 项（不含 `layer_separation`），未检查 `resolveInlineBottomPanelWidth('layer_separation')`。
  - 变更理由：本 PR 新增第 12 个 B 类原节点内联工具 `layer_separation`（底栏宽度 `480`）。
  - 新期望证据：用例更新为 `isMigratedInlineImageToolMode activates all 12 B-class inline tools including layer_separation`，校验 12 项清单及 `resolveInlineBottomPanelWidth('layer_separation') === 480`。
- `plugins/plugins/omnimux/src/catalog/contract/schemas/schemas.test.js` :: `schemas modular architecture: exports parity with facade`
  - 原断言：`assert.equal(FacadeSchema.EXPECTED_OPERATION_COUNT, 26);`
  - 变更理由：本 PR 在 `operation-registry.json` 新增 `layer_decomposition` 操作，操作注册表权威数量由 26 增至 27，对应 `commonSchema.js` 中的 `EXPECTED_OPERATION_COUNT` 及画布镜像 `operationLabels.ts` 同步更新。
  - 新期望证据：`assert.equal(FacadeSchema.EXPECTED_OPERATION_COUNT, 27);` 与 `operation-registry.json` 条目数及 `operation-labels-parity.test.mjs` 一致。

## 回归验证

### 多层级响应混并产生幽灵图层

- 输入范围：包含 `result_data` 与 `results` 并存、以及顶层 `url` 与 `data[]`/`artifacts[]` 并存的供应商响应包。
- 性质：`pickMediaUrls` 仅返回最高优先级非空层级的 URL 集合，不混并回退别名。
- 属性用例：`plugins/plugins/omnimux/src/media/layer-decomposition.test.js`
- 撤回后失败：在临时回退 `ebb0aefe7` 版 `vendors/omnimux.js` 后运行 `node --test plugins/plugins/omnimux/src/media/layer-decomposition.test.js`，返回 `['https://cdn.example/real-1.png', 'https://proxy.example/alias-1.png']`，断言失败（预期仅含 `real-1.png`）。
- 恢复后通过：恢复修复后同一命令 3/3 通过，退出码 0。

### 远程图层下载安全、工作区存在性与取消透传

- 输入范围：不存在的工作区标识、`data:image/svg+xml`、私网/环回地址、超大 `content-length`、非位图字节载荷及下载循环中的 `AbortError`。
- 性质：不存在的工作区在调用生成接缝前返回 404；非位图/SVG/私网/超大响应被拦截且远程请求禁跟随重定向；`AbortError` 原样上抛而非返回 HTTP 200。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/layerSeparation/service.test.mjs`
- 撤回后失败：在临时回退 `ebb0aefe7` 版 `service.ts` 后运行 `node --test src/workflow/layerSeparation/service.test.mjs`，不存在工作区返回 `invalid-source-image`、`data:image/svg+xml` 返回 `ok: true` 写入 `.png`、超大响应触发缓冲、循环中取消返回 HTTP `200`，4 条业务断言失败。
- 恢复后通过：恢复修复后同一命令 6/6 通过，退出码 0。

### 分镜组节点契约与最小尺寸

- 输入范围：包含 3 张结果图层（2 成功 1 失败）的 `planLayerSeparationDownstream` 输入。
- 性质：自动创建的 `group` 节点携带 `selected: true`、`style.zIndex: 0`、`isCollapsed: false`、`minWidth`、`minHeight`、`expandedBounds`、`nodeIds`、`origin` 与 `sourceImageNodeId`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/imageTools/planLayerSeparationDownstream.test.mjs`
- 撤回后失败：在临时回退 `ebb0aefe7` 版 `planLayerSeparationDownstream.ts` 后运行 `node --test src/shared/imageTools/planLayerSeparationDownstream.test.mjs`，`group.selected` 为 `undefined`（预期 `true`），断言失败。
- 恢复后通过：恢复修复后同一命令 2/2 通过，退出码 0。

### 单 URL 轮询返回结构兼容

- 输入范围：轮询完成仅返回单个媒体 URL 的音频与跨安装任务恢复请求。
- 性质：`finishMediaTask` 在仅返回 1 个 URL 时保持 `{ mode, taskId, url }` 既有字段结构，仅在 `urls.length > 1` 时附带 `urls` 数组。
- 原回归：`plugins/plugins/omnimux/src/media/speech.test.js`
- 覆盖边界：原回归与 `task-collect-lifecycle.test.mjs` 均以严格深等校验单 URL 返回对象；修复前两者因新增多余 `urls` 字段失败，修复后均通过，多 URL 返回由 `layer-decomposition.test.js` 覆盖。
