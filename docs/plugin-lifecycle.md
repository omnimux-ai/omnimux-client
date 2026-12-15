# 插件分层、开发阶段与版本治理规范

本页描述 OmniMux 插件当前的发布分层、本地研发期准入规则、版本清单要求、晋级清单与自动化核验入口。真实归档以 [插件分层配置](../app/config/plugin-tiers.json) 为单一真源，运行时工具与入口内测门禁以 [运行时生命周期清单](../plugins/plugins/omnimux/src/plugin-lifecycle.json) 为准。

## 五级分层定义

| 分层 | 适用对象 | 打入发布包（`app.asar`） | 默认预装 | 市场目录上架 | npm 发布 | 本地 Dev 同步（`omnimux:sync`） |
| --- | --- | --- | --- | --- | --- | --- |
| `infrastructure` | 底座基础设施（如 `dsh-better-sidebar`） | 是 | 是（最先加载） | 否 | 按包属性决定 | 是 |
| `preview` | 公开预览可用插件 | 是 | 是（随 `preview` 档预装） | 是 | 允许 | 是 |
| `beta` | 受保护的内部测试插件 | 是（`listedByDefault: false`） | 否（`withheld`） | 否 | 允许 | 是（列入 `plugin-lifecycle.json` 时同时受渠道门禁控制） |
| `alpha` | 仅限本地 Dev 研发测试的内测插件 | 否（不进 `dsh-desktop-next` 依赖） | 否（`withheld`） | 否 | 否（强制 `private: true`） | 是（默认仅本地研发物化） |
| `retired` | 已下线移除的插件 | 否 | 否（`withheld`） | 否 | 否 | 否 |

补充说明：

- **构建分层与运行时门禁的分工**：[plugin-tiers.json](../app/config/plugin-tiers.json) 决定一个插件是否打包进桌面端、是否进入市场索引以及能否发布到 npm；[plugin-lifecycle.json](../plugins/plugins/omnimux/src/plugin-lifecycle.json) 由中枢在运行时读取，用于在 `production` 渠道屏蔽工具前缀（[能力门禁](../plugins/plugins/omnimux/src/gate/guard.js)）和隐藏侧栏或「更多」菜单入口（[侧栏协调器](../plugins/plugins/omnimux/src/client/sidebar-coordinator.js)）。
- **安装包与本地物化的渠道**：[桌面载荷准备](../app/dsh-desktop-next/scripts/prepare-payload.ts) 从桌面构建目标确定插件渠道。正式包采用 `production`，`package:dev` 采用 `development`。中枢客户端在封包前按该渠道编译，Host 读取同次生成的 `src/release-channel.json`。[正式环境物化](../plugins/scripts/sync-stable.sh) 同步中枢时复用这个构建入口，产物写到目标副本。
- **正式版升级**：[Profile 加载](../app/dsh-desktop-next/src/profiles.ts) 拒绝同版本或更早的本地中枢时，Host 和客户端均从安装包解析中枢。加载器沿用包名匹配现有配置补丁，Profile 依赖与本地安装内容保留。
- **`alpha` 插件的双重隔离**：`tiers.alpha` 中的插件不写入 [桌面端依赖清单](../app/dsh-desktop-next/package.json)（含 `dependencies`、`optionalDependencies` 与传递依赖闭包），因此离线安装包、桌面自动更新产物与市场索引都不包含对应代码或图标；同时在插件自身包清单声明 `private: true` 与 `dsh.bundle.listedByDefault: false`，并在服务端 `apply()` 与 [侧栏协调器](../plugins/plugins/omnimux/src/client/sidebar-coordinator.js) 通过运行时渠道门禁及 `plugin-lifecycle.json` 拦截 `production` 渠道下的工具注册与入口曝光。
- **Dev 环境行为**：本地研发执行 `cd app && corepack yarn omnimux:sync` 时，[Dev 同步脚本](../plugins/scripts/sync-to-app.sh) 与 [稳定物化脚本](../plugins/scripts/sync-stable.sh) 会构建并同步默认名单（`DEFAULT_PLUGINS` / `ALL_PLUGINS`，含 `alpha` 插件共 13 个插件；不含未纳入默认同步名单的浏览器伴侣桥接包 `omnimux-browser`、独立扩展工作区 `dsh-browser-extension` 与壳内嵌查看器 `omnimux-viewer`）到共享 Dev Profile；使用 `--prod` 或构建正式桌面发布包时不包含 `alpha`。

## 包清单与版本号约定

1. **命名与仓库元数据**：可分发 `omnimux*` 包的目录名、`package.json` 的 `name` 与 `repository.directory` 必须一致，且 `repository.url` 指向 `git+https://github.com/omnimux-ai/omnimux-client.git`。
2. **语义化版本**：
   - `alpha`（仅本地研发内测）保持 `0.1.x` 起步，同时声明 `"private": true`，由 [npm 发布检查](../plugins/scripts/release-check.mjs) 和 [跨仓对齐门禁](../app/scripts/plugin-tiers.mjs) 拦截发布。
   - `beta` 与 `preview` 采用标准语义化版本（修订缺陷递增 Patch，向后兼容能力增强递增 Minor，破坏性契约变更递增 Major）。对同一已发布 `<name>@<version>` 禁止重复发布；仅通过发布工作流的标签或发布矩阵按单包递进。
