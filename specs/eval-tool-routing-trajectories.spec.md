# 真实协议多域激活与可选真实模型轨迹评测（#1361）

## 目标与范围

将 `plugins/scripts/agent-tools-suite/eval-runner.mjs` 与 `dataset.json` 从「8 条硬编码正则冒烟」升级为：

1. **零密钥确定性回放评测（CI 必跑）**：扩充至 50 条结构化用例，覆盖全部 15 个惰性领域、常驻领域、隐式触发（tab / skill / `@ref`）、跨领域多步轨迹、负向纯聊天控制和破坏性确认拒止。全部用例通过真实 `mountToolActivationCoordinator` 与实时加载的插件 JSON Schema 回放校验。
2. **可选真实模型多轮轨迹评测（`live-eval.mjs`）**：严格从环境变量读取 `OMNIMUX_EVAL_BASE_URL` / `OMNIMUX_EVAL_API_KEY` / `OMNIMUX_EVAL_MODEL`（缺失时 exit 2 显式失败，绝不记录密钥），支持多轮按需激活、dry 回执、disjoint 缓存命中率统计与 `--compare` A/B 差异报告。

## 开源对标与方案决策

- **Anthropic Harness Design / Evals**：用可重复的轨迹评测与结构化评分卡取代主观体感与关键词正则。
- **Simon Willison Agentic Engineering Patterns**：验证真实执行契约与负向拒绝，不伪造能力。
- **方案取舍**：保持 `runAgentToolEval(allToolsMap, options)` 签名兼容既有 `test-agent-tools.mjs` 与 `test-agent-tools.test.mjs`，避免与在途 PR #1368 冲突；独立 CLI `live-eval.mjs` 通过 `plugins/package.json` 的 `eval:agent-tools:live` 调用，并在 `test:gates` 接入 `eval-runner.test.mjs` 与 `live-eval.test.mjs`。

## 验收标准

1. `dataset.json` 不少于 45 条用例，覆盖全部 15 个惰性领域及全部 6 类场景。
2. `eval-runner.mjs` 返回结构化指标（`domainActivationRecall`、`toolSchemaValidityRate`、`negativeRejectionRate`、`destructiveGuardRate`、`byCategory`），真实驱动 `mountToolActivationCoordinator` 并拒绝非法参数/泄露的惰性工具。
3. `live-eval.mjs` 在本机 mock OpenAI-compatible HTTP 服务测试中完整跑通多轮激活、schema 统计、disjoint 缓存命中率计算、A/B `--compare` 差异表以及缺环境变量 fail-loud 退出码 2。
4. 新脚本登记进 `plugins/scripts/governance-manifest.json`，测试接入 `test:gates`。
