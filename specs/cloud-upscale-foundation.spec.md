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
