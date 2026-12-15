# Beta 功能插件正式版随包与插件中心默认关闭支持（Issue #1004）

## 背景与研究依据

根据产品确认边界，将当前处于 `alpha` 档位的 4 个面向用户的功能插件（`omnimux-bots`、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection`）晋级为 `beta` 档位随正式版客户端打包分发，同时保留插件中心（`已安装插件`）默认关闭、手动一键启停、名称后缀直观标识的能力；无界面遥测插件 `omnimux-analytics` 继续保留在 `beta` 且声明 `dsh.bundle.listedByDefault: false`，默认不露出；`tiers.alpha` 保留供后续纯本地研发插件使用。

对标方案与设计依据：
- **上游 DSH 插件管理器契约**：`dsh-client-ui-plugin-manager` 基于 `listedByDefault` 与 `plugins.bundle.listed` 控制随包分发插件（`availability === 'installation'`）的展示与启停（不展示卸载按钮）。当 `listedByDefault` 未设为 `false` 且未勾选进 `dsh.profile.bundles` 时，插件自动出现在「已安装插件」列表且开关默认为关闭状态（`enabled: false`），点击开关即可启用或停用，停用后依然保留在列表中。
- **业界同类产品实践（VS Code / Obsidian / Chrome 实验性内置扩展）**：面向最终用户提供内测功能但不默认开启时，将内测标识直接写进名称后缀（中文 `（内测版）` / 英文 ` (Beta)`），并控制单屏/单卡片信息克制，不额外叠加重复的状态 Tag 或冗长说明横幅。

## 目标与范围

1. **分级与打包边界**：
   - `app/config/plugin-tiers.json`：`omnimux-bots`、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection` 移入 `tiers.beta`；`tiers.alpha` 置为 `[]`。
   - `app/dsh-desktop-next/package.json`：增加上述 4 个插件的 `link:../../plugins/plugins/<name>` 依赖，打包进 `app.asar`。
   - 新用户 Profile（`OMNIMUX_PRODUCT_BUNDLES` / `WEB_BUNDLES`）绝不预选任何 `beta` 插件，首次启动默认全部处于关闭状态。
   - 不进入线上插件市场索引（`app/scripts/build-plugin-index.mjs` 仅消费 `preview`），不开放 npm 发布（4 个插件继续保留 `"private": true`）。
2. **名称标记（单一信息面、零回声）**：
   - 在插件中心（`locale/zh.json`、`locale/en.json`）、侧栏「更多」菜单与 Bots 侧栏入口统一带后缀：`（内测版）` / ` (Beta)`：
     - `Bots（内测版）` / `Bots (Beta)`
     - `角色工作台（内测版）` / `Character Studio (Beta)`
     - `社媒运营（内测版）` / `Social Ops (Beta)`
     - `TikTok 选品（内测版）` / `TikTok Product Selection (Beta)`（菜单短标签 `TikTok Selection (Beta)`）
   - 移除 4 个插件 `package.json` 中的 `dsh.bundle.listedByDefault: false`，并在卡片名称旁不叠加额外的 `statusBeta` / `Alpha` 重复角标。
   - `omnimux-market` 插件专栏右侧已设有独立状态胶囊（`内测版` / `Beta`），目录标题保留原名不重复叠加后缀。
3. **正式渠道手动启用可运行**：
   - 移除 4 个插件服务端 `src/index.js` 中的 `isProductionReleaseChannel()` 提前跳过逻辑。
   - 从 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 移除该 4 项（保留 `omnimux-analytics` 的 `alpha` 门禁条目），确保在 `production` 渠道手动开启对应插件后，工具、路由、技能及「更多」菜单/Bots 侧栏均可正常挂载运行。
4. **门禁与升级保护对齐**：
   - `app/scripts/plugin-tiers.mjs`：对未设 `listedByDefault: false` 的 `beta` 插件校验中英文标题后缀（`（内测版）` / ` (Beta)`）及未残留 `plugin-lifecycle.json` `alpha` 门禁。
   - `plugins/scripts/verify-dsh-declaration-range.mjs`：Bots 精确宿主 peer 豁免条件由 `listedByDefault === false` 切换为 `pkg.private === true`。
   - `app/dsh-desktop-next/src/profiles.ts`：打包态 Profile 本地覆盖保护扩展至所有随包产品插件（含 `beta`），防止老旧本地副本遮蔽升级包。
   - `plugins/scripts/sync-stable.sh`：默认 `--prod` 同步不主动写入未显式选用的 `beta` 插件。

