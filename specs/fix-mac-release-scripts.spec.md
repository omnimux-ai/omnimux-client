# Fix: macOS Local Release Script Isolation & Env Propagation (#1052)

## 背景与根因

1. `app/dsh-desktop-next/scripts/mac-runtime.ts` 中的 `stagePackagedRuntime` 固定写入共享目录 `.desktop-build/package-runtime`，而 `release:mac:all` 并行构建 `arm64` 与 `x64`（`app/dsh-desktop-next/scripts/package.ts:151`）时同时对同一目录执行 `rmSync` + `cpSync`，导致 `x64` 在 `runtime:stage-package` 阶段竞态失败（`ENOTEMPTY`）。
2. `app/package.json` 的 `release:mac:arm64` / `release:mac:x64` 仅在 `yarn aa:prepare-release` 前传入 `DSH_AA_USE_VENDORED=1` 与 `DSH_MARKET_USE_VENDORED=1`，未透传给 `yarn workspace dsh-desktop-next dist:mac`，且仅设置单数 `DSH_MAC_RELEASE_ARCH`；而 `macReleaseArchs()` 在 `DSH_MAC_RELEASE_ARCHS` 未设置时直接回退到 `['arm64', 'x64', 'universal']`，导致单架构验证 `verify-mac-release.ts` 误报缺少另外两个架构 DMG。
3. `app/dsh-desktop-next/scripts/smoke-mac-app.ts` 仅隔离了 `HOME` 与 `DSH_DESKTOP_NEXT_HOME`，未设置 `DSH_DESKTOP_NEXT_LOCATION_ROOT`。macOS 下 Electron 的 `app.getPath('appData')` 读取真实用户 Application Support 目录，开发机存在历史 `desktop-next-last-home.json` 时会弹出阻塞式「数据目录与上次不同」确认框，使无交互 GUI 冒烟卡死直至 `CDP page target timed out after 10000ms`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：消除 `release:mac:all` 并行暂存目录竞态、补齐单架构本地发版命令环境变量透传与 `macReleaseArchs` 回退及 JSDoc 注释、并在 `smokeMacApp`/`smokeMacAppEnvironment` 通过 `resolve(root)` 保证 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 始终为绝对路径且单测使用静态字面量环境变量键；保持既有 `PACKAGED_RUNTIME_DIR` 导出与 universal/Windows/Linux 打包路径兼容，不引入新的打包依赖。

### 对标 1：electron-builder 多架构目录隔离

- 来源：electron-userland/electron-builder
- 固定版本：app-builder-lib@26.15.7
- 证据引用：app-builder-lib/out/platformPackager.js:90-96（`computeAppOutDir` 按架构拼接独立输出目录）
- 证据等级：source-read
- 许可证核验：MIT；仅参考按架构隔离目录的设计原则，未复制第三方代码或资产。
- 借鉴点：每个单架构打包任务写入按架构命名的独立目录（`.desktop-build/targets/<arch>/package-runtime`），与 `DSH_NEXT_RUNTIME_DIR` / `DSH_NEXT_PAYLOAD_DIR` 的分架构隔离方式保持一致。
- 不采用及原因：不在 `release-mac-all.ts` 改为全局串行禁用并行构建，以免丢失钥匙串模式下的 `arm64`/`x64` 并行收益；也不删改 `PACKAGED_RUNTIME_DIR` 默认值，以免破坏 universal 与既有测试契约。
- 反面样本或已知限制：若将来新增 `arm64`/`x64` 之外的新单架构取值，需同步纳入 `packagedRuntimeDir()` 的分目录分支。

### 对标 2：Electron 应用数据与 Playwright Harness 环境变量隔离

