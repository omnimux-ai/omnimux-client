# 自愈结构化错误信封与确定性交付前预检（#1364）

## 目标与范围

1. **自愈结构化错误信封**：扩展 `plugins/plugins/omnimux/src/errors/omnimux-error.js` 的 `OmnimuxError`（支持可选 `remediation`、`nextAction`、`missingPrerequisite`）并导出 `toToolErrorEnvelope(error)`，保留既有错误码、状态码与消息兼容性。
2. **高频失败工具采纳**：在 `omnimux_activate_tools`（空/未知领域）、`assertMediaBudget`（未知价格/超预算/非法上限）与 `omnimux_publish_create`（非法/不匹配/禁 AI 账号）补齐修复建议、下一步工具与缺失前置条件。
3. **确定性发布预检（`omnimux_publish_create` `dry_run: true`）**：在不发起 `POST /api/social/v1/posts` 的前提下核验 provider、账号归属、`agent_usable` 权限、内容/媒体载荷与 `tiktok_options` 结构，返回 `{ mode: 'dry_run', published: false, ready, provider, accountIds, issues }`。
4. **确定性工作流图诊断（`workflow_snapshot` `include_diagnostics: true`）**：新增零 LLM、零 I/O 纯函数 `workflowDiagnostics.ts`，检查重复节点 ID、空边引用、悬空边、有向环（Kahn 拓扑排序）、孤立生成/输出节点及缺失输入/模型，默认未传 `include_diagnostics` 时保持原返回值不变。

## 验收标准

1. `omnimux-error.test.js` 覆盖错误信封投影、预算错误修复字段、发布 `dry_run: true` 不发 POST 与异常检查、`omnimux_activate_tools` 空/未知领域修复提示。
2. `workflowDiagnostics.test.mjs` 覆盖正常 DAG 与全部 8 类异常检测（含 `remediation`）。
3. `build:all`、`typecheck`、`verify:tools`、`test:agent-tools --budget`、`prepush:check` 均通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/tools/runtime-guard.test.js` :: `Rule 2 asks approval for live publish even if caller passes unsupported dry_run: true`
  - **原标准**：`omnimux_publish_create` 未实现服务端 `dry_run`，传入 `dry_run: true` 仍须触发 `{ kind: 'ask' }`。
  - **新标准**：本 PR 已在 `omnimux_publish_create`（`createPost`）实现无副作用的确定性 `dry_run: true` 预检（不发起 `POST /api/social/v1/posts`），因此 `omnimux_publish_create` 传入 `dry_run: true` 返回 `null` 放行预检；实时发布与尚未实现 `dry_run` 的 `social_publish_manage` 仍保持 `{ kind: 'ask' }`。
