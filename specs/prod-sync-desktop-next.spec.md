# 正式版插件同步脚本适配 Desktop Next 新架构规格

## 背景与目标

`dsh-desktop-next` 正式版应用默认将活跃 Profile 落在 `~/.omnimux/profiles/desktop`（或由 `~/.omnimux/desktop-next.json` 的 `active` 字段指定），并将内置业务插件打包进 `Contents/Resources/app.asar`。现有同步脚本仍假定所有目标 Home 都使用旧版 `profiles/omnimux`，导致对新版正式版执行 `yarn omnimux:sync --prod` 时出现以下问题：

1. `resolve_omnimux_profile_dir` 固定返回 `<home>/profiles/omnimux`，不读取 `desktop-next.json`，也不识别 `profiles/desktop`。
2. `resolve_omnimux_release_channel` 只把 `~/.omnimux/profiles/omnimux` 视为 `production`，若改指 `profiles/desktop` 或自定义 Profile 名会漏掉生产渠道 Alpha/Beta 过滤。
3. 全新 Desktop Next Profile 尚未初始化 `.materialize-snapshots/plugins/dsh-ui-kit`，同步脚本会直接以「缺少受管 dsh-ui-kit」失败；且单独同步不依赖中枢的插件（如 `omnimux-browser`）时会无故拉入 `omnimux`。
4. 正式版应用内置防旧覆盖保护（PR #292）：同版本或更低版本的本地同步副本会被应用包内置副本屏蔽，但同步脚本收尾未告知用户哪些插件重启即生效、哪些被版本保护挡住。
5. `verify-profile-dependency-snapshots.mjs` 的 `resolveTargetApp` 少取了一层父目录，无法从 `<home>/profiles/<active>` 推导出目标应用；`dev-doctor.sh` 也硬编码了 `profiles/omnimux`。

本次改造采用「保留桌面壳防旧覆盖保护 + 同步脚本适配新架构并输出清晰生效指引」的方案，不修改 `app/dsh-desktop-next/src/profiles.ts`。

## 假设

1. 正式版与开发版 Desktop Next 始终遵循 `NextProfiles.active` 的活跃 Profile 解析顺序：`desktop-next.json` 的 `active` 字段（需通过 `profileName` 校验且不得为软链）优先，否则在 `profiles/omnimux/package.json` 存在时回退旧名 `omnimux`，否则在 `profiles/desktop/package.json` 存在时使用 `desktop`，都缺失时保持兼容默认值 `omnimux`。
2. 任何规范化真实路径等于 `~/.omnimux` 或严格位于 `~/.omnimux/` 下的目标 Profile 都属于 `production` 发布渠道，均须执行 Alpha 剔除、默认关闭手动 Beta 与生产渠道客户端编译。
3. 在干净的 Desktop Next Profile（`package.json` 中 `dsh.desktopNextPlugins` 为真且尚未建立 `dsh-ui-kit` 受管快照与安装条目）上首次同步依赖 `dsh-ui-kit` 的插件时，由 `sync-to-app.sh` 初始化 `.materialize-snapshots/plugins/dsh-ui-kit` 安全且不破坏旧版 Profile 或直接调用 `sync-stable.sh` 时的 fail-closed 契约。
4. 通过只读解析目标应用 `Contents/Resources/app.asar` 与 `build-info.json` 对比本地同步版本和内置版本，可以准确告知用户重启即生效的插件和受防旧覆盖保护拦截的插件，且不触碰应用包或用户配置。

## 证伪方式

1. 若出现以下任一结果，即证伪上述假设：
   - 存在 `desktop-next.json` 时解析出非 `active` 指定的 Profile，或非法/软链/目录穿越的 `desktop-next.json` 未报错阻断；
   - `~/.omnimux/profiles/desktop` 或 `~/.omnimux/profiles/<custom>`（含软链、尾斜杠、`./` 别名）未被判为 `production` 渠道；
   - 在已有旧版或已初始化 `dsh-ui-kit` 漂移/缺失的 Profile 上，未再触发原有的「缺少受管 dsh-ui-kit」或「dsh-ui-kit 漂移」拦截；
   - 在 Desktop Next Profile 上单独同步 `omnimux-browser` 时，仍强制拉入 `omnimux` 或破坏 `profiles/omnimux`；
   - 同步收尾报告中，同版本或低版本插件被误报为「重启正式版即生效」，或 `local > bundled` 被误报为「受保护屏蔽」。
2. 可执行验证命令：
   - `cd plugins && node --test scripts/resolve-omnimux-profile.test.mjs scripts/check-prod-override-status.test.mjs scripts/sync-targets.test.mjs scripts/sync-release-policy.test.mjs scripts/sync-plugin-scope.test.mjs scripts/sync-bypass.test.mjs scripts/sync-repeat-install.test.mjs scripts/sync-retired-prune.test.mjs scripts/sync-source-identity.test.mjs scripts/sync-refresh-scope.test.mjs scripts/sync-kit-artifact-restore.test.mjs scripts/verify-profile-dependency-snapshots.test.mjs scripts/verify-profile-preflight.test.mjs scripts/verify-agents-md.test.mjs`
   - `cd plugins && corepack pnpm test:gates && corepack pnpm verify:decision-research && corepack pnpm audit:specs && corepack pnpm test:gate-mutations`
   - `corepack pnpm prepush:check`

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：workflow
- 决策边界：将 `plugins/scripts/` 下的同步与校验工具适配至 Desktop Next 活跃 Profile 布局，保持 `app/dsh-desktop-next/src/profiles.ts` 生产防旧覆盖保护不变，并兼容现有 Dev 与旧版 Prod Profile。