## 假设

如果将 `omnimux-bots`、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection` 纳入 `tiers.beta` 并添加至 `app/dsh-desktop-next/package.json`、移除其 `dsh.bundle.listedByDefault: false` 与服务端生产渠道提前返回守卫、将其从 `plugin-lifecycle.json` 移出并在名称中统一添加 `（内测版）` / ` (Beta)` 后缀，则在正式打包（`production` 渠道）与全新 Profile 初始化下：
1. 新 Profile 的 `dsh.profile.bundles` 不包含任何 `beta` 插件，不会在后台加载或暴露这些插件的路由、工具与侧栏入口；
2. 用户打开插件中心「已安装插件」即可看到这 4 个带 `（内测版）` / ` (Beta)` 后缀的插件卡片，默认开关为关闭态且无卸载按钮，而 `omnimux-analytics` 因保持 `listedByDefault: false` 仍保持隐藏；
3. 手动打开任一插件开关后，在正式渠道下可完整加载其服务端工具、路由与前端工作台/侧栏入口，且名称前后及菜单中不出现重复状态标签。

## 证伪方式

以下任一可观察现象出现即证明上述假设不成立：
1. 门禁 `node scripts/workspace-check.mjs --check`、`node scripts/verify-app-local-plugins.mjs`、`node scripts/verify-plugin-builds.mjs`、`node plugins/scripts/release-check.mjs --list` 或 `node app/scripts/verify-plugin-index.mjs` 报错，或市场索引/npm 发布清单意外包含这 4 个 `beta` 插件；
2. 桌面打包预演 `prepare-payload.ts` 失败，或产出清单中缺少 4 个插件、错误启用了 `beta` 插件，或 `plugin-tiers` / `verify-dsh-declaration-range` 失败；
3. `plugin-detail-navigation.spec.ts`、`protected-bundles-compat.test.mjs`、`guard.test.js`、`sidebar-coordinator.test.js` 或真实浏览器界面检查中出现：全新安装预启用了 beta 插件、插件中心未列出这 4 个插件、卡片上出现卸载按钮或重复 Beta/Alpha 角标、手动启用后 `production` 渠道仍阻断工具或菜单。

可执行验证命令：
- `corepack pnpm --dir plugins run build:all`
- `node scripts/bundle-lock.mjs --check && node scripts/workspace-check.mjs --check`
- `node scripts/verify-app-local-plugins.mjs && node scripts/verify-plugin-builds.mjs`
- `cd app && corepack yarn test:release-guards && corepack yarn workspace dsh-desktop-next test`
- `corepack pnpm --dir plugins --filter omnimux --filter omnimux-market --filter omnimux-bots --filter omnimux-influencer --filter omnimux-social --filter omnimux-tiktok-selection test`

## 旧标准变更

因 Issue #1004 将 `omnimux-bots`、`omnimux-influencer`、`omnimux-social`、`omnimux-tiktok-selection` 由 `alpha` 晋升为随正式版安装包分发、全新安装默认关闭并可在插件中心手动开启且名称带「内测版 / Beta」后缀的 `beta` 插件（不再仅限本地 Dev / Alpha 且在 `production` 全量阻断），以下既有测试按新产品契约同步更新断言：

- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  - 原断言与理由：原用例断言 `tiers.alpha` 包含上述 4 个插件、`tiers.beta` 仅有 `omnimux-analytics`；需求明确将这 4 个面向用户的内测插件移入 `tiers.beta` 随正式版分发并默认关闭，`tiers.alpha` 置空保留。
  - 新验证：`cd app && corepack yarn test:release-guards` 全量通过。
- `plugins/plugins/omnimux-bots/src/host/index.test.js` :: `the Host entry skips runtime and route registration in production release channel`
  - 原断言与理由：原用例断言 `production` 渠道下 `omnimux-bots` Host 跳过运行时与 HTTP 路由注册；现允许正式版用户在插件中心手动开启内测版并使用完整能力，改为验证 `production` 渠道按配置注册运行时并仅在插件被禁用时由宿主卸载/阻断。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-bots test` 通过。