3. **依赖边界**：进入 npm 可发布集合的插件，其运行依赖（`dependencies` / `optionalDependencies` / `peerDependencies`）不得使用 `file:`、`link:`、`portal:`、`workspace:` 或相对路径（`./`、`../`）说明符（发布前由 `release-check.mjs` 检查）。

## 阶段流转与下线清查清单

### `alpha` 晋级至 `beta`（受控内测随包不默认列出）

1. 完成插件自身单测、客户端构建与令牌检查，并补齐双语界面词表及必要的中枢工具契约。
2. 在插件 `package.json` 移除 `"private": true`（若该包需要通过 npm 分发），保持 `"dsh.bundle.listedByDefault": false`。
3. 将插件从 [plugin-tiers.json](../app/config/plugin-tiers.json) 的 `alpha` 移入 `beta`，在 [桌面端依赖清单](../app/dsh-desktop-next/package.json) 添加对应 `link:../../plugins/plugins/<name>` 依赖。
4. 保持中枢 [plugin-lifecycle.json](../plugins/plugins/omnimux/src/plugin-lifecycle.json) 的门禁条目以及插件服务端 `apply()` 中的运行时渠道拦截（`isProductionReleaseChannel()`，若存在）处于生效状态，确保 `beta` 阶段在 `production` 渠道仍默认隐藏与禁用。
5. 同步更新 [bundle-lock.mjs](../scripts/bundle-lock.mjs)、[verify-app-local-plugins.mjs](../scripts/verify-app-local-plugins.mjs) 与 [verify-plugin-builds.mjs](../scripts/verify-plugin-builds.mjs) 中预期的桌面端 `omnimux*` 依赖数量，然后运行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check`，并补齐桌面打包兼容测试（`protected-bundles-compat` / `beta-plugins`）。

### `beta` 晋级至 `preview`（面向用户预装与市场上架）

1. 移除插件 `package.json` 中的 `"dsh.bundle.listedByDefault": false`，同时从 [plugin-lifecycle.json](../plugins/plugins/omnimux/src/plugin-lifecycle.json) 移除 `alpha` 门禁条目（若存在），并移除插件服务端 `apply()`（`src/index.js`）内独立的 `isProductionReleaseChannel()` 生产渠道提前返回守卫（若存在），防止前端入口已曝光而服务端工具或路由在生产渠道被跳过；按产品文案与市场规范补充市场卡片元数据（如 `plugins/plugins/omnimux-market/catalog`、`icons` 等）。
2. 将插件从 `plugin-tiers.json` 的 `beta` 移入 `preview`。
3. 运行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check`，并验证 [市场索引生成](../app/scripts/build-plugin-index.mjs) 与 [索引核验](../app/scripts/verify-plugin-index.mjs) 结果，确认 `marketablePlugins()`、桌面侧栏展示以及生产渠道下服务端工具注册均一致可用。

### 插件下线至 `retired`

1. 删除 `plugins/plugins/<name>` 目录，并清理 `app/dsh-desktop-next/package.json` 中的依赖条目（若存在）以及 `plugin-lifecycle.json` 与同步脚本名单中的条目（若存在）。
2. 在 `plugin-tiers.json` 将其移入 `retired`（桌面启动清理逻辑 [profiles.ts](../app/dsh-desktop-next/src/profiles.ts) 与分层门禁 [plugin-tiers.mjs](../app/scripts/plugin-tiers.mjs) 会拦截并移除退役插件，禁止重新加入 `preview` / `beta` / `alpha`）。
3. 若下线插件原属于随包分发的 `preview` 或 `beta`，同步更新 [bundle-lock.mjs](../scripts/bundle-lock.mjs)、[verify-app-local-plugins.mjs](../scripts/verify-app-local-plugins.mjs) 与 [verify-plugin-builds.mjs](../scripts/verify-plugin-builds.mjs) 中预期的桌面端 `omnimux*` 依赖数量；凡下线改动涉及桌面依赖或任意随包插件文件（包括清理中枢 `omnimux/src/plugin-lifecycle.json` 条目，即使下线的是 `alpha` 插件），均须视改动范围运行 `corepack pnpm --dir plugins run build:all`、重新生成 `bundle.lock.json`（`node scripts/bundle-lock.mjs`）并执行 `node scripts/workspace-check.mjs --check`。

## 验证入口

- **根目录分层与元数据对齐校验**：`node app/scripts/plugin-tiers.mjs --check` 与 `node scripts/workspace-check.mjs --check`
- **分层单测与市场索引门禁**：在 `app/` 运行 `corepack yarn test:release-guards` 与 `node --test scripts/verify-plugin-index.test.mjs`
- **npm 发布包白名单核验**：`node plugins/scripts/release-check.mjs --list` 与 `node --test plugins/scripts/release-check.test.mjs`
- **运行时 Alpha 门禁与侧栏屏蔽测试**：`node --test plugins/plugins/omnimux/src/gate/guard.test.js plugins/plugins/omnimux/src/client/sidebar-coordinator.test.js plugins/scripts/sync-release-policy.test.mjs`
