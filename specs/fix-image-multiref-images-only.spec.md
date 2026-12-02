# Fix: Multi-Reference Image Generation Emits `vendor.images` Without Legacy `vendor.image`

## 背景与目标

真实线上网关的多图参考生图（`banana-pro` 等 OpenAI 兼容及通用家族接口）明确拒绝同时携带 `images` 与旧版单图字段 `image`（报错 `images 不能与旧版单图字段同时使用`），同时网关上传接口也不托管 `vendor.references`。

本修复统一调整 `plugins/plugins/omnimux/src/catalog/contract/submit-guard/map.js` 的 `mapValidatedPlanToVendor` 映射逻辑：
- Seedream 家族继续保持 `vendor.image` 与 `vendor.image_urls` 映射；
- 非 Seedream 家族在传入 2 张及以上参考图时，只发送 `vendor.images`，省略旧版单图字段 `vendor.image` 与未托管的 `vendor.references`；
- 单图场景继续只发送 `vendor.image`。

## 旧标准变更

- `plugins/plugins/omnimux/src/catalog/contract/submit-guard/gateway-truth-reconciliation.test.js` :: `image multi_reference routes every reference image to vendor.images for OpenAI`
  原断言在 `urls.length > 1` 时同时要求 `mapped.vendorPayload.image === 'https://img1.png'` 与 `mapped.vendorPayload.images === ['https://img1.png', 'https://img2.png']`；线上实测证明多图请求同时携带 `image` 与 `images` 会被上游网关拒绝，因此改为断言 `'image' in mapped.vendorPayload === false`，仅保留 `mapped.vendorPayload.images` 与逻辑层 `logicalPayload`。
- `plugins/plugins/omnimux/src/catalog/contract/submit-guard/gateway-truth-reconciliation.test.js` :: `image multi_reference routes images to vendor.images for Grok`
  原断言同样在 `urls.length > 1` 时同时要求 `mapped.vendorPayload.image === 'https://img1.png'` 与 `mapped.vendorPayload.images`；因真实网关适配器拒绝 `images` 与旧单图字段 `image` 并存，改为断言 `'image' in mapped.vendorPayload === false` 并保留 `mapped.vendorPayload.images` 断言。

## 验证

- `node scripts/workspace-check.mjs --check`
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`
- `node plugins/scripts/verify-fix-regression-test.mjs . origin/main`
- `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/gateway-truth-reconciliation.test.js`
