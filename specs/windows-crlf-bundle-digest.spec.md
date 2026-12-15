# 修复 Windows CRLF 检出引起的共享包摘要漂移（#1036）

## 假设

如果共享包构建脚本在计算 `source-sha256` 头部摘要前将 `\r\n` 统一归一化为 `\n`、输出产物强制写回 LF，并在 `.gitattributes` 为对应共享源码目录与产物锁定 `text eol=lf`，那么 Windows 与 macOS/Linux 在执行 `pnpm --dir plugins run build:all` 后将生成逐字节一致的产物，不会把已跟踪的 `lib/*.js` 改脏而触发 `packaged-windows-build-receipt.ts` 预检失败。

## 证伪方式

在包含真实源码换行差异（LF 与 CRLF 双份夹具工作区）的隔离测试中，验证两者计算的摘要、产出的打包字节流与跨平台契约校验是否完全一致；并在真实仓库调度 `Desktop Packaged Smoke` Windows x64 构建，检查 `Build and verify unsigned NSIS installer` 是否通过洁净工作树预检。若摘要仍出现差异或 Windows 预检仍报任意共享包生成产物变脏，则证明假设不成立。

## 回归验证

### Windows CRLF 检出导致共享包 source-sha256 摘要漂移

- 输入范围：包含单文件与多文件输入、多行注释及对象字面量的共享包夹具源码树（分别以 LF 与 CRLF 换行符落盘），以及仓库 `.gitattributes` 行尾规则集。
- 性质：同一套共享包源码分别以 CRLF 和 LF 检出时，`computeGenerationCoreDigest`、`computeModelContractsDigest`、`computeClientSharedDigest` 与对应打包产物字节流必须完全一致，产物内部不含 `\r`，跨平台契约校验返回通过，且 `.gitattributes` 显式约束相关源码与产物为 `text eol=lf`。
- 属性用例：`plugins/scripts/verify-model-contract-bundles.test.mjs`
- 撤回后失败：仅撤回 `plugins/packages/generation-capabilities/scripts/bundle.mjs` 与 `plugins/packages/client-shared/scripts/bundle-model-contracts.mjs` 中的 `\r\n` 归一化后，运行 `node --test plugins/scripts/verify-model-contract-bundles.test.mjs`，用例 `CRLF and LF source checkouts yield identical digests and LF outputs across shared bundles` 触发 `AssertionError [ERR_ASSERTION]`（CRLF 摘要 `29860eac28eb...` 不等于 LF 摘要 `f80ab4429926...`），退出码 1。
- 恢复后通过：恢复归一化逻辑后执行 `node --test plugins/scripts/verify-model-contract-bundles.test.mjs`（5/5 通过）与 `node --test plugins/scripts/windows-build-portability.test.mjs`（11/11 通过），合计 16/16 全部通过，退出码 0。
