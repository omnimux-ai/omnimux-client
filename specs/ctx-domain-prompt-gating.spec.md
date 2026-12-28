# 垂直领域提示词按需挂载与预算度量修复（#1360）

## 目标与范围

在 `omni-agent` 已通过 `omnimux_activate_tools` 隐藏未激活领域工具的基础上，同步将 8 个垂直插件的 `systemPrompt.section` 操作指南改为随领域激活状态按需注入；在 PR #1338（#973）已恢复 CI `--budget` 门禁与收紧 `social_auto_*` 描述的基础上，进一步消除重复工具描述并新增冷启动 vs 全量提示词字符数度量。

本工单与 #973（已合入）和 #1077（压缩阈值与上下文底噪）互补。

## 开源对标与方案决策

- **Anthropic Context Engineering**：将默认请求压到最小高信号集合，避免未启用领域的长操作说明持续占用注意力预算。
- **OpenAI Harness Engineering**：顶层只保留简明索引目录，垂直规范按需进入上下文。
- **Thoughtworks Technology Radar Vol. 35**：将 Progressive context disclosure 列为 `Adopt`，把工具定义与领域说明书一起做渐进披露。
- **方案取舍**：由中枢 `mountToolActivationCoordinator` 提供只读服务 `omnimuxToolDomains`，并在 `@omnimux/host-kit` 提供统一的 `createDomainGatedPromptText` 包装器。对非 `omni-agent` 预设、无作用域预算探针和独立插件单测一律 fail-open 返回完整文本，避免影响其他预设与现有测试；仅 `omni-agent` 未激活领域时返回空串。

## 验收标准

1. `omnimuxToolDomains` 在 `agent` 与 `agent.ctx` 两种作用域输入下都能正确返回 `isDomainActive`、`isManagedOmniAgent`、`getActivatedDomains`。
2. 8 个垂直插件（`omnimux-assets`、`omnimux-products`、`omnimux-clip`、`omnimux-workflow`、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection`、`omnimux-market` 工具说明段）在 `omni-agent` 冷启动时不再注入未激活领域长提示词，`plaza:attached-expert` 与 `plaza:trial-skill` 行为保持不变。
3. `omnimux_image_submit` 与 `omnimux_video_submit`、`omnimux_tiktok_search` 与 `omnimux_youtube_search` 描述相似度降至 `0.80` 以下；沿用 PR #1338 已收紧的 `social_auto_plans`/`social_auto_runs` 契约并刷新 `budget-baseline.json` 消除 `duplicates`。
4. `budget.mjs` 与 `test-agent-tools.mjs` 同时报告全量提示词与 `omni-agent` 冷启动提示词字符数。
5. 构建、工具契约校验、受影响插件单测与 `prepush:check` 通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：校验 `provided` 列表不含 `omnimuxToolDomains`。
  - 修改理由：本任务在 `mountToolActivationCoordinator` 中新增提供只读服务 `omnimuxToolDomains`（并同步登记进 `plugins/plugins/omnimux/dsh.manifest.json` 的 `seamsProvided`）。
  - 新期望证据：严格 `assert.deepEqual` 更新为包含 `omnimuxToolDomains`，隔离环境 `apply.test.js` 14/14 通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：校验 `provided` 列表不含 `omnimuxToolDomains`。
  - 修改理由：同上，中枢默认挂载 `omnimuxToolDomains` 服务。
  - 新期望证据：严格 `assert.deepEqual` 更新为包含 `omnimuxToolDomains`，隔离环境 `apply.test.js` 14/14 通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：校验 `provided` 列表不含 `omnimuxToolDomains`。
  - 修改理由：`omnimuxToolDomains` 为非计费本地领域门控服务，与 `omnimux_activate_tools` 一样不受外部能力开关禁用。
  - 新期望证据：严格 `assert.deepEqual` 更新为包含 `omnimuxToolDomains`，隔离环境 `apply.test.js` 14/14 通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
  - 原断言：校验 `provided` 列表不含 `omnimuxToolDomains`。
  - 修改理由：同上，细粒度禁用媒体/文本/官方工具不影响 `omnimuxToolDomains` 服务注册。
  - 新期望证据：严格 `assert.deepEqual` 更新为包含 `omnimuxToolDomains`，隔离环境 `apply.test.js` 14/14 通过。
- `plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs` :: `agent seats register the thirteen tools + workflow:ops prompt section`
  - 原断言：直接将 `section.text` 按静态字符串做正则匹配。
  - 修改理由：`workflow:ops` 现通过 `createDomainGatedPromptText` 注册为 DSH 官方允许的函数型 `text` 提供器。
  - 新期望证据：先求值函数型 `text()` 再执行相同的三条 `assert.match` 正则断言，`agent-tools.test.mjs` 通过。
- `plugins/plugins/omnimux-influencer/src/gateway-tools.test.js` :: `registers exact 10 tools, enforces strict cloud fields, uploads local/asset inputs, emits hubEvents, and serves HTTP routes`
  - 原断言：测试桩拒绝非静态字符串 `section.text`，并直接按静态字符串匹配。
  - 修改理由：`influencer:ops` 现通过 `createDomainGatedPromptText` 注册为 DSH 官方 `PromptSection` 函数型提供器。
  - 新期望证据：测试桩按 DSH 契约求值 `string | ((context) => string)` 后仍校验非空字符串与正则匹配，`omnimux-influencer` 9/9 通过。
- `plugins/plugins/omnimux-products/src/tools.test.js` :: `registers all seven tools including products_delete`
  - 原断言：直接将 `promptSections[0].text` 按静态字符串做正则匹配。
  - 修改理由：`products:ops` 现通过 `createDomainGatedPromptText` 注册为函数型提供器。
  - 新期望证据：先求值函数型 `text()` 再执行原有全部正则断言，`omnimux-products` 通过。
