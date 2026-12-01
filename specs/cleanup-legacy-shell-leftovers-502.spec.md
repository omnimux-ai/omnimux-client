# 清理退役旧壳 `app/dsh-plugin-desktop/` 遗留及 `/plugins/events` 垫片（Issue #502）

## 背景与目标

`app/dsh-plugin-desktop/` 与 `0.2.1-rc.3` 运行时已随 PR #468 移除，仓库 `dsh-version.json` 已升级锁定至 `0.2.3-alpha.2`。本次针对 Issue #502 核实的遗留项做清理与同步：
1. **`/plugins/events` HMR 垫片移除**：上游 `v0.2.2-rc.3` 已移除 `GET /plugins/events` SSE 路由，`plugins/plugins/omnimux/src/hmr/host.js` 中 `LEGACY_EVENTS_PATH` 与 `watcherContext` 拦截恒为无操作，清理后直接向 `applyWatcher(ctx, { pollIntervalMs: 500 })` 透传 `ctx`，并同步清理 `plugins/plugins/omnimux/src/hmr/host.test.js` 对应旧路由断言。
2. **规则、夹具与忽略项迁移**：
   - `plugins/presets/README.md` 如实说明现状：`app/dsh-desktop-next/src/setup-wizard-settings.ts` 保留 `migrateLegacyAgentPresetSettings` 迁移辅助函数与单测（尚未接入 Next 启动主路径），运行时由 `retired-presets.js` 与 `cordis.patch.yml` 的 `omni-agent` 默认值兜底兼容；
   - `plugins/scripts/docs-impact.mjs` 移除已删除的 `dsh-plugin-desktop` 路径正则，`docs-impact.test.mjs` 与 `auto-pipeline-docs.test.mjs` 对应夹具迁至现行桌面壳 `app/dsh-desktop-next/src/`；
   - `app/.gitignore` 移除 8 条 `dsh-plugin-desktop/...` 忽略项及失去描述对象的 `dsh-plugin-desktop/preset/distribution.json` 3 行注释。
3. **双语文档、版本署名与流水线注释对齐**：
   - 对齐更新 `app/dsh-desktop-next/README.md` 与 `README.zh.md` 去除对 `dsh-plugin-desktop-beta` 与 Stable 镜像的过时描述，并同步刷新 `app/dsh-desktop-next/README.i18n.yaml` 双语文档哈希记录；
   - 更新 `plugins/ACKNOWLEDGEMENTS.md` 的 DSH 锁定版本声明为 `0.2.3-alpha.2`；
   - 移除 `plugins/packages/dsh-ui-kit/README.md` 中的旧仓 `.tmp` 路径；
   - 更新 `plugins/scripts/verify-dsw-tokens.mjs` 头部单壳口径说明及 `plugins/scripts/dsw-token-allowlist.json` `description` 字段至单壳描述（不改变 Token 白名单集合与快照校验逻辑），以及 `.github/workflows/publish.yml` 与 `.github/workflows/quality-gate.yml` 中的过时包计数与目录注释。

## 验收与验证

- `corepack pnpm --dir plugins run build:all` 与 `node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check` 通过；
- `node --test app/scripts/bilingual-docs.test.mjs`、`node app/scripts/verify-bilingual-docs.mjs` 与 `node app/scripts/verify-desktop-boundaries.mjs` 通过；
- `node --test plugins/plugins/omnimux/src/hmr/host.test.js plugins/scripts/docs-impact.test.mjs plugins/scripts/auto-pipeline-docs.test.mjs plugins/scripts/publish-workflow.test.mjs plugins/scripts/verify-dsw-tokens.test.mjs` 通过；
- `corepack pnpm --filter omnimux test` 通过；
- `corepack pnpm --dir plugins run test:gates`、`verify:dsw-tokens`、`check:boundaries`、`verify:plugin-load` 通过；
- `node scripts/verify-docs-dsh-version.mjs`、`node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`、`node plugins/scripts/verify-fix-regression-test.mjs . origin/main`、`node plugins/scripts/doc-lint.mjs --base origin/main --head HEAD` 与 `git diff --check` 通过。

## 旧标准变更

- `plugins/plugins/omnimux/src/hmr/host.test.js` :: `official watcher is reused, rebuild is bridged, and snapshot retains authentication`
  - 原断言：断言 `mountWebSocketHmr` 通过 `ctx.extend` 包装 `inner.webServer`，在测试中向 `/plugins/events` 注册假 handler 后校验其返回 `204` 与鉴权拦截。
  - 变更理由：Issue #502 移除 `host.js` 中随 DSH `v0.2.2-rc.3` 退役的 `/plugins/events` SSE 垫片与 `watcherContext`。
  - 新期望与证据：断言 `inner.webServer === ctx.webServer`，同时保留 `SNAPSHOT_PATH` 鉴权、`/watcher-other` 路由透传、重建广播与清理断言，以及其余 3 条 HMR 测试用例并全部通过。
- `plugins/scripts/docs-impact.test.mjs` :: `classifies cross-package consumers and changes or deletions of registrations`
  - 原断言：额外以已移除路径 `app/dsh-plugin-desktop/src/electron-shell-generation.ts` 校验 `desktop-file-picker` 分类命中。
  - 变更理由：Issue #502 从 `plugins/scripts/docs-impact.mjs` 移除已删除的 `dsh-plugin-desktop` 正则条目。
  - 新期望与证据：改用现行桌面壳路径 `app/dsh-desktop-next/src/main.ts`（并与既有 `preload-app.ts` 断言并存）校验 `desktop-file-picker` 分类命中，`docs-impact.test.mjs` 全部通过。
