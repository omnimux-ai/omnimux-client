# 修复客户端请求格式与声明参数透传的 6 项问题

- **影响范围**：`plugins/plugins/omnimux`、`plugins/docs/contracts/plugin-agent-tools-inventory.md`
- **追踪豁免**：本批次按既定公开契约复核问题直接执行多缺陷集中收敛修复，未额外新建 GitHub Tracking Issue，所有变更依据、回归验证与旧标准变更均在本规格文件及 PR 正文中完整留痕。

## 问题与根因

1. **`social-data.js` 硬编码 `X-Omnimux-Group` 分组头**：`fetchSocialData` 固定发送 `X-Omnimux-Group: social-data-tikhub`。网关已将全部 38 个社媒与 TikTok Shop 数据模型发布在 `default` / `auto` 组，`social-data-tikhub` 并未对通用订阅组开放且仅覆盖部分模型，强制附带该请求头导致全量模型在客户端侧出现权限拒收或无渠道可用错误。
2. **`bigasr-auc` ASR 槽位角色、MIME 表与 URL-first 路由缺口**：
   - `gateway-contract.js` 中 `resolveCanonicalInputDescriptor` 将 `{ slot: "audio", type: "audio" }` 默认归类为 `role: "reference"`，与 `normalize.js` / `stt.js` 为 `speech_to_text` 赋予的 `role: "source"` 冲突并触发 `role_conflict`。
   - `gateway-contract.js` `MIME_BY_FORMAT` 缺少 `opus`、`spx`、`amr`、`aac` 映射，导致 `allowedMimes` 残留裸扩展名。
   - `stt.js` `URL_FIRST_MODELS` 与 `map.js` 的 `speechToText` 分支未纳入 `bigasr-auc`，且 `executeOmnimuxSpeechToText` 未接入 `getRuntimeContractIndex()`，同时 `guard.js` 未对 `speech_to_text` 的未探测 `sizeBytes` / `durationSec` 做前置挂起延迟，导致 URL-first 提交被本地拦截。
3. **`muse-image` 画幅比例字段名不匹配**：网关图像契约注明以 `size` 字段接收画幅比例，但 `map.js` 对 `muse-image` 下发了 `aspect_ratio` 而非 `size`。
4. **`seedream-5-5` `size` 档位丢失与选项折叠**：
   - `normalize.js` 将 `raw.size` 统一折叠进 `extras.aspectRatio` 且 `map.js` 未处理声明 `size` 的 Seedream 模型，导致 `size`（`1K` / `1.5K` / `2K`）丢失。
   - `gateway-contract.js` 的 `resolutionFromOutputSizes` 在遇到多档语义分辨率时早退折叠为单一 `2K`，丢失 `1K` 与 `1.5K` 选项。
5. **`nano-banana-2-1` 分辨率大小写与内部 `quality` 传输别名泄漏**：
   - `gateway-contract.js` 将非视频 `resolution` 枚举一律转成小写（如 `2K` → `2k`）。
   - 网关合约中的 `quality`（`["1K","2K","4K"]`）为内部传输别名（注释明确要求客户端使用 `resolution`），客户端未隔离该字段导致默认下发多余 `quality: "2K"`；同时 `nano-banana-2-lite` 因 `output.sizes` 推导出的未声明 `resolution` 被误注入 `vendorPayload`。
6. **`gpt-image-2.6` 等图像已声明参数透传缺口**：`version`、`complexity`、`outputFormat`（`output_format`）、`background`、`seed`、`size` 未在 `normalize.js`、`map.js`、`adapter-profiles.json`、`map-contract.js`、`execute.js`、`direct-http.js` 与 `mount.js` 全链路透传。

## 回归验证

### 缺陷 1：social-data 默认不再注入 X-Omnimux-Group 分组头

- 输入范围：全部 38 个 `SOCIAL_DATA_CATALOG`（`tiktok` / `instagram` / `youtube` / `x`）模型与显式 `options.group` / 共享 `client` 后续请求组合。
- 性质：`fetchSocialData` 默认请求必须省略 `X-Omnimux-Group` 请求头以走网关 `default` / `auto` 路由；仅在显式传入非空 `options.group` 时按次发送且不污染共享 `client` 后续非社媒请求。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `social-data.js` 移除默认请求头与 `SOCIAL_DATA_GROUP` 的改动后执行 `node --test plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js` 退出码 `1`，断言 `AssertionError [ERR_ASSERTION]: tiktok-video must omit X-Omnimux-Group by default` 失败。
- 恢复后通过：恢复 `social-data.js` 改动后重新执行上述测试命令退出码 `0`，38 模型全量及显式分组隔离断言全部通过。

