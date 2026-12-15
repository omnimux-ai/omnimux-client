# Issue #974：清理 DSH 0.3.0 升级后遗留的 `fs-ext` 死补丁/脚本及 `app/scripts` 失效兼容测试

## 背景

1. PR #849（`f39f9df2`）将桌面内核升级至 DSH `0.3.0-alpha.1` 后，`fs-ext` 已被 `@deepseek-ai/node-addon-system` 取代；`app/yarn.lock` 与 `app/node_modules/` 中均不再解析 `fs-ext`，而 `app/patches/fs-ext@2.1.1.patch`、`app/package.json` 的 `resolutions["fs-ext@npm:2.1.1"]` / `dependenciesMeta.fs-ext`、`prepare-fs-ext.ts` 及其在 `package-mac.ts` / `package-linux.ts` / `package-win.ts` / `release-mac.ts` / `mac-universal.ts` / `mac-runtime.ts` / `verify-packaged-runtime.ts` / `runtime-file-policy.ts` / `tsconfig.packaging.json` 中的引用仍然残留，若直接调用旧打包入口会因缺失 `fs-ext` 源码目录而失败。
2. PR #439 / #447 / #468 彻底退役 `dsh-plugin-desktop-beta`（及 `dsh-plugin-desktop`）后，`app/package.json` 仍保留报 `ENOENT` 的 `test:session-reference-compat` / `test:listed-bundles-compat`，`app/scripts/` 仍残留 15 个检查已不存在的 `dsh-plugin-desktop-beta` 的脚本/测试以及 9 个全仓零引用的孤儿脚本与单测（CI 实际使用的是 `dsh-desktop-next/scripts/summarize-packaging.ts` 等新链路）。

## 假设

1. 全仓及工作流（`.github/`、`app/`、`plugins/`、`scripts/`）不再存在对被删 27 个文件或 `prepareFsExtForElectron` / `REQUIRED_POSIX_FS_EXT_ENTRIES` 的活跃生产或 CI 调用（除本文件补充清理的 `package-win.ts` 与 `tsconfig.packaging.json` 遗漏引用外）。
2. 移除 `app/package.json` 中的 `fs-ext` resolution / dependenciesMeta 与 2 条失效兼容脚本，清理 `dsh-desktop-next/scripts/*` 中的 `fs-ext` 残留，并刷新 `app/yarn.lock`（仅移除 `deepseek-harness-desktop@workspace:.` 的 `dependenciesMeta.fs-ext` 块，不改动其他包解析），`corepack yarn install --immutable`、`corepack yarn check`、`corepack yarn typecheck` 与 `corepack yarn test` 均可全部通过。
3. 明确保留 `app/scripts/next-*-compat.test.mjs`、`storage-json-compat.test.mjs`、`retired-runtime-versions.mjs`、`build-plugin-provenance.mjs`、`sync-upstream.sh`、`local-update-drill*` 及 `app/deepseek-harness` 子模块状态不变。

## 证伪方式

1. 全仓检索 `fs-ext` / `fs_ext` / `prepareFsExtForElectron` / `dsh-plugin-desktop-beta`：除历史 Sync 文档说明与历史规格外，源码与打包脚本中零残留（`verify-test-standard-declarations.mjs` 声明完整性退出码为 0）。
2. 在隔离工作树中依次执行 `cd app && corepack yarn install --immutable`、`corepack yarn check`、`corepack yarn typecheck`、`corepack yarn test` 以及根仓 `node scripts/desktop-patch-audit.mjs`、`node scripts/workspace-check.mjs --check`、`node scripts/verify-public-boundaries.mjs`、`git diff --check`，任一门禁失败即证伪本次清理安全性并回退修正。
3. 核对 `git diff app/yarn.lock` 确认未发生任何非 `fs-ext` 依赖解析漂移。

## 旧标准变更

