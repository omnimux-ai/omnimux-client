# 角色工作台插件 `omnimux-influencer` 与模型配置面板

- **影响范围**：`plugins/plugins/omnimux-influencer`、`plugins/plugins/omnimux`、`plugins/plugins/omnimux-market`、`app/config/plugin-tiers.json`、`plugins/scripts`、`plugins/docs/contracts`

## 背景与目标

1. 在客户端侧边栏「更多」探索菜单及工作台标签页中新增独立的 Alpha 档角色工作台插件 `omnimux-influencer`（支持虚拟角色外观设计、16:9 四面多视角定妆照派生、动作迁移 / 对象交换 / 同款复刻动态视频规划与提交、历史记录管理、资产库保存与本地预设复用）。
2. 全链路推理、生图、生视频、提示词规划与身份认证统一经宿主执行中枢接缝（`modelCatalog`、`imageGenerate`、`videoGenerate`、`headlessSkill`、`hubEvents`、`identity`、`mediaInspect`、`nativeFilePicker`、`assetLibrary`）路由，不直连网关专用 HTTP 接口或上游厂商 Key。
3. 在右侧面板「历史记录」标签右侧新增独立的「模型配置」标签（`灵感库` | `历史记录` | `模型配置`），按 5 个角色槽位（`sheetImage`、`motionVideo`、`recreateImage`、`motionPlanner`、`recreatePlanner`）展示并配置执行中枢支持的模型与渠道分组，支持参数自动对齐、下线告警与一键回退推荐模型。

## 实施范围

- 新建 `plugins/plugins/omnimux-influencer` 插件包，包含 6 份零全局 Token 消耗随包技能（`disable-model-invocation: true`）、10 个双面同名 `influencer_*` Agent 工具（含 `influencer_delete_task` 显式 `confirm: true` 守卫）、同源与 SSRF/DNS 防护、`dsh-ui-kit` / `--dsw-*` 合规暗/亮双主题与窄屏响应式工作台界面。
- 将 `omnimux-influencer` 纳入 `app/config/plugin-tiers.json` 的 `alpha` 档位与 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 生命周期清单，同步更新发布物化脚本、许可证清单、工作台左栏焦点映射与文档契约清单。

## 旧标准变更

- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  - 原断言：`assert.deepEqual(devOnlyPlugins(), ['omnimux-pibrowse', 'omnimux-tiktok-selection'])`，期望 Dev-only Alpha 插件列表仅包含既有 2 个插件。
  - 必须改的理由：本次新增 Alpha 档独立工作台插件 `omnimux-influencer`，已登记至 `app/config/plugin-tiers.json` 的 `alpha` 分档及生命周期清单，`devOnlyPlugins()` 按档位清单动态返回排序后的 Alpha 列表，计数由 2 增至 3。
  - 新期望证据：`assert.ok(tiers.alpha.includes('omnimux-influencer'))` 且 `assert.deepEqual(devOnlyPlugins(), ['omnimux-influencer', 'omnimux-pibrowse', 'omnimux-tiktok-selection'])` 在 `app/scripts/plugin-tiers.test.mjs` 中通过。
- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  - 原断言：`devAlphaPlugins` 与 `alphaToolPrefixes` 期望数组中尚未包含 `omnimux-influencer` 与 `influencer_`。
  - 必须改的理由：`omnimux-influencer` 已正式注册为 Alpha 生命周期插件并声明工具前缀 `influencer_`，发布物化策略校验须覆盖该新条目以确保 `--prod` 发布渠道完整剔除。
  - 新期望证据：`devAlphaPlugins` 包含 `'omnimux-influencer'`、`alphaToolPrefixes` 包含 `'influencer_'`，且 `plugins/scripts/sync-release-policy.test.mjs` 全部 13 项 Alpha 物化策略用例通过。
- `plugins/plugins/omnimux-market/src/client/plugins-column.e2e.test.js` :: `Chromium E2E：PluginsColumnTab 真实渲染在亮/暗双主题、宽/窄视口、四档徽标、骨架与错误重试态均合规`
  - 原断言：`assert.equal(metrics.devIds.length, 16)`，硬编码既有内置插件目录总数为 `16`。
  - 必须改的理由：`omnimux-influencer` 已登记为 Alpha 档内置产品插件并同步纳入 `OMNIMUX_PLUGINS_CATALOG` 与 Dev 插件栏展示，开发态完整目录总数由 `16` 增至 `17`。
  - 新期望证据：`assert.equal(metrics.devIds.length, OMNIMUX_PLUGINS_CATALOG.length)`（`17`），且 `omnimux-market` 浏览器 E2E 测试通过。
- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03b: SkillPlaza drives PluginsColumnTab from api(installedPlugins) and recovers via Retry button`
  - 原断言：两处硬编码 `sh-plugin-card` 渲染数量为 `16`（`firstSuccessTree` 与 `recoveredTree`）。
  - 必须改的理由：该用例直接注入完整 `OMNIMUX_PLUGINS_CATALOG` 作为 `installedPlugins`，纳入 `omnimux-influencer` 后目录卡片总数由 `16` 增至 `17`。
  - 新期望证据：两处均对齐 `OMNIMUX_PLUGINS_CATALOG.length`（`17`），且 `omnimux-market` 全量单测通过。