### 对标 1：仓内 Desktop Next Profile 解析与防旧覆盖保护

- 来源：app/dsh-desktop-next/src/profiles.ts
- 固定版本：62e838152
- 证据引用：app/dsh-desktop-next/src/profiles.ts:132-152,651-711、app/dsh-desktop-next/src/profile-identity.ts:39-47、plugins/scripts/verify-profile-dependency-snapshots.mjs:113-134
- 证据等级：source-read
- 借鉴点：复用与桌面壳完全一致的 `active` 解析优先级、`profileName` 字符与保留名校验、SemVer 溢出安全比较逻辑，以及通过 `original-fs` 安全读取 `app.asar` 头部提取内置包清单的方式。
- 不采用及原因：不修改桌面壳的 `protectsPackagedProductBundles` 规则，避免打破 PR #292 建立的「正式版升级后旧本地覆盖自动退让」不变量；也不在 `sync-stable.sh` 内绕过 `ensure_managed_kit` 校验，保持 `sync-stable.sh` 只负责物化、由 `sync-to-app.sh` 负责构建和首次初始化的职责边界。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（只改脚本，保留正式版防旧覆盖保护并输出版本对比指引） | 立即打通新版正式版 `profiles/desktop` 与自定义 Profile 同步，不触碰桌面壳安全边界，零升级发版依赖 | 未升版本号的同版本同步仍需带 `OMNIMUX_ALLOW_LOCAL_PLUGIN_OVERRIDE=1` 启动或升版发布才会在正式版生效 | 若用户忽略收尾提示直接双击打开正式版图标且插件版本号未递增，正式版会继续使用内置副本 | 采用 |
| 方案 B（同时改桌面壳允许按同步时间戳覆盖同版本内置插件） | 同版本同步后重启正式版即可直接生效 | 改动桌面壳加载关键路径、依赖本机时钟判断、且必须等待下一版正式版应用发布安装后才生效 | 系统时钟漂移或跨渠道混装时可能导致旧本地副本误盖新发布内置包 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：若在真实 `/Applications/OmniMux.app` 与临时隔离的 `profiles/desktop` 副本上实跑 `sync-to-app.sh --prod` 后，无法通过 `verify-profile-dependency-snapshots.mjs`、`verify-profile-preflight.mjs` 或版本提示与 `profiles.ts` 实际加载判定不一致，则回退并重审覆盖策略。
- 最小实验：先通过新增 `resolve-omnimux-profile.test.mjs`、`check-prod-override-status.test.mjs` 与 Desktop Next 同步回归用例验证全部契约，再使用 `$TMPDIR` 下的真实 `profiles/desktop` 副本配合本机正式版应用完成端到端只读校验演练（不触碰真实 `~/.omnimux`）。
- 原创与许可证声明：全部新增脚本与测试均为本仓原创实现，SemVer 比较算法对齐本仓 `app/dsh-desktop-next/src/omnimux-updater/semver.ts`，未引入第三方代码或外部资产。

## 回归验证

### 软链目录防护与评审修复回归

- 输入范围：`~/.omnimux/profiles` 或 `~/.omnimux/profiles/desktop` 指向外部开发目录的软链、缺少 web 核心 bundle 或 JSON 损坏的旧版 `profiles/omnimux/package.json`、带 UTF-8 BOM 的 `desktop-next.json`、指向外部的 `.materialize-snapshots` / `.materialize-snapshots/plugins`、`dev-doctor.sh` 遇到非法 `desktop-next.json`、`check-prod-override-status.mjs` 遇到截断/越界/`unpacked`/原型链键 ASAR 与路径穿越包名，以及软链别名 Home。
- 性质：软链 `profiles/` 或 `profiles/<active>` 在解析阶段即 fail-closed 报错阻断，不回落到 `development` 渠道；非可选旧版 `profiles/omnimux` 自动改选 `profiles/desktop`；ASAR 有界读取与 `node_modules` 版本比较准确安全；别名 Home 正确推导正式版应用路径。
- 属性用例：`plugins/scripts/resolve-omnimux-profile.test.mjs`
- 撤回后失败：仅撤回 `resolve-omnimux-profile.sh` 中对 `profiles 目录` 与 `目标 Profile 目录` 的 `assertRealDirectoryIfPresent` 检查后运行 `node --test --test-name-pattern="rejects symlinked profiles/" scripts/resolve-omnimux-profile.test.mjs`，用例失败（退出码 1，`AssertionError [ERR_ASSERTION]: Expected "actual" to be strictly unequal to: 0`）。
- 恢复后通过：恢复 `assertRealDirectoryIfPresent` 后运行同一命令，1/1 用例通过，退出码为 0。
