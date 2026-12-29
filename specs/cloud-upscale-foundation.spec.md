# Cloud Upscale Foundation Specification

Enable upstream-declared `video_upscale` and `image_upscale` operations across the `omnimux` hub catalog, SubmitGuard, media hosting, and `omnimux-workflow` execution pipeline.

## Scope

- Register `image_upscale` and `video_upscale` in `operation-registry.json` (`promptPolicy: "none"`) and mirror their labels in `operationLabels.ts`.
- Add strict wire payload profiles for `video_upscale` (singular `video_url`, lowercase `resolution` mutually exclusive with `resolution_limit`, optional upscale params only, no `operation` or `prompt`) and `image_upscale` (`operation: "image_upscale"`, uppercase `resolution`, optional `output_format`, no `prompt` / `aspect_ratio` / `size` / `quality`).
- Host singular `video_url` in gateway upload and reference storage preparation.
- Forward upscale parameters through the workflow seam, executor, slot layout table, and ConfigPanel adapters without fabricating synthetic minimum defaults.

## 旧标准变更

- `plugins/plugins/omnimux/src/catalog/contract/schemas/schemas.test.js` :: `schemas modular architecture: exports parity with facade`
  - 原断言：`assert.equal(FacadeSchema.EXPECTED_OPERATION_COUNT, 24);`
  - 理由：本需求在 `operation-registry.json` 中新增 `image_upscale` 与 `video_upscale` 两个云端高清放大操作，操作注册表权威数量由 24 增至 26，对应 `commonSchema.js` 中的 `EXPECTED_OPERATION_COUNT` 同步更新为 26。
  - 新期望证据：`assert.equal(FacadeSchema.EXPECTED_OPERATION_COUNT, 26);` 与 `operation-registry.json` 条目数及 `operation-labels-parity.test.mjs` 一致。

## 回归验证

### 图片超分仅编辑端点路由

- 输入范围：仅声明 `POST /v1/images/edits` 的图片超分模型（如 `volc-image-upscale`）、同时声明 `POST /v1/images/generations` 与 `POST /v1/images/edits` 的双端点模型（如 `nano-banana-3`），以及缺少 `endpoints` 字段的历史缓存快照。
- 性质：运行时契约保留并纳入指纹的 `contract.endpoints` 声明；仅支持 `POST /v1/images/edits` 的图片模型将提交至 `POST /v1/images/edits` 并直接消费同步 `{ created, data: [{ url }] }` 响应，不向 `image_upscale` 注入 `prompt`/`resolution`/`output_format`/`background`；双端点模型继续走 `POST /v1/images/generations`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/upscale-contract.test.js`
- 撤回后失败：在隔离临时副本撤回 `contract.endpoints` 投影与 `taskPathFor` 编辑端点分支后运行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/upscale-contract.test.js`，3 条新增断言均按业务预期失败：`gatewayContractModels` 返回 `undefined` 而非 `[{ name: 'images_edits', method: 'POST', path: '/v1/images/edits' }]`，`taskPathFor` 返回 `'images/generations'` 而非 `'images/edits'`，`executeOmnimuxMedia` 发起 `POST https://api.omnimux.ai/v1/images/generations`。
- 恢复后通过：恢复改动后运行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/upscale-contract.test.js plugins/plugins/omnimux/src/catalog/gateway-contract.test.js`，全部通过（exit 0）。

### 高清放大弹窗多模型切换默认值恢复

- 输入范围：包含多参数超分模型（`nano-banana-3`，默认 `2K` + `png`）与零可选参数超分模型（`volc-image-upscale`）的目录快照，覆盖打开后目录延迟水合、切到零参数模型再切回、以及显式选中输出格式“默认”后目录重渲染。
- 性质：切到零参数模型后隐藏分辨率与输出格式并输出空参数对象；切回带默认分辨率与输出格式的模型后恢复 `2K` 与 `png` 选中态；留在当前模型显式选择输出格式“默认”后，目录重渲染不会覆盖用户的空选意图。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageUpscaleModal.test.mjs`
- 撤回后失败：在隔离临时副本使用改动前的 `ImageUpscaleModal.tsx` 运行 `node --test plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageUpscaleModal.test.mjs`，在 `nano-banana-3` 初始水合/切回时 `data-image-upscale-res="2K"` 的 `aria-pressed` 断言失败（实际 `'false'`，预期 `'true'`）。
- 恢复后通过：恢复改动后同一命令退出码为 0。

## 兄弟路径排查

- 排查 `taskPollPathFor`（`plugins/plugins/omnimux/src/media/vendors/omnimux.js`）：`volc-image-upscale` 在 `POST /v1/images/edits` 返回同步图片 URL，不进入轮询；其同步响应已被 `openai-media.js` 中的 `pickMediaUrl` 直接消费。
- 排查 `ImageCutoutModal.tsx`（`plugins/plugins/omnimux-workflow/src/canvas/editor/components/ImageTools/ImageCutoutModal.tsx`）：智能抠图弹窗已具备多模型切换默认值恢复与延迟水合逻辑（由 `ImageCutoutModal.test.mjs` 覆盖），无需重复修改。
- 排查 `map.js` 与 `execute.js`：提交守卫已对 `image_upscale` 抑制 `prompt` 并省略未声明的可选参数，本地图片路径托管已由 `hostLocalAssetsIfNeeded` 完成，无需再改映射分支。
