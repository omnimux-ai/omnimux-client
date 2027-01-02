# fix-p0-model-defaults-recovery

关联工单：Fixes #1875，Fixes #1876，Refs #1877

## 调研依据与范围说明

- 属 P0 线上缺陷收敛与契约对齐：实时网关 `GET /v1/models`（104 项）与 `GET /api/pricing` 已下架 `gpt-6.1-sol`、`gemini-3.8-flash`、`claude-opus-5` 与 `gpt-image-2.5`，当前在售默认项为 `chat=gemini-4-hydrogen`、`vision_chat=gemini-4-hydrogen`、`text_to_image=gpt-image-2.6`（GPT 在售含 `gpt-6.2-sol`、`gpt-6.3-astra`、`gpt-6.1-terra`；Claude 在售含 `claude-opus-5-6`、`claude-sonnet-5-6`、`claude-haiku-5-5`）。
- 范围收敛说明：本 PR 完整交付 #1875（F-01）、#1876（F-02）与 #1877 第一部分（`prompt-generator.js` 与 `verify-omnimux-image-live.mjs`）。离线快照 `plugins/plugins/omnimux/src/catalog/cloud/bundled/pricing.json` 仍被仓内 49 个单测文件、`auto-serving-manifest.json` 下架确认以及跨插件键序对比逻辑引用，按风险隔离策略拆分至紧随其后的独立 PR（关闭 #1877）。
- 不修改只读官方 DSH 子模块；宿主侧确定性 `model_not_found` 终止重试在 `plugins/plugins/omnimux/src/session/failure-context.js` 的 `llm/stream` 瀑布流中将 `SERVER` 归一化为官方内置不可重试错误码 `UNKNOWN_MODEL`。

## 目标与验收标准

