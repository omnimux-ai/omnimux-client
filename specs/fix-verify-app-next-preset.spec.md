# 适配 dsh-desktop-next `app.asar` 布局的无参 `verify:app`（Issue #1029）

## 问题与根因

`dsh-desktop-next` 打包产物 `Contents/Resources/app.asar` 与旧桌面壳布局存在三处契约差异，导致工作树无参执行 `corepack pnpm --dir plugins run verify:app` 无法通过或退化成裸版 `deepseek HARNESS`：

1. **运行时入口探测**：`dsh-desktop-next` 的 `app.asar` 携带 `desktop-runtime.json`、`package.json`、`cordis.patch.yml` 与 `lib/desktop-cli.js`，不再随包分发旧壳 `preset/agent-presets`。`host-runtime-layout.mjs` 原本只在归档存在 `preset/agent-presets` 时判为可用，导致 Next 布局直接报错 `preset-root-missing`。
2. **无本地 Dev 配置下的冒烟与探索预设**：无参 `verify:app`（`freshSmoke: true`）尝试读取已拆包的 `preset/skeleton`，找不到后即抛出 `TEST_ENV_SMOKE_PROFILE_MISSING`。同时 Next 架构下，前端 `omni-agent` 预设由 `omnimux` bundle 的 `presets/omni-agent.patch.yml` 随包声明，`agentPresetPatchText` 须识别随包/归档 preset 并避免重复注入。
3. **非 `@deepseek-ai/*` 业务插件解析作用域**：`desktop-cli.js` 通过 `@deepseek-ai/dsh` 的 `runCli()` 引导，其 `INSTALL_ANCHOR` 位于 `app.asar` 内的 `@deepseek-ai/dsh/package.json`。`createRuntimeResolution` 只把安装依赖图（纯 `@deepseek-ai/*` 包）纳入安装作用域，`collectProfileScopePackages` 还会显式剔除各 bundle 自身的 `layer.packageName`。因此若隔离 `profile/package.json` 的 `dependencies` 为空，宿主只加载裸版 `dsh`，`cordis-plugin-loader` 会对 `omnimux`、`dsh-better-sidebar`、`omnimux-assets`、`omnimux-inspiration` 等非核心业务 bundle 全部报 `ModuleNotFoundError`。同源兄弟路径 `enableExplore` 仅往 `bundles` 数组追加 `omnimux-inspiration` 而不从 `app.asar` 析出并写入 `dependencies` 时存在同一缺口。

## 方案与不变量

- **`plugins/scripts/host-runtime-layout.mjs`**：
  - `probeArchive` 识别包含 `desktop-runtime.json` 的 Next 归档：不要求旧 `preset/agent-presets`，仅要求 `lib/desktop-cli.js` 为有效文件节点。
  - 新增 `readAsarFile`（按 ASAR header 字节偏移直接读取 packed 文件并回退 `.asar.unpacked`，强制校验 `headerSize >= 8 + strLen`、根节点 `files`、路径穿越、非符号链接常规文件、`node.size`/`node.offset` 精确解析及 64 位偏移安全整数上界）、`isNextArchiveTree` 与 `archiveBundleHasPresets`；修正 `asarEntry` 过滤空路径段（`.filter(Boolean)`）。
- **`plugins/scripts/test-env-bootstrap.mjs`**：
  - 当旧 `preset/skeleton` 缺失且 `layout.layout === 'app.asar'` 时，`stagePackagedSmokeProfile` 转由 `stageNextPackagedSmokeProfile` 构造隔离配置：
    - 从 `app.asar` 读取 `package.json`（确认 `dsh-desktop-next`、`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`）、`cordis.patch.yml` 与仓库 `app/config/plugin-tiers.json`。
    - 取 `infrastructure` 与 `preview` 档与 `app.asar` 声明的交集，附带 `omnimux-inspiration` 并剔除插入项中的 `dsh-desktop-next`（headless Web 宿主不加载 Electron 主壳能力插件）。
    - 新增批量析出助手 `extractArchivedPackages` 与 `materializeArchivedSmokeBundles`，通过单次 `ELECTRON_RUN_AS_NODE=1` 子进程将所有非 `@deepseek-ai/*` 产品 bundle 从 `app.asar` 复制到隔离 `<profile>/node_modules/<pkg>`，校验证明 `package.json` 落盘后在隔离 `profile/package.json` 登记 `"file:<destination>"` 依赖，任一缺失即显式抛出 `SMOKE_BUNDLE_MISSING`。
  - `agentPresetPatchText` 与兄弟路径 `enableExplore` 均同步支持 `app.asar` 内随包 preset 校验与 `omnimux-inspiration` 按需析出及依赖登记；`enableExplore` 显式校验 `materializeArchivedSmokeBundles` 返回值（避免部分写出 `package.json` 后静默放行），保持 Fail-Closed。