### 缺陷 2：bigasr-auc 槽位角色、音频 MIME 映射与 URL-first 执行链

- 输入范围：随机生成公网 `https://` 音频 URL 与网关声明的 8 种格式（`opus`、`wav`、`mp3`、`spx`、`ogg`、`amr`、`aac`、`m4a`）组合，以及超限 `sizeBytes` / `durationSec` / 非法 MIME 样本。
- 性质：`bigasr-auc` 在运行时网关目录中必须解析为 `role: 'source'` 与标准 `audio/*` MIME 列表；URL-first 提交不下载音频且下发 `model`、`url`、`audio_url`（无 `file` 分段）；显式超限或非法 MIME 仍被 SubmitGuard 在 HTTP 前拒绝。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `gateway-contract.js` 的 `speech_to_text` `source` 角色默认解析及 `stt.js` 的 `bigasr-auc` URL-first 集合改动后执行回归测试退出码 `1`，断言 `role` 实际为 `'reference'` 而非 `'source'` 失败。
- 恢复后通过：恢复 `gateway-contract.js` 与 `stt.js` 改动后重新执行测试退出码 `0`，16 组属性采样、同族 `seedasr-auc` 及边界拒绝断言全部通过。

### 缺陷 3：muse-image 画幅比例映射到 vendor.size

- 输入范围：覆盖 `muse-image` 两种操作（`text_to_image`、`image_to_image`）、6 种网关画幅枚举（`auto`、`1:1`、`16:9`、`9:16`、`4:3`、`3:4`）与 `n ∈ [1, 4]` 随机采样。
- 性质：任意已准入 `aspectRatio` 均必须原样写入 `vendorPayload.size`，且 `vendorPayload` 不得包含 `aspect_ratio`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `map.js` 的 `isMuseImage` 向 `vendor.size` 写入分支后执行回归测试退出码 `1`，断言 `vendorPayload.size` 为 `undefined` 而非 `'auto'` 失败。
- 恢复后通过：恢复 `map.js` 改动后重新执行测试退出码 `0`，24 次属性采样全部通过。

### 缺陷 4：seedream-5-5 size 档位透传与多档选项保留

- 输入范围：覆盖 `seedream-5-5` 网关声明的 `1K` / `1.5K` / `2K`（含大小写变体 `1k` / `1.5k` / `2k`）、缺省提交及非法尺寸 `4K` / `1024x1024` / `16:9`。
- 性质：目录与操作 schema 必须完整保留 `1K`、`1.5K`、`2K` 三档选项（默认 `2K`）；经由 `size` 或 `resolution` 提交均归一化为规范 `vendorPayload.size`，不得向网关发出 `resolution` 或 `aspect_ratio`，非法取值必须返回 `parameter_unsupported`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `map.js` 的 `isSeedreamFamily && declaredSizeDef` 处理分支后执行回归测试退出码 `1`，断言默认下发 `vendorPayload.size` 为 `undefined` 而非 `'2K'` 失败。
- 恢复后通过：恢复 `map.js` 改动后重新执行测试退出码 `0`，选项保留、24 次档位属性采样与非法尺寸拒绝全部通过。

### 缺陷 5：nano-banana-2-1 分辨率大写规范与内部 quality 别名隔离

- 输入范围：覆盖 `nano-banana-2-1` 的 `1K` / `2K` / `4K`（含小写输入 `1k` / `2k` / `4k`）、画幅枚举组合，及兄弟模型 `nano-banana-2-lite` 的默认请求。
- 性质：`nano-banana-2-1` 的目录选项与 `vendorPayload.resolution` 必须保持大写 `1K` / `2K` / `4K`，网关内部传输别名 `quality` 必须被彻底隔离且不进入默认与显式载荷；`nano-banana-2-lite` 不得因 `output.sizes` 推导未声明的 `vendorPayload.resolution`。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `gateway-contract.js` 分辨率 K 档大写保留与 `isInternalResolutionQualityAlias` 隔离改动后执行回归测试退出码 `1`，断言目录选项实得 `['1k', '2k', '4k']` 而非 `['1K', '2K', '4K']` 失败。
- 恢复后通过：恢复 `gateway-contract.js` 改动后重新执行测试退出码 `0`，选项大小写、`seedance-2-0` 原有小写 `4k` 保留、24 次属性采样、别名隔离与 `nano-banana-2-lite` 兄弟约束全部通过。

### 缺陷 6：gpt-image-2.6 与同族图像已声明参数全链路透传