以下测试文件及断言随已退役依赖 `fs-ext@2.1.1`、已删除桌面包 `dsh-plugin-desktop-beta` 及全仓零引用遗留脚本一并退役；原有有效能力覆盖均已在 `dsh-desktop-next` 单测（含 `test:next-compat`、`runtime-file-policy.spec.ts`、`mac-universal.spec.ts`、`verify-packaged-runtime.spec.ts`）中持续验证。

### 1. 随 `prepare-fs-ext.ts` 与 `dsh-plugin-desktop-beta` / 零引用脚本整体退役的测试文件

- `app/dsh-desktop-next/tests/shared/prepare-fs-ext.spec.ts` :: `*`
  - 原断言：验证已废弃的 `prepareFsExtForElectron` 为 Electron ABI 编译 `fs-ext` 原生绑定的源目录复制、架构校验与 Windows 早退行为。
  - 变更理由：DSH `0.3.0-alpha.1`（PR #849）已将锁机制迁移至 `@deepseek-ai/node-addon-system` 并彻底移除 `fs-ext` 依赖，被测脚本 `prepare-fs-ext.ts` 本次整体删除。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn typecheck && corepack yarn test` 确认所有打包前置脚本无缺失导入且通过。

- `app/scripts/http-proxy-dispatcher-compat.test.mjs` :: `*`
  - 原断言：循环校验 `dsh-plugin-desktop-beta` 与 `dsh-desktop-next` 对 `dsh-http-proxy` / `http-proxy-direct-dispatcher-probe.mjs` 的旧期兼容形态。
  - 变更理由：`dsh-plugin-desktop-beta` 目录已于桌面重构时物理退役，`app/package.json` 与工作流均不再引用该失效兼容脚本；当前代理行为由 `dsh-desktop-next` 与 DSH `0.3.0` 测试守护。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/listed-bundles-compat.test.mjs` :: `*`
  - 原断言：读取 `dsh-plugin-desktop-beta/package.json` 校验列出的 bundle 兼容契约（当前直跑直接报 `ENOENT`）。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，且 `test:listed-bundles-compat` 在 `app/package.json` 同步移除；活跃 `protectedBundles` / `listed` 契约由 `app/dsh-desktop-next/tests/` 验证。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/session-reference-compat.test.mjs` :: `*`
  - 原断言：校验 `dsh-plugin-desktop-beta` 与旧期 DSH 运行时的 session reference 兼容行为（当前直跑因缺 `dsh-plugin-desktop-beta` 报 `ENOENT`）。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，且 `test:session-reference-compat` 在 `app/package.json` 同步移除。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/meshcall-call-rejection-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 与旧期 `meshcall` patch 兼容表现。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/pi-ai-streaming-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 与旧期 `pi-ai` 流式补丁兼容性。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，当前 `dsh-desktop-next` 已升级至 `pi-ai@1.9.0` 并有独立流式与兼容性覆盖。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/plugin-detail-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的插件详情页兼容 patch。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/pwsh-encoding-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 `dsh-pwsh-local` 编码兼容补丁。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/sandbox-local-appimage-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 Linux AppImage 本地沙箱兼容补丁。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/schedule-window-drag-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的定时任务窗格拖拽兼容补丁。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/skill-catalog-missing-cwd-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 skill 目录缺 `cwd` 兼容补丁。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/windows-acl-console-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 Windows ACL 控制台隐藏兼容。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/windows-acl-label-backfill-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 Windows ACL 标签回填兼容。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/windows-acl-program-directory-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 Windows ACL 程序目录兼容。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

