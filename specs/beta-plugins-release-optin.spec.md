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