## 兄弟路径审计

- `stagePackagedSmokeProfile`（`freshSmoke: true`）与 `enableExplore`（非 fresh 模式补装 `omnimux-inspiration`）两条路径均共用 `materializeArchivedSmokeBundles` 与 `registerExploreBundle`，统一保证从 `app.asar` 析出文件、写入 `file:` 依赖并校验证明落盘，无遗漏未适配的 `bundles` 直写路径。
- `materializeMissingRuntimeBundles`（Dev overlay 物化缺失非核心 runtime bundle）复用了重构后的 `extractArchivedPackages` 单一实现（由 `extractArchivedPackage` 委托调用），消除重复内联脚本。

## 回归验证

### Next `app.asar` 布局入口探测与内置预设识别

- 输入范围：包含 `desktop-runtime.json`、不同形态的 `lib/desktop-cli.js`（文件/缺失/目录）、可选 `presets/*.patch.yml`，以及畸形 header、缺少 `files` 根、路径穿越、符号链接与偏移/长度非数值或越界样本的 `app.asar` 目录树与物理偏移归档夹具，覆盖 `3 x 2` 布局矩阵与异常边界。
- 性质：`dsh-desktop-next` 归档无需旧 `preset/agent-presets` 即可解析且 `wrapper` 固定指向 `lib/desktop-cli.js`；一旦 `lib/desktop-cli.js` 缺失或非文件节点即以 `TEST_ENV_RUNTIME_MISSING`（`wrapper-missing-in-archive`）响亮阻断；`readAsarFile` 与 `archiveBundleHasPresets` 正确区分 packed 文件、unpacked 回退与产品预设，并拒绝非法 header、目录/符号链接伪读、路径穿越及溢出偏移。
- 属性用例：`plugins/scripts/host-runtime-layout.test.mjs`
- 撤回后失败：在保留新增测试的前提下撤回 `host-runtime-layout.mjs` 中 `probeArchive` 的 `desktop-runtime.json` Next 归档识别分支并执行 `node --test plugins/scripts/host-runtime-layout.test.mjs`，共 37 项测试，35 项通过、2 项业务断言失败（`dsh-desktop-next 归档（带 desktop-runtime.json + lib/desktop-cli.js，无旧 preset/agent-presets）可解析；缺 wrapper 仍阻断` 与 `property #578: a Next archive without legacy presets resolves exactly when its desktop CLI file exists` 均抛出 `TEST_ENV_RUNTIME_MISSING`，`archiveProbe.reason` 为 `preset-root-missing`）。
- 恢复后通过：恢复完整修复并执行同一命令 `node --test plugins/scripts/host-runtime-layout.test.mjs`，共 37 项测试全部通过（37 pass，0 fail，退出码 0）。

### Next `app.asar` 无参冒烟配置、批量析出与兄弟 `enableExplore` 路径

- 输入范围：缺失旧 `preset/skeleton` 的 Next `app.asar` 夹具、合法与缺失标记/预设/灵感插件/`extractSucceeds: false` 的多维故障样本，以及已有 Dev 配置触发 `enableExplore` 的隔离叠加样本。
- 性质：`freshSmoke: true` 仅调用一次 `extractArchivedPackages` 将非 `@deepseek-ai/*` 业务 bundle 落盘至隔离 `profile/node_modules` 并全部写入 `dependencies` 映射，过滤 `dsh-desktop-next` 插入行并跳过重复预设合成；缺标记、缺预设、缺灵感包或析出失败均在启动宿主前抛出对应显式错误码；`enableExplore` 同步析出 `omnimux-inspiration` 并写入 `dependencies`。
- 属性用例：`plugins/scripts/test-env-bootstrap.test.mjs`
- 撤回后失败：单独将 `plugins/scripts/test-env-bootstrap.mjs` 撤回至基线提交（`origin/main`）后执行 `node --test plugins/scripts/test-env-bootstrap.test.mjs`，共 36 项测试，33 项通过、3 项失败（`fresh UI smoke stages Next app.asar profile cleanly when legacy preset/skeleton is absent` 抛出 `TEST_ENV_SMOKE_PROFILE_MISSING`；`fresh UI smoke rejects missing Inspiration bundle or missing Next archive markers or missing archive presets or failed extraction` 因实际抛出 `TEST_ENV_SMOKE_PROFILE_MISSING` 而断言 `ERR_ASSERTION` 失败；`enableExplore extracts Next app.asar omnimux-inspiration into isolated profile node_modules and registers file dependency` 抛出 `TEST_ENV_SMOKE_BUNDLE_MISSING`）。
- 恢复后通过：恢复 `plugins/scripts/test-env-bootstrap.mjs` 修复并执行同一命令 `node --test plugins/scripts/test-env-bootstrap.test.mjs`，共 36 项测试全部通过（36 pass，0 fail，退出码 0）。