- `app/scripts/ws-empty-frame-compat.test.mjs` :: `*`
  - 原断言：检查 `dsh-plugin-desktop-beta` 的 WebSocket 空帧兼容行为。
  - 变更理由：`dsh-plugin-desktop-beta` 已退役，无工作流或脚本引用。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test`。

### 2. 随全仓零引用孤儿脚本一并退役的具名单元测试用例

- `app/scripts/classify-ci-changes.test.mjs` :: `checks the standalone ACP workspace for plugin code and packaged previews`
  - 原断言：验证孤儿脚本 `app/scripts/classify-ci-changes.mjs` 对 standalone ACP 工作区的变更分类输出（`'acp'` / `'full'`）。
  - 变更理由：全仓及 `.github/workflows/` 已无任何路径调用 `app/scripts/classify-ci-changes.mjs`，连同其单测一并退役。
  - 新期望与证据：`cd app && corepack yarn check` 通过，且全仓检索零残留引用。

- `app/scripts/classify-ci-changes.test.mjs` :: `runs the product gate for source, workflow, license and empty changes`
  - 原断言：验证 `classify-ci-changes.mjs` 对源码、工作流、许可证及空变更集返回 `'full'`。
  - 变更理由：同上，被测脚本已整体退役删除。
  - 新期望与证据：`cd app && corepack yarn check` 通过。

- `app/scripts/classify-ci-changes.test.mjs` :: `skips the product gate only for documentation-only changes`
  - 原断言：验证 `classify-ci-changes.mjs` 对纯文档变更返回 `'docs'`。
  - 变更理由：同上，被测脚本已整体退役删除。
  - 新期望与证据：`cd app && corepack yarn check` 通过。

- `app/scripts/summarize-packaging-run.test.mjs` :: `keeps finished stages in the order they ended and marks failures`
  - 原断言：验证旧期打包汇总脚本 `app/scripts/summarize-packaging-run.mjs` 的阶段完成排序与失败标记逻辑。
  - 变更理由：CI 已迁移至 `app/dsh-desktop-next/scripts/summarize-packaging.ts`（自有测试），旧脚本全仓零引用，随单测一并删除。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test` 通过。

- `app/scripts/verify-mac-x64-arch-files.test.mjs` :: `passes the app-relative path and the merge options to the matcher`
  - 原断言：验证旧期 x64 Mach-O 检查脚本 `app/scripts/verify-mac-x64-arch-files.mjs` 对匹配器的路径透传参数。
  - 变更理由：macOS 架构校验已由 `dsh-desktop-next/scripts/verify-mac-release.ts` / `verify-mac-smoke.ts` 承担，`verify-mac-x64-arch-files.mjs` 全仓零引用，随单测一并删除。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test` 通过。

- `app/scripts/verify-mac-x64-arch-files.test.mjs` :: `reports thin Mach-O files below Resources that the rule misses and ignores everything else`
  - 原断言：验证 `verify-mac-x64-arch-files.mjs` 对 `Resources` 下遗漏 thin Mach-O 文件的告警行为。
  - 变更理由：同上，被测脚本已整体退役删除。
  - 新期望与证据：`cd app && corepack yarn check && corepack yarn test` 通过。

### 3. 同步移除已退役 `fs-ext` 断言的活跃桌面测试（TS 文件）

- `app/dsh-desktop-next/tests/runtime-file-policy.spec.ts`：从 `removed`、`retained` 夹具及 `nextRuntimeFileExclusion('outer/fs-ext/...')` 断言中移除已随 `runtime-file-policy.ts` 退役的 `fs-ext` 构建产物规则断言，其余所有 `node-pty` / `sharp` / `libreoffice` / `koffi` / `domino` / `pnpm` 规则测试全部保留。
- `app/dsh-desktop-next/tests/shared/mac-universal.spec.ts`：移除 `tracks the fs-ext binding for both CPU architectures at the installed Electron ABI` 用例，其余 `sharp` 与 `uv` / `node-pty` universal 校验用例全部保留。
- `app/dsh-desktop-next/tests/shared/verify-packaged-runtime.spec.ts`：移除 `REQUIRED_POSIX_FS_EXT_ENTRIES` 辅助映射引用、`expect(ALLOWED_SMART_UNPACK_PACKAGE_ROOTS).toContain('node_modules/fs-ext')`、`requires the %s architecture %s fs-ext binding` 与 `pins fs-ext ABI manifests to the ABI of the installed Electron` 用例，`FORBIDDEN_MACOS_UNIVERSAL_ENTRIES` 等其他所有打包 ASAR / 物理清单与边界用例全部保留。