- `plugins/plugins/omnimux-influencer/src/service-http-tools.test.js` :: `registers all 10 tools and skips in production release channel`
  - 原断言与理由：原用例断言 `production` 渠道跳过注册 `omnimux-influencer` 全部 10 个工具与路由；现按正式版可手动启用内测插件契约，改为验证 `production` 渠道同样注册全部工具与路由（默认关闭状态由宿主包激活开关控制）。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-influencer test` 通过。
- `plugins/plugins/omnimux-market/src/client/plugins-column.e2e.test.js` :: `#533 property: ready Market columns display precisely the installed items from each active profile snapshot`
  - 原断言与理由：原属性测试基于旧 `alpha` 清单假定 4 个插件默认属于 `alpha` 且按旧档位分组展示；晋升 `beta` 后内置清单档位与名称同步更新，保留同一属性不变量。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-market test` 通过。
- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03: PluginsColumnTab removes fake localStorage switches and uses honest 4-char categories`
  - 原断言与理由：原用例直接从仓库内 `tiers.alpha` 读取样例插件，晋升后真实配置 `tiers.alpha` 为空；改为在测试模块注入合成 `alpha` 样本以继续验证 `alpha` 隐藏与可见插件分支。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-market test` 通过。
- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03b: SkillPlaza drives PluginsColumnTab from api(installedPlugins) and recovers via Retry button`
  - 原断言与理由：原用例断言仓库内已安装插件样例集合与 `alpha` 过滤结果按旧 5 项 `alpha` 清单计算；改为覆盖晋升后真实档位矩阵并通过合成夹具保留 `alpha` 门控路径测试。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-market test` 通过。
- `plugins/plugins/omnimux-tiktok-selection/src/assets-scheduler-http-tools.test.js` :: `production release channel blocks apply from registering tools, prompts, skills, or routes`
  - 原断言与理由：原用例断言 `production` 渠道阻止 `omnimux-tiktok-selection` 注册工具、提示词、技能与路由；晋升后改为验证正式版手动开启时正常注册全套工具、提示词、技能与路由。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-tiktok-selection test` 通过。
- `plugins/plugins/omnimux-tiktok-selection/src/client-stage.test.js` :: `built lib/client.js wraps omnimux-tiktok-selection factory and registers More menu entry`
  - 原断言与理由：原用例断言更多菜单入口标题为无后缀旧文案；现按需求在名称末尾追加「（内测版） / (Beta)」后缀。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-tiktok-selection test` 通过。
- `plugins/plugins/omnimux-tiktok-selection/src/client-stage.test.js` :: `locales have complete zh/en keys without middle dots`
  - 原断言与理由：原用例校验旧标题字符串；更新为校验包含「（内测版） / (Beta)」后缀的新多语言文案且不含中点分隔符。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-tiktok-selection test` 通过。