- 来源：electron/electron 与本仓 E2E harness
- 固定版本：electron@44.11.5
- 证据引用：electron/electron.d.ts:1392（`app.getPath('appData')`）、`app/dsh-desktop-next/src/data-directory.ts:40`（`isAbsolute(locationRootOverride)` 仅采纳绝对路径覆盖）及 `app/dsh-desktop-next/e2e/support/electron-harness.ts:333-334`、`app/dsh-desktop-next/e2e/support/packaged-windows-harness.ts:252-253`
- 证据等级：source-read
- 许可证核验：MIT；复用本仓既有的环境变量契约 `DSH_DESKTOP_NEXT_LOCATION_ROOT`，未复制外部代码。
- 借鉴点：在冒烟进程启动前显式通过 `resolve(root)` 构造绝对路径并注入 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 到每次运行独享的临时子目录 `location-root`，确保即使传入相对 `tempRoot` 也能彻底切断与宿主用户 Application Support 历史记录的耦合。
- 不采用及原因：不通过修改应用主进程 `src/main.ts` 或减弱 `confirmDataDirectory()` 数据安全检查来迁就测试脚本，避免掩盖真实用户数据目录变更保护。
- 反面样本或已知限制：调用方若直接手工拉起 `.app` 而非通过 `smokeMacApp()`，仍需自主传入或复用真实的 `locationRoot`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（仅改外层串行与人工传参，保持现状） | 零代码改动 | 无法恢复 `release:mac:all` 并行打包，且每次运行 `release:mac:arm64` / `x64` 易因漏传环境变量在验证阶段失败 | 开发机有历史 `Application Support/OmniMux` 记录或未手动传三个环境变量时即触发阻塞与报错 | 放弃 |
| 方案 B（按架构隔离暂存目录 + 环境变量补全/回退 + 冒烟绝对化 `LOCATION_ROOT` 隔离） | 恢复 `release:mac:all` 并行安全、`release:mac:arm64`/`x64` 开箱可用，相对 `tempRoot` 下也满足 `isAbsolute` 覆盖契约且不改动应用主进程行为 | 改动集中在 4 个脚本、`app/package.json` 与对应单测，不触及应用运行时与插件锁文件 | 若外部工具覆盖子进程清理 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 或传入非法 `DSH_MAC_RELEASE_ARCH`，会在解析与隔离校验阶段立即显式失败 | 采用 |

### 证伪条件与最小验证

- 推翻条件：引入改动后出现 `tsc -p tsconfig.packaging.json --noEmit` 失败、并行暂存仍互相删除对端目录、`macReleaseArchs` 无法区分显式 `DSH_MAC_RELEASE_ARCHS` 与单架构 `DSH_MAC_RELEASE_ARCH`，或传入相对 `root` 时 `smokeMacAppEnvironment` 未产出绝对 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 导致 `dataDirectoryLocationRoot` 退回宿主目录。
- 最小实验：分别独立撤回修复（包含撤回 `smokeMacAppEnvironment` 的 `resolve(root)` 归一化）后运行 `tests/mac-runtime.spec.ts`、`scripts/omnimux-paths.test.mjs` 与 `tests/verify-mac-release.spec.ts` 确认业务断言按预期失败，恢复后全量通过并运行 `corepack yarn typecheck` 与仓内门禁。
- 原创与许可证声明：全部改动均为原创实现，未复制第三方代码、文本或图标资产。

## 兄弟路径排查

- `app/dsh-desktop-next/scripts/release-mac-all.ts` `childEnvironment`：已同 PR 补齐 `DSH_MAC_RELEASE_ARCHS: arch`（与 `DSH_MAC_RELEASE_ARCH`、`DSH_AA_USE_VENDORED`、`DSH_MARKET_USE_VENDORED` 对齐）。
- `dist:mac-arm64:next` / `dist:mac-x64:next` / `.github/workflows/release.yml`：调用 `macReleaseArchs()` 的兄弟路径通过 `DSH_MAC_RELEASE_ARCH` 自动回退生效，无需额外改动。
- `app/dsh-desktop-next/e2e/support/electron-harness.ts` 与 `app/dsh-desktop-next/e2e/support/packaged-windows-harness.ts`：已显式设置 `DSH_DESKTOP_NEXT_LOCATION_ROOT`。

## 回归验证

### 并行 macOS 暂存目录按架构隔离

- 输入范围：macOS 打包架构取值 `arm64`、`x64`、`universal` 与缺省 `undefined`，及并发交替暂存调用。
- 性质：`arm64` 与 `x64` 各自写入 `.desktop-build/targets/<arch>/package-runtime`，互不覆盖或删除对端目录；`universal` 与缺省调用仍保留 `PACKAGED_RUNTIME_DIR`。
- 属性用例：`app/dsh-desktop-next/tests/mac-runtime.spec.ts`
- 撤回后失败：运行 `cd app && corepack yarn workspace dsh-desktop-next test tests/mac-runtime.spec.ts`，用例 `isolates arm64 and x64 staged runtimes into per-architecture directories for parallel builds` 报错 `AssertionError: expected '.desktop-build/package-runtime' to be '.desktop-build/targets/arm64/package-runtime'`，退出码为 1。
- 恢复后通过：同一命令 9/9 用例全部通过，退出码为 0。

### macReleaseArchs 单架构回退

