# 清理已移除插件的失效测试、QA 脚本与预算基线（Issue #501）

## 背景与目标

`omnimux-avatar`、`omnimux-video-preview` 与 `omnimux-studio` 已不在本仓 `plugins/plugins/` 目录中，本次清理指向这些缺失插件的失效文件并迁移有效安全覆盖：
1. 将 `plugins/tests/security-http-boundaries.test.js` 中对现存 `omnimux` 与 `omnimux-clip` `requestRejection` 的恶意源/`Sec-Fetch-Site`/凭据隔离断言分别迁入 `plugins/plugins/omnimux/src/host/request-authorization.test.js` 与 `plugins/plugins/omnimux-clip/src/http/request-authorization.test.js`（并接入 `omnimux-clip/package.json` `test` 脚本），随后删除失效根测试文件。
2. 删除 `plugins/scripts/studio-live-qa.test.mjs`，清理 `plugins/scripts/live-stage-contracts.mjs` 与 `plugins/scripts/live-qa.mjs` 中已不存在的 `studio` 分支。
3. 删除 `plugins/test-support/avatar-enabled-selection-3280/` 与 `plugins/scripts/qa/avatar-stage-{acceptance,probe}.mjs`，同步移出 `plugins/scripts/governance-manifest.json` 对应 3 条登记。
4. 清理 `plugins/scripts/agent-tools-suite/budget-baseline.json` 中 `omnimux-avatar` 与 `omnimux-video-preview` 的体积基线、度量列表、提示词段键、9 个 `avatar_*` 工具及 `video_preview_info`。

## 验收与验证

- `corepack pnpm --filter omnimux test` 与 `corepack pnpm --filter omnimux-clip test` 通过（含新迁移的 `request-authorization.test.js`）；
- `corepack pnpm --dir plugins run test:gates` 通过；
- `node --test plugins/scripts/verify-governance-registry.test.mjs plugins/scripts/live-qa.test.mjs plugins/scripts/test-agent-tools.test.mjs` 通过；
- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`、`node plugins/scripts/verify-fix-regression-test.mjs . origin/main`、`node plugins/scripts/doc-lint.mjs --base origin/main --head HEAD`、`node scripts/workspace-check.mjs --check` 与 `git diff --check` 通过。

## 旧标准变更

- `plugins/tests/security-http-boundaries.test.js` :: `*`
  - 原断言：在单文件内同时测试 `omnimux`、`omnimux-clip` 与已不存在的 `omnimux-video-preview` 路由的 `requestRejection` 来源/权限拒绝及 `POST`/`OPTIONS`/`GET` 边界（其中包含动态模板字面量用例名与跨包导入）。
  - 变更理由：Issue #501 清理因导入仓外已移除插件 `omnimux-video-preview` 而无法解析执行的 `plugins/tests/security-http-boundaries.test.js`。
  - 新期望与证据：有效的 `omnimux` 与 `omnimux-clip` 安全边界用例已等量迁入 `plugins/plugins/omnimux/src/host/request-authorization.test.js` 与 `plugins/plugins/omnimux-clip/src/http/request-authorization.test.js` 并接入两包 `test` 脚本执行通过；`omnimux-video-preview` 已迁出本仓。
- `plugins/scripts/studio-live-qa.test.mjs` :: `Studio is explicit-only and preserves the seven existing Stage targets`
  - 原断言：断言 `selectStages('studio')` 及调用不存在的 `plugins/omnimux-studio/src/client/index.js` 验证社区 Tab 契约。
  - 变更理由：Issue #501 清理已迁出仓外的 `omnimux-studio` 失效测试与死阶段分支。
  - 新期望与证据：`live-qa.test.mjs` 与现行阶段列表全部通过。
- `plugins/scripts/studio-live-qa.test.mjs` :: `community Tab acceptance still rejects wrong, hidden, duplicate, loading and error content`
  - 原断言：针对 `omnimux-studio:workspace` 社区 Tab 构造假状态验证 `assertStageState`。
  - 变更理由：同上，`omnimux-studio` 已迁出本仓，对应测试随 `studio-live-qa.test.mjs` 退役。
  - 新期望与证据：`live-qa.test.mjs` 既在阶段发现与契约用例中覆盖全部现行阶段（`STAGE_CONTENT`），又以代表性夹具（`assets`、`analytics`、`inspiration`、`market`）验证 `assertStageState` / `readStageState` 状态探针断言并全部通过。
