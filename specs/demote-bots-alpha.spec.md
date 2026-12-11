# 将 omnimux-bots 降档至 alpha 隔离层（Issue #825 / PR #828）

## 背景

`omnimux-bots` 原本登记在 `app/config/plugin-tiers.json` 的 `tiers.beta` 层，仍会被写入桌面壳正式安装包（`app/dsh-desktop-next/package.json` 与 `bundle.lock.json`），且保留非 `private` 包清单与无发布通道短路入口。为避免将仍在高频迭代中的多 Bot 协同与群聊能力随正式包分发，本次按 `docs/plugin-lifecycle.md` 的 Alpha 双重隔离规范将其正式降档至 `tiers.alpha`。

## 假设

1. 将 `omnimux-bots` 从 `tiers.beta` 移入 `tiers.alpha`，并将其从 `app/dsh-desktop-next/package.json`、`app/yarn.lock` 与 `bundle.lock.json` 移除后，桌面正式构建与 `app.asar` 不再打入该插件，市场索引 `build-plugin-index.mjs` 与正式市场内置目录也不向用户展示该插件。
2. 在 `plugins/plugins/omnimux-bots/package.json` 标记 `"private": true`（保留 `"dsh.bundle.listedByDefault": false`）并在 `plugins/plugins/omnimux-bots/src/index.js` 入口接入 `isProductionReleaseChannel(config.releaseChannel)` 失败闭合跳过后，npm 发布矩阵不再包含 `omnimux-bots`，且生产通道下即便误装载也零初始化、零路由注册。
3. 在 `plugins/plugins/omnimux-market/src/builtin-plugins-catalog.js` 同步标记 `omnimux-bots` 为 `tier: 'alpha'`，并在 `app/dsh-desktop-next/e2e/support/bots-m1-flow.ts` 将隔离测试启用的 `enableBundleInProfileManifest` 改为优先链接本地工作区插件包后，本地 Dev 同步（`omnimux:sync`）与隔离 Golden E2E 仍可正常运行 `omnimux-bots`。

## 证伪方式

1. 运行 `node app/scripts/plugin-tiers.mjs --check`、`node scripts/bundle-lock.mjs --check`、`node scripts/verify-app-local-plugins.mjs` 与 `node scripts/workspace-check.mjs --check`：若 `omnimux-bots` 仍残留在 `dsh-desktop-next` 依赖树或 `tiers.beta` 中，上述任一校验必须失败；通过后输出 `OK (10 preview, 1 beta, 4 alpha, 6 retired)` 与 `11 bundled plugins`。
2. 运行 `node plugins/scripts/release-check.mjs --list` 与 `build-plugin-index.mjs` 预演，以及 `Release` / `Publish release assets to R2` 预检工作流：若 `omnimux-bots` 出现在 npm 可发布清单、市场索引或正式安装产物中则证伪；实测 npm 列表为 10 个包且市场索引仅含 8 个 `preview` 插件，均不含 `omnimux-bots`。
3. 运行 `plugins/plugins/omnimux-bots/src/host/index.test.js`、`plugins/plugins/omnimux-market/src/tests/builtin-plugins.test.ts` 与隔离 Golden E2E（`04-bots-m1-parity`、`05-bots-m2-parity`、`07-bots-m4-parity`、`08-bots-m5-parity`）：验证生产通道下 `omnimux-bots` 跳过初始化并返回 `{ disabled: true, channel: 'production' }`，同时开发通道与隔离档案仍可完整加载运行。

## 旧标准变更

- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  - 原断言：断言 `tiers.beta` 包含已登记的内测插件、`tiers.alpha` 不包含 `omnimux-bots`，且 `devOnlyPlugins()` 精确等于 `['omnimux-influencer', 'omnimux-social', 'omnimux-tiktok-selection']`。
  - 变更理由：Issue #825 将 `omnimux-bots` 正式从 `beta` 降档为 `alpha` 仅开发期插件，旧的仓库档位配置快照断言已不再反映当前发布策略。
  - 新期望与证据：同步断言 `tiers.beta` 不含 `omnimux-bots`、`tiers.alpha` 包含 `omnimux-bots`，且 `devOnlyPlugins()` 更新为 `['omnimux-bots', 'omnimux-influencer', 'omnimux-social', 'omnimux-tiktok-selection']`；`app/scripts/plugin-tiers.test.mjs` 与 `app/scripts/plugin-tiers.mjs --check` 全量通过。

- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry rejects a same-version DSH build with a different Session append implementation`
  - 原断言：不传 `config.releaseChannel` 直接调用 `apply(ctx)`，依赖未传参数时的默认放行行为来测试 DSH 会话签名不匹配拒载。
  - 变更理由：按 Alpha 双重隔离要求，`omnimux-bots` 入口接入 `isProductionReleaseChannel(config.releaseChannel)` 失败闭合门禁，未传 `releaseChannel` 时按 `production` 跳过初始化，因此检验 DSH 兼容分支的测试必须显式传入 `{ releaseChannel: 'development' }`。
  - 新期望与证据：该用例显式以 `{ releaseChannel: 'development' }` 验证 DSH 提交签名校验仍严格拒绝不匹配宿主，并新增同级用例 `the Host entry skips runtime and route registration in production release channel` 断言缺省或 `production` 通道直接跳过装载；`omnimux-bots` 单测全量通过。

- `plugins/scripts/release-check.test.mjs` :: `every publishable package in this repository carries publishable metadata and semver-only runtime deps`
  - 原断言：断言可公开发布到 npm 的插件包数量不少于 11 个，且仅点名排除 `omnimux-social` 与 `omnimux-tiktok-selection`。
  - 变更理由：`omnimux-bots` 降档至 `alpha` 并设置 `"private": true` 后，应从 npm 公开可发布包集合中移除，仓库内可发布包下限随之由 11 降为 10。
  - 新期望与证据：断言 `packageDirs.length >= 10` 并新增断言 `packageDirs.includes('plugins/plugins/omnimux-bots') === false`，确认 `omnimux-bots` 已被排除出 npm 发布清单；`plugins/scripts/release-check.test.mjs` 24 项用例全量通过。
