# 网关契约适配：`openai_video` 多模态槽位、`billing_quote` 结构化报价与 `display_name` 回退

- 客户端追踪 [#715](https://github.com/omnimux-ai/omnimux-client/issues/715)
- 网关基线：生产发布 `v1.0.0-rc.44+omnimux.20261206.g1a6c65e6a26d`（提交 `1a6c65e6a26dfafbce58d4c5006d67aed216de8c`），对应网关 `CONTRACT.md` §6.8（`billing_quote`）与 §6.9（`effective_video`），固定样例 `seedance-openai-catalog.json`（SHA-256 `d17280e6cd992700aa9f3694671c918240cd65ea8609f72a603618840ab9c643`）。

## 范围与方案

1. **适配 `openai_video` 协议白名单与变体约束继承（P0）**
   - 在 `gateway-contract.js` 扩展 `OPENAI_VIDEO_OPERATIONS`（新增 `first_last_frame`）、`OPENAI_VIDEO_PARAMETERS`（新增 `resolution`）与 `transportConsumesSlot()`（放行 `first_last_frame` `last_frame`、及 `video_multi_ref` 下的 `reference_videos`/`reference_audios`），保持 `end_frame`、`video_edit`、`video_extend`、`document_to_video`、`webpage_to_video`、`source` 视频及 `sound` 在 `openai_video` 下 fail-closed。
   - 在 `effectiveVideoOperations()` 中为变体补齐同模型 `contract.operations` 对应操作/槽位上声明的 `output.formats` 与上传限制（`allowedMimes`、`maxSizeMb`、时长上限等），仅填补缺失项，绝不继承或放宽 `min`、`max`、`required`、`role`、`source`、`parameters`、`modeKind`。
   - 在 `@omnimux/generation-capabilities`（及重构建的 `omnimux/lib/generation-core.js`）补齐常见 MIME 别名等价归一化（`audio/mp3` ↔ `audio/mpeg`、`audio/x-wav` ↔ `audio/wav`、`audio/x-m4a` ↔ `audio/m4a`、`image/jpg` ↔ `image/jpeg`、`video/mov` ↔ `video/quicktime`），避免变体继承 `audio/mpeg` 后拦截探针归一化的 `audio/mp3` 上传。
   - 核查并强化 `submit-guard/map.js` 的帧输入/参考数组互斥守卫（覆盖 `videoGenerate` 的单图 `image` 与参考数组 `images`），确保与 `POST /v1/videos` 网关解码器完全一致且不破坏 `imageGenerate` 与旧 `muse-video` 非受管路径。
2. **接入 `billing_quote` 结构化报价（P0）**
   - `snapshot.js` 校验并标准化 `row.billing_quote` 至 `model.billingQuote`（支持 `fixed`、`linear`、`tiered`、`token`、`dynamic`，保留 `fixed(0)` 的 `0` 值），并在 `stripPresentationBrandFields()` 中剥离 `billingQuote` 使其不污染能力指纹 `snapshotContentDigest`，同时保留在 `snapshotPresentationDigest` 与 `assertEffectiveVideoRouteCurrent` 价格防漂移校验中。
   - `pricing-calculator.js` 优先消费 `billingQuote`（按 `groups[wireGroup]` 命中，缺省按 `base_usd * ratio` 兜底），覆盖 `fixed` / `linear` / `tiered`（支持维度精准匹配与多档区间 `pointsRange`）/ `token`（词元费率说明）/ `dynamic`（动态计价说明），并在 `channelGroups.js`、`diff.js`、`channelGroups.ts` 与定价门禁脚本中同步透传与校验。
3. **修复缺省或 raw-slug `display_name` 短路（P1）**
   - `snapshot.js` 仅在 `display_name`（或不同于 `id` 的 `model_name`）非空且不等于 `id` 时写入 `displayName`；`gateway-contract.js` 在 `displayName === id` 时不触发 `(effectiveVideo && displayName)` 短路，正常回退至 `localModel?.label` 或 `humanizeId(id)`。
4. **夹具与全量 69 模型线上快照回归**
   - 固定 `seedance-openai-catalog.json` 样例（SHA-256 校验），更新相关单测及 `gateway-video-group-contract.test.js`，并对实时 `GET https://omnimux.ai/api/pricing`（69 个模型）执行全流程回归核查。

## 假设

1. 线上网关 `/api/pricing`（`pricing_version: model-group-display-v1`）下发的 `billing_quote` 严格遵循网关 `CONTRACT.md` §6.8 规范，`seedance-2-5` 及其他模型的 `effective_video` 严格遵循 §6.9 规范，且 `POST /v1/videos` 解码器接受 `duration`、`resolution`、`aspect_ratio`、`image`、`image_with_roles`、`images`、`video_urls`、`audio_urls`。
2. `bundled/pricing.json` 随包兜底快照在本轮保持不动，使得既有的随包 P1b 离线门禁与历史快照用例维持确定性回归；同时当任意快照包含 `billing_quote` 或 `effective_video`（如新固定样例与线上实时快照）时，新契约路径全量生效。
3. 将 `billingQuote` 移出 `snapshotContentDigest`、保留于 `snapshotPresentationDigest` 与 `catalog.fingerprint`（经 `channelGroups[].pricing`），可以在纯结构化报价投影调整时不触发能力指纹 `stale_fingerprint`，同时在真实费率或分档价格变化时继续触发目录刷新与提交前价差拦截。

## 证伪方式

1. 若 `gateway-contract.js` 误放行 `openai_video` 下不支持的操作（如 `video_edit`、`video_extend`、`end_frame`）或变体错误继承了 `contract.operations` 的宽 `max` / `parameters`，新增的 fail-closed 契约单测将直接失败。
2. 若对 `seedance-openai-catalog.json`（SHA-256 `d17280e6cd992700aa9f3694671c918240cd65ea8609f72a603618840ab9c643`）或实时 `https://omnimux.ai/api/pricing` 运行 `normalizePricingPayload → buildModelCatalog → gatewayPricingBlock → guardSubmit → executeOmnimuxVideo` 时，仍出现 28 变体丢失、`≤1 图` 退化、`Seedance 2.5` 退化为 raw ID `seedance-2-5`、53 个可报价模型未出价/区间或误报 `0 积分`，说明适配不完整。
3. 若修改破坏了旧有随包快照门禁（`verify:model-contracts`、`verify:group-pricing`、`verify:cross-plugin-models`、`catalog:snapshot:check`、`test:gates`），对应 CI 门禁将直接报错阻断合入。

## 回归验证

### 分层报价负倍率拒算与折前单价展示（pricing-calculator）

- 输入范围：包含 `fixed` / `linear` / `tiered` / `token` 的 `billing_quote`，覆盖正常倍率、显式负倍率（`-1` / `-0.5`）及带折扣的 `tiered` 分组（如 `gpt-image-2.6@vip`，倍率 `0.5`，2K 基准价 `0.039 USD`、组价 `0.0195 USD`）。
- 性质：显式或快照中出现负数倍率时 `resolveBillingQuote` / `gatewayPricingBlock` 必须 fail-closed（`pointsEstimate === null` 且 `tokenRates` 不落回原组），`describeModelBilling` 在展示 `分组倍率 ×ratio` 前只将未折算 `base_usd` 标为 `网关单价`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/pricing-calculator.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux/src/catalog/pricing-calculator.js` 至 `d44c7107` 后运行 `node --test plugins/plugins/omnimux/src/catalog/pricing-calculator.test.js`，`resolves all 5 structured billing_quote kinds, dimensions, group fallbacks, and fixed(0)` 第 254 行断言失败：实际输出 `'按张计费，网关单价 0.0195 USD/张，线路「vip」分组倍率 ×0.5 ≈ 0.2 积分/张'`，预期 `'按张计费，网关单价 0.039 USD/张，线路「vip」分组倍率 ×0.5 ≈ 0.2 积分/张'`（7 passed=6, failed=1，退出码 1）。
- 恢复后通过：恢复修复并重跑 `node --test plugins/plugins/omnimux/src/catalog/pricing-calculator.test.js`，7/7 全通过（含负数倍率 `fixed` / `tiered` / `token` 全量 fail-closed 断言），退出码 0。

### 必填空枚举视频变体 fail-closed（gateway-contract）

- 输入范围：挂在 `effective_video.groups` 下、使用 `openai_video` 协议且参数声明 `type: 'enum', required: true, enum: []`（无 `fixed`）的畸形视频变体。
- 性质：`effectiveVideoOperations()` 必须在过滤参数阶段识别无有效枚举域的必填 `enum` 并整条丢弃该变体，不得静默保留无该必填参数的伪可执行操作。
- 属性用例：`plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux/src/catalog/gateway-contract.js` 至 `d44c7107` 后运行 `node --test plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`，`seedance openai_video fixture retains all multimodal operations, inherits upload limits, rejects unsupported lanes, and submits /v1/videos bodies` 第 528 行断言失败：实际 `[ 'first_frame', 'first_frame', 'first_last_frame', 'text_to_video', 'video_multi_ref' ]` 泄漏了畸形 `first_frame` 变体（passed=7, failed=1，退出码 1）。
- 恢复后通过：恢复修复并重跑 `node --test plugins/plugins/omnimux/src/catalog/gateway-video-group-contract.test.js`，8/8 全通过，退出码 0。
