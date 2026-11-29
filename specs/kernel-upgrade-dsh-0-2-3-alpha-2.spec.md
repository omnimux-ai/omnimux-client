# DSH 0.2.3-alpha.2 内核与桌面壳升级规格

工单 [#478](https://github.com/omnimux-ai/omnimux-client/issues/478)。将 `omnimux-client` 的 DeepSeek Harness（DSH）运行时基座与桌面壳从 `0.2.2-rc.5`（`9c2670d3bce5`）升级至 `0.2.3-alpha.2`（`4b399c39a6d1`），并对齐 `anywhere-labs/dsh-desktop` `master`（`52519017a0a2`）、`dsh-better-sidebar` `v0.34.0-alpha.1`（`96d6ef4442a6`）、`dshmarket@1.80.0`、`Electron 44.11.5` 与 `Node ^24.22.3`。

## 假设

- 本分支出货的宿主代际由 `dsh-version.json`（`0.2.3-alpha.2`）、`app/upstream.json`（`activeChannel: next`）与 `app/dsh-desktop-next/package.json`（`@deepseek-ai/cordis@4.2.0-alpha.1`、`@deepseek-ai/schemastery@^3.20.0-alpha.1`）共同确定。
- npm/pnpm 解析 `peerDependencies` 默认不开 `includePrerelease`；因此全仓插件对 `@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery` 的 peer 范围必须在保留旧世代探针的基础上追加 `0.2.3-alpha.2` / `4.2.0-alpha.1` / `3.20.0-alpha.1` 预发布分支。
- `DSH 0.2.3-alpha.2` 的 `dsh-host-webserver` 原生校验路由级 `auth` 并把已准入的 `Peer` 作为第三个参数交给 handler（`connection.requestRejection` 已移除）；桌面壳 `NextWebServer` 与业务插件路由必须在有 `Peer` 时凭 `Peer` 准入，保留 `#371` fail-closed 守卫且无 `503`/`401` 误报。
- OmniMux 产品裁剪边界继续维持：拒绝 `dsh-acp-bridge`、`dsh-tokens-anywhere`、`dsh-plugin-desktop-beta`、`dsh-desktop-next/src/host/office.ts`、Office/语音/AA 重型原生负载及上游鲸鱼图标切换器，保留单品牌紫幽灵锁死、独立 Ed25519+R2 更新器、`protectedBundles` 与三栏工作台布局契约。

## 验收标准

1. `app/deepseek-harness`、`app/upstream.json`、`PROVENANCE.json`、`app/dsh-desktop-next/upstream-reference.json` 与 `dsh-version.json` 全部对齐 `0.2.3-alpha.2`（`4b399c39a6d1479cd84ca591b4d7c88e24d38a96`），`app/vendor/dsh-runtime/0.2.3-alpha.2/` 校验通过且 `0.2.2-rc.5` 已物理清理。
2. 5 份 OmniMux 运行时补丁（`DP-005`、`DP-007`、`dsh-plugin-manager`、`dsh-client-ui-plugin-manager`、`dsh-client-ui-settings-account`）与 `DP-001`/`DP-002`/`DP-004` 在 `0.2.3-alpha.2` 下有效且全部通过 `desktop-patch-audit.mjs`；`dsh-better-sidebar` 升级至 `v0.34.0-alpha.1` 并保留严格沙箱 `<HtmlPreview>` 与相对路径拦截。
3. 根 `workspace-check.mjs --check`、`verify-docs-dsh-version.mjs`、`verify-dsh-declaration-range.mjs`（带真实 `0.2.3-alpha.2` 清单）、`verify-dsw-tokens.mjs`、`plugins` 全量构建/单测/门禁、`app` `corepack yarn check`、`verify:host:electron`、`verify:window-controls`、`verify:onboarding` 与 `package:dir` 打包预演全部通过。
4. PR 绑定 `Closes #478` 并通过独立评审与 CI 检查合入 `main`，合并后在共享 Dev 桌面实测通过。

## 证伪方式

- `DP-005`（`skill-filesystem-permission.spec.ts`）、`DP-007`（`ui-layout-contract.spec.ts`）与 `protectedBundles`（`protected-bundles-compat.test.mjs`）在去除对应本地补丁时必须真实失败，打上补丁后全绿。
- 把任一插件 manifest 的 `0.2.3-alpha.2` / `4.2.0-alpha.1` / `3.20.0-alpha.1` peer 分支移除时，`verify-dsh-declaration-range.mjs` 必须显式报错；改回旧世代探针失效范围时也必须显式报错。
- 若存在 `0.2.3-alpha.2` 未同步的 `--dsw-*` Token 或缺失 `desktop-patch` 登记项，`verify-dsw-tokens.mjs` 与 `desktop-patch-audit.mjs` 必须非零退出。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/client/projects/AIAppCard.menu.test.mjs` :: `菜单恰好两项：「编辑」与「删除」，且删除项为危险态`
  原断言检查菜单删除项类名精确等于 `'danger'`；升级 `@deepseek-ai/dsh-client-ui-primitives` 至 `0.2.3-alpha.2` 后，打包内联的 CSS Modules 危险态类名为带哈希前缀的 `ZyjtZG_danger`（而非由测试 `CSS_STUB` 回读的裸 `'danger'`），故改为按 `cls === 'danger' || cls.endsWith('_danger')` 判定危险态，同时保持删除项必须为危险态、编辑项不得为危险态及菜单结构行为断言不变。新期望证据：`node --test plugins/omnimux-workflow/src/client/projects/AIAppCard.menu.test.mjs` 与 `corepack pnpm --filter omnimux-workflow test` 全绿（3773/3773）。
- `app/dsh-desktop-next/tests/official-bundle-card.spec.ts` :: `*`
  原断言覆盖上游 `0.2.2-rc.5` 时期的 `OfficialBundleCard`（含 `#297` 的 `plugins.bundle.listed` 与扩展排除约束）。上游 `anywhere-labs/dsh-desktop` `master` 已将卡片入口整合为 `BetaPlugins`（`b19c29260`），`OfficialBundleCard` 从运行源码移除，故整文件退役；原有 `#297` `plugins.bundle.listed` 与 `omnimux`/`dsh-better-sidebar` 排除断言已完整迁入 `app/dsh-desktop-next/tests/beta-plugins.spec.ts` 与 `app/dsh-desktop-next/tests/upstream-family-labels.spec.ts`。新期望证据：`app/dsh-desktop-next/tests/beta-plugins.spec.ts` 与 `app/dsh-desktop-next/package.json` 全套单测全绿。
- `app/scripts/classify-ci-changes.test.mjs` :: `skips the product gate only for documentation-only changes`
  原断言期望 `classify(...)` 返回字符串 `'false'`；合并上游 `dsh-desktop` `master` 后，`app/scripts/classify-ci-changes.mjs` 改为三态分类返回值（`'docs'` / `'acp'` / `'full'`），故同步断言 `'docs'`，测试覆盖面与仅文档放行契约完全等价。新期望证据：`app/corepack yarn test:release-guards` 全绿。
- `app/scripts/classify-ci-changes.test.mjs` :: `runs the product gate for source, workflow, license and empty changes`
  原断言期望 `classify(...)` 返回字符串 `'true'`；同上因 `classify-ci-changes.mjs` 三态重构改为断言 `'full'`，并保留源文件、workflow、notice 与空变更集全部四组输入；新增 standalone ACP 用例覆盖 `'acp'` 与 `'full'` 边界。新期望证据：`app/corepack yarn test:release-guards` 全绿。
- `scripts/verify-docs-dsh-version.test.mjs` :: `passes against the current repository active public documentation`
  原断言检查 `result.expectedVersion === '0.2.2-rc.5'`；因本次升级将全仓激活 DSH 目标代际推进至 `0.2.3-alpha.2`（`dsh-version.json` 与 `app/upstream.json` 同步切换），故改断言 `'0.2.3-alpha.2'`，`checkedCount === 8` 与 `errors === []` 不变。新期望证据：`node scripts/verify-docs-dsh-version.test.mjs`（4/4）与 `node scripts/workspace-check.mjs --check` 全绿。
- `scripts/verify-docs-dsh-version.test.mjs` :: `fails when any active public document drifts to a stale DSH version`
  原断言将激活文档中的 `'0.2.2-rc.5'` 替换为 `'0.2.1-rc.3'` 并检查报错包含 `'0.2.2-rc.5'`；因激活文档与期望版本均升级至 `'0.2.3-alpha.2'`，同步改用 `'0.2.3-alpha.2'` 做漂移注入与报错文本匹配。新期望证据：`node scripts/verify-docs-dsh-version.test.mjs`（4/4）实测通过。
- **未标注 `route.auth` 的 WebServer 路由默认策略**：`DSH 0.2.2-rc.5` 中未标注 `auth` 的路由由旧版 `NextWebServer` 放行；`DSH 0.2.3-alpha.2` 将路由级认证下沉至 `@deepseek-ai/dsh-host-webserver` 原生 `webserver/authorize`，未标注 `auth`（`auth === undefined`）的路由现默认按 `'required'`（default-deny）鉴权并要求已准入的 `PeerScope`。`app/dsh-desktop-next/tests/webserver.spec.ts` 同步更新为测试 `webserver/authorize` + `PeerScope` 准入与未标注路由默认 `'required'`、`NextWebServer` 对未知 `auth` 值（如 `'require'`）fail-closed 返回 `403`；同时删除依赖不存在的 `dsh-plugin-desktop` 下载器的 `src/update-failure.ts` / `tests/update-failure.spec.ts`。