- `plugins/plugins/omnimux-tiktok-selection/src/client-stage.test.js` :: `mountSidebarEntry converges row and registers tiktok-selection into More menu with locale updates`
  - 原断言与理由：原用例断言侧栏与更多菜单渲染无内测后缀标题；现更新为断言带「（内测版） / (Beta)」后缀且随语言切换同步更新。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-tiktok-selection test` 通过。
- `plugins/plugins/omnimux-tiktok-selection/src/client-stage.test.js` :: `registerMoreMenuEntry retries until window.__omnimuxSidebar becomes ready and disposes cleanly`
  - 原断言与理由：原用例断言异步挂载到 `__omnimuxSidebar` 时的入口标签为旧标题；现更新为带内测后缀的新标题。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux-tiktok-selection test` 通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `侧栏全局 seam 暴露 Alpha 判定与统一说明，供插件自注册菜单复用`
  - 原断言与理由：原用例以 `omnimux-influencer` / `omnimux-social` / `omnimux-tiktok-selection` 为 `alpha` 样本验证侧栏全局变量过滤；现这 3 个插件已晋升 `beta` 可在正式版启用，测试改用 `plugin-lifecycle.json` 中保留的 `omnimux-analytics` 与合成 `alpha` ID 验证过滤机制不回归。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `发布渠道过滤：开发版保留全部入口，正式版只过滤 Alpha 测试版`
  - 原断言与理由：同上，原断言将晋升插件视为在 `production` 过滤掉的 `alpha` 入口；改为验证 `production` 保留这 3 个已晋升 `beta` 入口、仅过滤仍在 `plugin-lifecycle.json` 中的 `alpha` 入口。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js` :: `正式版渠道：Alpha 行注册不创建元素、不进收敛集合，菜单只剩非 Alpha 项`
  - 原断言与理由：原断言在真实夹具中把已晋升插件当作被过滤的 `alpha` 行；改为使用仍在 `alpha` 的插件样本验证正式版 `alpha` 行不创建元素、不进入收敛集合。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/plugins/omnimux/src/gate/guard.test.js` :: `production release disables Alpha tools before user gate overrides`
  - 原断言与理由：原用例断言 hub 门禁在 `production` 渠道强行禁用 `omnimux-influencer`、`omnimux-tiktok-selection`、`omnimux-social` 工具前缀；晋升 `beta` 后 hub 仅继续强制阻断仍在 `plugin-lifecycle.json` 的 `alpha` 工具前缀（`omnimux_analytics_*`）与退役遗留前缀，不再阻断 4 个已晋升 `beta` 插件。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/plugins/omnimux/tests/e2e/retire-legacy-social-plugins.e2e.test.js` :: `E2E: production release gate continues blocking hub omnimux_accounts_* / omnimux_publish_* and omnimux-social tools`
  - 原断言与理由：原 E2E 断言 `production` 门禁阻断 `omnimux-social` 工具；现按新契约验证退役遗留工具仍被阻断、`omnimux-social` 在 `beta` 晋升后可正常工作。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/plugins/omnimux/tests/e2e/retire-legacy-social-plugins.e2e.test.js` :: `E2E: retired legacy social plugins have zero active entries while omnimux-social & analytics hub /omnimux/accounts bridge remain intact`
  - 原断言与理由：原 E2E 同步检查了 `omnimux-social` 的旧 `alpha` 状态；现改为验证退役旧社交插件保持零激活条目，同时晋升后的 `omnimux-social` 与 `/omnimux/accounts` 桥接完好。
  - 新验证：`corepack pnpm --dir plugins --filter omnimux test` 通过。
- `plugins/scripts/sync-release-policy.test.mjs` :: `filters every Alpha remnant from Prod even when an Alpha plugin is explicitly selected`
  - 原断言与理由：原用例断言 `--prod` 对包含 4 个插件在内的 `alpha` 集合一律拒绝；晋升 `beta` 后拆分为两条行为断言：`--prod` 默认关闭且剔除 `omnimux-analytics` 与未显式选中的 opt-in `beta` 插件，而显式传入 `--prod omnimux-bots` 时允许安装该 `beta` 插件（同时仍继续剔除 `alpha`）。
  - 新验证：`node --test plugins/scripts/sync-release-policy.test.mjs` 全量通过。
- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  - 原断言与理由：原用例硬编码断言 lifecycle registry 包含旧 `alpha` 集合；现改为从 `plugin-lifecycle.json` 验证保留的 `alpha` 集合（`omnimux-analytics`）并与 `plugin-tiers.json` 一致。
  - 新验证：`node --test plugins/scripts/sync-release-policy.test.mjs` 全量通过。
- `plugins/scripts/verify-dsh-declaration-range.test.mjs` :: `Bots 默认列出、离开 Beta 或放宽宿主声明时保留旧世代检查`
  - 原断言与理由：原用例测试 `omnimux-bots` 处于 `alpha`（`listedByDefault: false`）且把「离开 Beta」视为异常场景；需求改为 `omnimux-bots` 等 4 个插件作为默认关闭（`listedByDefault` 省略以在插件中心可见并手动启用）的 `beta` 插件随包分发，仅 `omnimux-analytics` 保留 `listedByDefault: false`，测试相应调整门禁契约以校验 4 个 `beta` 插件不得加回 `listedByDefault: false` 且 `alpha` 不得误入默认可见清单。
  - 新验证：`node --test plugins/scripts/verify-dsh-declaration-range.test.mjs` 全量通过。
