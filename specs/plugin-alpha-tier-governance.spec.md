# 插件 Alpha 分层与治理规格

## 目标

1. 将 `omnimux-pibrowse` 与 `omnimux-tiktok-selection` 正式归类为 `alpha` 仅本地 Dev 研发内测插件：不写入桌面端发布打包依赖，不预装，不上架市场索引，不发布到 npm，并在运行期受中枢渠道门禁保护。
2. 将插件分层配置扩展至 5 级（`infrastructure` / `preview` / `beta` / `alpha` / `retired`），通过跨仓一致性检查与工作区门禁防止配置、包清单、桌面依赖和运行期注册表再次漂移。
3. 沉淀简洁可执行的分层、版本号与晋级下线治理规范文档。

## 验收标准

- `app/config/plugin-tiers.json` 与 `app/config/plugin-tiers.schema.json` 支持 `tiers.alpha`，且 `omnimux-pibrowse` 与 `omnimux-tiktok-selection` 位于 `tiers.alpha`（既有 `beta` 插件不变）。
- `node app/scripts/plugin-tiers.mjs --check` 与 `node scripts/workspace-check.mjs --check` 校验通过，且在缺项或错配时失败报错。
- `plugins/plugins/omnimux-pibrowse/package.json` 与 `plugins/plugins/omnimux-tiktok-selection/package.json` 声明 `"private": true` 与 `"dsh.bundle.listedByDefault": false`，其侧栏「更多」菜单注册条目包含 `entryId` 与 `pluginId`。
- `plugins/plugins/omnimux/src/plugin-lifecycle.json` 注册 `omnimux-pibrowse`（工具前缀 `pibrowse_`）与 `omnimux-tiktok-selection`（工具前缀 `tiktok_selection_`）为 `alpha`，在 `production` 渠道屏蔽工具调用与「更多」菜单入口，在 `development` 渠道保留完整能力。
- `plugins/scripts/release-check.mjs --list` 与 `runReleaseCheck` 排除并拒绝 `private: true` 及 `alpha` / `retired` 档位包；`plugins/scripts/sync-to-app.sh` 与 `plugins/scripts/sync-stable.sh` 将两款插件纳入本地 Dev 全量构建与同步列表。
- 新增治理文档 `docs/plugin-lifecycle.md`，并在 `docs/subsystems.md`、`README.md`、`docs/README.zh-CN.md` 与 `plugins/README.md` 同步索引。

## 旧标准变更

由于 `app/config/plugin-tiers.json` 新增必需分级字段 `tiers.alpha`，且运行期 `plugin-lifecycle.json` 新增 `omnimux-pibrowse` 与 `omnimux-tiktok-selection` 两个内测注册项，以下既有测试按新分级契约同步更新：

- `app/scripts/plugin-tiers.test.mjs` :: `preinstalls infrastructure before preview so the sidebar loads first`
  - 原测试构造的最小 tier 夹具未包含 `alpha` 数组；现 `TIER_NAMES` 纳入必填 `alpha` 档位，故在测试夹具补充 `alpha: []`。
- `app/scripts/plugin-tiers.test.mjs` :: `resolves the tier of a plugin and reports an undeclared one as undefined`
  - 新增 `alpha: ['d-plugin']` 夹具输入与 `tierOf('d-plugin') === 'alpha'` 断言，覆盖第五档位解析。
- `app/scripts/plugin-tiers.test.mjs` :: `rejects a plugin listed in two tiers`
  - 在测试夹具补充 `alpha: []`，使前置 schema 校验聚焦于跨档重名场景。
- `app/scripts/plugin-tiers.test.mjs` :: `rejects a tier file that omits infrastructure`
  - 在测试夹具补充 `alpha: []`，保持断言聚焦于缺失 `infrastructure` 的报错行为。
- `app/scripts/plugin-tiers.test.mjs` :: `rejects a malformed tier file`
  - 在非法插件名用例夹具补充 `alpha: []`，继续验证插件名格式正则拒收逻辑。
- `app/scripts/plugin-tiers.test.mjs` :: `separates the withheld list from everything that ships`
  - 原仅校验 `withheldPlugins` 合并 `beta` 与 `retired`；现按契约同时涵盖 `alpha`（`dev-only`），故更新夹具与期望数组 `['testing', 'dev-only', 'gone']`。
- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  - 原断言精确等于重构前的 3 个内测插件及其工具前缀；现 `plugin-lifecycle.json` 按需求新增 `omnimux-pibrowse`（`pibrowse_`）与 `omnimux-tiktok-selection`（`tiktok_selection_`），故同步扩展精确列表。
- `plugins/scripts/sync-release-policy.test.mjs` :: `keeps every Alpha plugin and a development marker in the default Dev target`
  - 原用例直接对预先种好全部插件的 `fixtureRoot` 运行 `sync-stable.sh`；为增强真实性，改从不含任何 `alpha` 插件且尚未构建 `lib/client.js` 的干净环境起步，调用默认 `scripts/sync-to-app.sh` 实测触发两款 `alpha` 插件的客户端构建与 `.omnimux-dev` 物化落盘。
