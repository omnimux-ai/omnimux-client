# 规格：图像按分组能力投影（`effective_image`） (Issue #1859)

## 背景与目标

当前图像模型在所有渠道分组间共享同一份顶层 `contract`。当某个分组仅由不支持原生 `auto` 画幅比例（如 `pixel` / `gemini_pixel` / `tier_only` 模式）、限制清晰度档位或限制参考图上限的渠道支撑时，客户端仍展示 `自适应` 等实际不可用选项，导致用户选择与实际出图不一致。

本规格定义客户端对网关 `effective_image`（结构与 `effective_video` 对称：`{ version, groups: { [wireGroup]: Operation[] } }`）的完整消费链路：
1. Hub（`omnimux`）：快照解析、有效操作转换、目录分组投影与 SubmitGuard 按组校验（保留默认分组选择与省略 `operation` 时的自动推导）。
2. 共享能力层（`@omnimux/generation-capabilities`）：`projectMediaParameterDomains({ kind: 'image' })` 优先消费分组 `channel.effectiveOperations`。
3. 媒体查看器（`omnimux-viewer`）：修正 `inferCatalogItemKind` 防止带 `effectiveOperations` 的图像模型被误判为视频，透传 `effectiveImageVersion`。
4. 工作流画布（`omnimux-workflow`）：`narrowCatalogByRouting`、`resolveEffectiveImageParams`、`deriveChannelBaseConstraints`、`switchLinePlan`、切换线路/连接参考图的参数自愈与 SubmitGuard 校验。

## 开源对标与方案决策

本方案为仓内既有 `effective_video` 契约架构在图像模态上的对称扩展（豁免新增外部选型调研）：
- 复用 `omnimux` 既有 `gateway-effective-video.js` 的 `inheritVariantMediaLimits` 与 `toLocalOperation(..., { effective: true })`。
- 复用 `projectMediaParameterDomains` 与 `narrowCatalogByRouting` 单一窄化入口，不新造并行参数系统。
- 与视频的两点显式差异（图像易用性契约）：
  1. 图像模型保留网关默认分组可用（省略 `routing` / `group` 时回退到默认启用分组）。
  2. 图像请求允许省略 `operation`，在所选分组的有效操作集上自动推导 `text_to_image` / `image_to_image`。
- 兼容过渡期未声明分组：若某个分组键不在 `effectiveImageOperations` 中（网关在组内存在未声明渠道时保守省略），保留该分组未裁剪契约；若键存在且操作数组为空，则过滤该不可用分组并拒收提交。

## 验收项

1. Hub 快照正确解析有效与畸形 `effective_image`；`projectChannelGroups` 为已声明分组透传 `effectiveVersion` 与 `effectiveOperations`，并保留默认分组可用性。
2. `omnimux` SubmitGuard 在 `effective_image` 已声明分组上拒收被裁剪参数（如经济版图生图传 `aspectRatio: 'auto'`）及不支持的操作，同时支持省略 `operation` 自动推导。
3. `@omnimux/generation-capabilities` 的 `projectMediaParameterDomains({ kind: 'image' })` 在存在 `channel.effectiveOperations` 时不混入顶层宽泛 `model.parameters`。
4. `omnimux-viewer` 正确识别带 `effectiveOperations` 的图像模型并在图生图/切线路时收窄比例与清晰度选项。
5. `omnimux-workflow` 在 `gpt-image-2.6` 从 `标准版` 切到 `经济版`（或经济版连接参考图进入图生图）时隐藏 `自适应` 并自愈 `auto` -> `1:1`，切回 `标准版` 恢复 `自适应`。
6. 全量构建、受影响包测试、`prepush:check` 及真实浏览器校验通过。

## 回归验证

### 畸形 `effective_image`、版本漂移、多组冲突与隐式操作自愈

- 输入范围：
  1. `effective_image` 缺失/非法 `groups` 或 `version: 'invalid'`，以及运行态索引与快照 `effectiveImage.version` 不一致；
  2. 多组 `allowedGroups`（同时包含宽松组与严格组）、冲突的 `group` / `allowedGroups` / `@group` 选择器，以及被排除的显式 `default_group`；
  3. 仅声明像素 `output.sizes` 或仅声明语义 K 档 `output.sizes` 的有效图像变体；
  4. 省略 `params.operation` 但存在活跃 `slotBindings`（隐式 `image_to_image`）时的切线路与提交推导。
- 性质：
  - 畸形契约、版本漂移、冲突选择器与被排除的显式 `default_group` 均必须 fail-closed，不得回退到顶层宽泛 `contract`；
  - 多组 `allowedGroups` 须逐一校验所有已声明分组，任一组拒绝即拒收；
  - `effective: true` 下仅语义 K 档 `output.sizes` 推导 `resolution`，不得从像素列表伪造 `1K`；
  - 切线路与 `resolveExecutorSubmission` 须基于窄化后的操作集与隐式 `image_to_image` 执行参数自愈与拒收。
- 属性用例：
  - `plugins/plugins/omnimux/src/catalog/effective-image.test.js`
  - `plugins/plugins/omnimux-workflow/src/shared/validation/effectiveImage.test.mjs`
- 撤回后失败：在提交 `39a1091ab`（修复前）上，`projectChannelGroups` 与 `guardSubmit` 会对缺失 `groups` / `version: 'invalid'` / 版本漂移及多组 `allowedGroups` 回退到宽泛模型契约放行 `aspectRatio: 'auto'`，像素 `output.sizes` 会误合成 `resolution: '1K'`，且 `switchLinePlan` 会回退 `effectiveOps[0]` 漏掉隐式图生图自愈（独立审查 `REQUEST_CHANGES` 复现）。
- 恢复后通过：应用提交 `61cee485d` 后，实跑 `node --test plugins/plugins/omnimux/src/catalog/effective-image.test.js`（5/5 PASS）、`node --import ./test-setup.mjs --test src/shared/validation/effectiveImage.test.mjs`（7/7 PASS）、`omnimux` 全量测试与 `omnimux-workflow` 全量测试（4680/4680 PASS），均退出码 0。
- 边界备注：`ConfigPanel` 隐式操作参数自愈 `useEffect` 与 `effectiveImageVersion` 全链路透传的边界由代码审阅与真实浏览器交互验证覆盖，未单独新增 JSDOM 渲染回归。