- 输入范围：覆盖 `gpt-image-2.6` 的 `version`（`flare` / `sunburst`）、`complexity`（`low` / `medium` / `high`）、`outputFormat`（`png` / `jpeg` / `webp`）、`quality`、`resolution`、`aspectRatio` 属性组合，以及 `seedream-5-5` 的 `background`、`seed` 经 `executeOmnimuxMedia` 发起 HTTP JSON 请求的端到端路径。
- 性质：所有网关已声明且由调用方显式传入的图像参数必须完整经 `normalize`、`guardSubmit`、`mapValidatedPlanToVendor`、`execute.js` 与 `direct-http.js` 到达最终请求体（`outputFormat` 映射为 `output_format`），未声明或未传默认参数不主动注入。
- 属性用例：`plugins/plugins/omnimux/src/catalog/contract/submit-guard/p0-request-formats.test.js`
- 撤回后失败：暂退 `map.js` 的图像已声明共享字段（`version` / `complexity` / `output_format` / `background` / `seed`）透传块后执行回归测试退出码 `1`，断言 `vendorPayload.version` 实得 `undefined` 而非 `'flare'` 失败。
- 恢复后通过：恢复 `map.js` 与 `execute.js` 回退重映射字段集改动后重新执行测试退出码 `0`，24 次属性采样、`gpt-image-2.5` 混合池回退剔除与两条 `executeOmnimuxMedia` 端到端请求体断言全部通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/official/social-data.test.js` :: `sends the same bare account username for stored handles and direct usernames on the four collection routes`
  - 原断言：断言 4 个账号采集路由固定携带请求头 `X-Omnimux-Group: 'social-data-tikhub'`。
  - 必须改的理由：线上网关已将全量 38 个社媒数据模型发布至 `default` / `auto` 分组，硬编码 `social-data-tikhub` 会阻塞未开放该特殊分组的用户与大多数模型路由；客户端应默认省略该分组头以遵循网关默认路由，参数规则与远端网关目录保持严格一致。
  - 新期望证据：`social-data.test.js` 断言 4 项路由请求不携带 `X-Omnimux-Group` 请求头并保留用户名规范化行为，结合 `p0-request-formats.test.js` 全量通过。

- `plugins/plugins/omnimux/src/official/social-data.test.js` :: `routes every cloud social data capability with the dedicated social-data-tikhub group per request without sticky leakage`
  - 原断言：断言导出常量 `SOCIAL_DATA_GROUP === 'social-data-tikhub'`，且 38 个模型请求全部携带 `X-Omnimux-Group: SOCIAL_DATA_GROUP`。
  - 必须改的理由：同上，取消客户端硬编码分组常量与默认请求头注入，改为默认走网关 `default` / `auto` 分组，仅在调用方显式传入 `options.group` 时按次发送且不污染后续非社媒调用。
  - 新期望证据：`social-data.test.js` 验证不再导出 `SOCIAL_DATA_GROUP`、38 个模型默认无 `X-Omnimux-Group` 头、显式 `options.group` 按次生效且后续 `/v1/models` 请求无残留头。

- `plugins/plugins/omnimux/src/official/social-data.test.js` :: `sends X-Omnimux-Group social-data-tikhub for TikTok Shop search, product detail, reviews, and creator videos`
  - 原断言：断言 TikTok Shop 与 Creator 4 个模型请求固定携带 `X-Omnimux-Group: 'social-data-tikhub'`。
  - 必须改的理由：同上，该组模型同样由网关 `default` / `auto` 分组直通承载，不再硬编码旧分组头。
  - 新期望证据：更新后的用例断言 4 个 Shop/Creator 请求均不带 `X-Omnimux-Group` 且保留 `search_word`、`product_id`、`keyword`、`region` 请求体字段。

- `plugins/plugins/omnimux/src/official/social-data.test.js` :: `keeps account collection cancellation before and during a grouped request`
  - 原断言：测试 mock fetcher 内断言收到 `X-Omnimux-Group: 'social-data-tikhub'`。
  - 必须改的理由：同上，`fetchSocialData` 不再默认发送该分组头，mock fetcher 的头部前置断言须同步改为 `undefined`。
  - 新期望证据：用例完整保留取消信号在请求前与进行中的中止断言，并将请求头前置校验改为无 `X-Omnimux-Group`。

- `plugins/plugins/omnimux/src/official/social-data.test.js` :: `keeps authentication, quota, channel and business failures on grouped collection requests`
  - 原断言：测试 mock fetcher 与 503 夹具内假定请求头固定携带 `X-Omnimux-Group: 'social-data-tikhub'`。
  - 必须改的理由：同上，`fetchSocialData` 默认不再发送 `social-data-tikhub` 分组头。
  - 新期望证据：用例完整保留 401/402/503/业务失败 4 类错误分类断言，并将 mock fetcher 头校验同步为无 `X-Omnimux-Group`。