- 输入范围：`DSH_MAC_RELEASE_ARCHS`（非空列表、空白字符、未设置）与 `DSH_MAC_RELEASE_ARCH`（`arm64`、`x64`、`universal`、非法架构字符串）组合。
- 性质：显式 `DSH_MAC_RELEASE_ARCHS` 优先；未设置或空白时若指定有效 `DSH_MAC_RELEASE_ARCH`，返回 `[arch]`，非法值显式抛错，两者均缺省才返回 `DEFAULT_MAC_RELEASE_ARCHS`。
- 属性用例：`app/dsh-desktop-next/tests/mac-runtime.spec.ts`
- 撤回后失败：运行 `cd app && corepack yarn workspace dsh-desktop-next test tests/mac-runtime.spec.ts`，用例 `falls back to single-architecture DSH_MAC_RELEASE_ARCH while keeping DSH_MAC_RELEASE_ARCHS priority` 报错 `AssertionError: expected [ 'arm64', 'x64', 'universal' ] to deeply equal [ 'arm64' ]`，退出码为 1。
- 恢复后通过：同一命令 9/9 用例全部通过，退出码为 0。

### release:mac 脚本环境变量透传

- 输入范围：`app/package.json` 的 `release:mac:arm64` 与 `release:mac:x64` 命令及 `release-mac-all.ts` 的 `childEnvironment`。
- 性质：`dist:mac` 命令段与并发子进程环境均完整声明 `DSH_AA_USE_VENDORED=1`、`DSH_MARKET_USE_VENDORED=1`、`DSH_MAC_RELEASE_ARCH=<arch>` 与 `DSH_MAC_RELEASE_ARCHS=<arch>`。
- 属性用例：`app/scripts/omnimux-paths.test.mjs`
- 撤回后失败：运行 `cd app && node --test scripts/omnimux-paths.test.mjs`，用例 `release:mac scripts export vendored pins and both arch env variables to dist:mac` 报错 `AssertionError [ERR_ASSERTION]: release:mac:arm64 dist:mac segment must include DSH_AA_USE_VENDORED=1; got: DSH_MAC_RELEASE_ARCH=arm64 DSH_MAC_RELEASE_OUTPUT=dist/release-assets/arm64 yarn workspace dsh-desktop-next dist:mac`，退出码为 1。
- 恢复后通过：同一命令 14/14 用例全部通过，退出码为 0。

### macOS GUI 冒烟隔离 DSH_DESKTOP_NEXT_LOCATION_ROOT

- 输入范围：存在真实结构 Application Support 历史记录与继承 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 的环境，以及连续两次冒烟启动（模拟 Rosetta 预热与热启动）。
- 性质：`smokeMacAppEnvironment` 始终将 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 锁定到当前临时目录下的 `location-root`，确保 `dataDirectoryChange` 两次启动均返回 `undefined` 且不读写宿主目录。
- 属性用例：`app/dsh-desktop-next/tests/verify-mac-release.spec.ts`
- 撤回后失败：运行 `cd app && corepack yarn workspace dsh-desktop-next test tests/verify-mac-release.spec.ts`，用例 `isolates DSH_DESKTOP_NEXT_LOCATION_ROOT from host Application Support history across consecutive smokes` 报错 `AssertionError`，实际读到宿主 `.../Application Support/OmniMux/home` 而非预期隔离目录 `<tmp>/location-root`，退出码为 1。
- 恢复后通过：同一命令 3/3 用例全部通过，退出码为 0。

### smokeMacAppEnvironment 相对 tempRoot 绝对路径归一化

- 输入范围：传入相对路径 `relative(process.cwd(), smokeRoot)` 与继承宿主 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 的环境映射。
- 性质：`smokeMacAppEnvironment` 与 `smokeMacApp` 先对 `root` 调用 `resolve(root)` 归一化，保证 `home`、`dshHome`、`locationRoot`、`tmp` 及 `DSH_DESKTOP_NEXT_LOCATION_ROOT` 均为绝对路径且被 `dataDirectoryLocationRoot()` 采纳，避免因 `isAbsolute()` 检查失败回退到宿主 `Application Support`。
- 属性用例：`app/dsh-desktop-next/tests/verify-mac-release.spec.ts`
- 撤回后失败：运行 `cd app && corepack yarn workspace dsh-desktop-next test tests/verify-mac-release.spec.ts`，用例 `resolves a relative smoke root so DSH_DESKTOP_NEXT_LOCATION_ROOT stays absolute and honors override` 在 `isolated.home` 断言报错 `AssertionError: expected '../../../../../../../../../var/folders/.../home' to be '/var/folders/.../home'`，退出码为 1。
- 恢复后通过：同一命令 4/4 用例全部通过，退出码为 0。