1. **F-01 (#1875)**：`TEXT_KEY_PROVIDERS` 与 `SUBSCRIPTION_PROVIDERS` 移除已下架默认模型 `gpt-6.1-sol`、`gemini-3.8-flash`、`claude-opus-5`，对齐网关在售默认模型。
2. **F-02 (#1876)**：
   - 宿主 `llm/stream` 瀑布流遇到 `code === 'SERVER'` 且为确定性 `model_not_found`（含终态错误分片与抛错）时归一化为不可重试的 `UNKNOWN_MODEL`，避免 DSH 默认 `maxRetries: 5` 触发无效重试；瞬态 5xx 保持 `SERVER` 不变。
   - 客户端 `classifyTurnFailure` 拆分 `model_not_found`、`channel_unavailable`、`server_error` 与真实限流 `rate_limit`（仅 `RATE_LIMIT` / `OVERLOADED` / HTTP 429）。
   - `locales.js` 与 `TurnFailureRecoveryCard.jsx` 按渠道渲染文案（BYOK 与本地代理不再显示“官方通道请求排队过多”），`zh`/`en` 键位对称且不含中点“·”；`model_not_found` 不触发冷却倒计时，有备选模型时主按钮直接打开模型选择器。
3. **F-03 第一部分 (#1877)**：
   - `omnimux-inspiration/src/prompt-generator.js` 更新 `GPT_IMAGE_CATEGORY = 'GPT image2.6'` 与 `GPT_IMAGE_MODEL = 'gpt-image-2.6'`。
   - `plugins/scripts/verify-omnimux-image-live.mjs` 改为按 `OMNIMUX_IMAGE_MODEL` > 实时 `/api/pricing` 的 `defaults.text_to_image` > `gpt-image-2.6` 解析（不回退到旧离线快照），向 `executeOmnimuxImage` 透传实时规范化快照与 `operation: 'text_to_image'`，并按实际请求体记录 `modelId`。

## 旧标准变更

- `plugins/plugins/omnimux-inspiration/src/prompt-generator.test.js` :: `buildDirectGenerationPrompt synthesizes image prompt for GPT Image 2.5`
  原用例标题引用已下架模型名称 `GPT Image 2.5`；因 #1877 中网关 `GET /api/pricing` 已将 `defaults.text_to_image` 切换为 `gpt-image-2.6` 且 `/v1/models` 不再提供 `gpt-image-2.5`，仅将标题更新为 `buildDirectGenerationPrompt synthesizes image prompt for GPT Image 2.6`，提示词内容断言保持不变。
- `plugins/plugins/omnimux-inspiration/src/prompt-generator.test.js` :: `defaultCategoryForMediaType and defaultModelForMediaType align with requirements`
  原断言期望图片默认分类与模型为 `'GPT image2.5'` / `'gpt-image-2.5'`；因 #1877 实测网关已下架 `gpt-image-2.5` 并将默认生图模型切换为 `gpt-image-2.6`（`verify-omnimux-image-live.mjs` 实时验证 HTTP 200 -> `SUCCESS`，1943115 字节），新期望更新为 `'GPT image2.6'` / `'gpt-image-2.6'`，视频默认断言保持不变。
- `plugins/plugins/omnimux/src/agents/llm-route-sync.test.js` :: `activates openai-codex with transport=sse, preserves providers.omnimux, and returns the ready default model`
  原夹具与断言使用已下架模型 `gpt-6.1-sol` 验证 Codex 首选默认模型高于 `gpt-5.6-sol`；因 #1875 实测网关 `GET /v1/models` 已移除 `gpt-6.1-sol` 并提供 `gpt-6.2-sol`，夹具与期望同步更新为 `gpt-6.2-sol`，路由激活、`transport: 'sse'` 与保护 `providers.omnimux` 断言保持不变。

## 回归验证

### BYOK 预设模型剔除下架默认项

- 输入范围：`TEXT_KEY_PROVIDERS` 全部预设供应商（含 `anthropic`、`openai`、`azure`、`google`、`aihubmix`）与 `SUBSCRIPTION_PROVIDERS` 全部首选默认模型清单。
- 性质：不含 `gpt-6.1-sol`、`gemini-3.8-flash`、`claude-opus-5`，且各主流预设首项均为实时网关在售模型。
- 属性用例：`plugins/plugins/omnimux/src/client/text-key-panel.test.js`
- 撤回后失败：在内存临时撤回 `text-key-providers.js` 至 `HEAD` 后运行 `node --test plugins/omnimux/src/client/text-key-panel.test.js`，`excludes retired gateway models from BYOK and subscription default presets` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，7/7 用例全部通过，退出码为 0。

### Codex 订阅路由首选默认模型对齐在售清单

- 输入范围：`openai-codex` 在线模型列表同时包含 `gpt-5.6-sol` 与 `gpt-6.2-sol` 时的 `activateSubscriptionRoute`。
- 性质：优先选中 `gpt-6.2-sol` 而非依赖已下架的 `gpt-6.1-sol`。
- 属性用例：`plugins/plugins/omnimux/src/agents/llm-route-sync.test.js`
- 撤回后失败：在内存临时撤回 `cli-credential-import.js` 至 `HEAD` 后运行 `node --test plugins/omnimux/src/agents/llm-route-sync.test.js`，`activates openai-codex with transport=sse, preserves providers.omnimux, and returns the ready default model` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，14/14 用例全部通过，退出码为 0。

### 宿主流式拦截终止确定性 model_not_found 的 5 次无效重试

- 输入范围：`llm/stream` 终态错误分片与抛错两类路径，覆盖 HTTP 503 `SERVER` + `model_not_found` 以及瞬态 HTTP 503 `upstream gateway timeout` / `upstream busy`，外加 `recordTurnEndError` 对 `UNKNOWN_MODEL` 与 `MODEL_NOT_FOUND` 的保留检查。
- 性质：确定性 `model_not_found` 归一化为 DSH 内置不可重试码 `UNKNOWN_MODEL`，瞬态 5xx 保持 `SERVER` 不受影响，`dispose()` 清理所有监听器。
- 属性用例：`plugins/plugins/omnimux/src/session/failure-context.test.js`
- 撤回后失败：在内存临时撤回 `session/failure-context.js` 至 `HEAD` 后运行 `node --test plugins/omnimux/src/session/failure-context.test.js`，`normalizes HTTP 503 SERVER model_not_found to non-retryable UNKNOWN_MODEL in llm/stream while keeping transient SERVER intact` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，9/9 用例全部通过，退出码为 0。

### 故障恢复分类器拆分 model_not_found、channel_unavailable、server_error 与真实限流

- 输入范围：`RATE_LIMIT`、`SERVER`（429、503 `model_not_found`、503 `无可用渠道`、503 通用服务错误）以及 `UNKNOWN_MODEL`、`CHANNEL_UNAVAILABLE` 在 `byok` 与 `official` 渠道下的组合。
- 性质：仅 `RATE_LIMIT`/`OVERLOADED`/429 归类为 `rate_limit`；确定性模型缺失归类为 `model_not_found`；渠道不可用归类为 `channel_unavailable`；其余 `SERVER` 归类为 `server_error`。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/classify.test.js`
- 撤回后失败：在内存临时撤回 `client/failure-recovery/classify.js` 至 `HEAD` 后运行 `node --test plugins/omnimux/src/client/failure-recovery/classify.test.js`，`maps each failure class accurately using node and Host context` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，8/8 用例全部通过，退出码为 0。

### 故障恢复卡片按渠道渲染文案且抑制无效冷却

- 输入范围：BYOK 渠道下的 HTTP 503 `model_not_found`、HTTP 429 `RATE_LIMIT` 与 `CHANNEL_UNAVAILABLE` 终态错误节点，以及 `zh`/`en` 双语词条集合。
- 性质：BYOK 场景不渲染“官方通道请求排队过多”，`model_not_found` 与 `channel_unavailable` 不显示限流冷却条，`model_not_found` 主按钮直接打开模型选择器，全部词条双语键位对称且零中点“·”。
- 属性用例：`plugins/plugins/omnimux/src/client/failure-recovery/components.test.js`
- 撤回后失败：在内存临时撤回 `TurnFailureRecoveryCard.jsx` 至 `HEAD` 后运行 `node --test plugins/omnimux/src/client/failure-recovery/components.test.js`，`renders BYOK model_not_found copy without official rate-limit text or cooldown, and opens model picker` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，12/12 用例全部通过，退出码为 0。

### 灵感提示词生成默认生图模型对齐 gpt-image-2.6

- 输入范围：`defaultCategoryForMediaType('image')`、`defaultModelForMediaType('image')` 与视频默认对照样本。
- 性质：图片默认分类与模型分别为 `'GPT image2.6'` 与 `'gpt-image-2.6'`，视频默认保持 `'seedance 2.5'` / `'seedance-2-5'` 不变。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/prompt-generator.test.js`
- 撤回后失败：在内存临时撤回 `prompt-generator.js` 至 `HEAD` 后运行 `node --test plugins/omnimux-inspiration/src/prompt-generator.test.js`，`defaultCategoryForMediaType and defaultModelForMediaType align with requirements` 断言失败（退出码 1）。
- 恢复后通过：恢复同一代码后运行相同命令，10/10 用例全部通过，退出码为 0。

## 兄弟路径排查与未闭环项

- 兄弟路径排查：同步覆盖 `text-key-providers.js` 内 `anthropic`/`openai`/`azure`/`google`/`aihubmix` 五处预设、`cli-credential-import.js` 内 `codex`/`claude` 首选列表、`llm/stream` 流式终态分片与抛错两条路径、`locales.js` 中英双语词条与 `TurnFailureRecoveryCard.jsx` 备选模型通道标签。
- 后续拆分：#1877 中 `bundled/pricing.json` 替换两项已下架模型涉及 `auto-serving-manifest.json` 下架确认、`verify-cross-plugin-model-alignment.mjs` 键序无关对比及 49 个单测文件夹具迁移，将在本 PR 合入后由独立 PR 闭环。
