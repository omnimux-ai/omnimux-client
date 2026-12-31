# 修复门禁变异探针隔离副本的相对导入自动解析

## 目标

修复 `plugins/scripts/verify-gate-mutations.mjs` 中 `runtime-guard-ssh-unprotected` 因手工 `rewriteImports` 清单遗漏 `../media/catalog.js` 而导致的模块解析报错，改为基于目标文件原始目录自动重写隔离副本内的相对 ESM 导入说明符，使全部核心门禁变异探针恢复 `5/5` 击杀且不再因后续新增相对导入而失效。

## 假设

在 `verify-gate-mutations.mjs` 中以单遍词法扫描自动将静态、多行、再导出、副作用及动态相对导入（`./` 与 `../`）重写为基于原文件所在目录的 `file://` URL（同时跳过注释、普通字符串与模板字符串），并清空 `DEFAULT_MUTANTS` 中手工维护的 `rewriteImports` 列表后，全部 5 个核心门禁变异探针均可在隔离临时目录中无报错运行并达到 `5/5` 击杀，且未来门禁源文件新增相对导入时无需同步修改手工清单。

## 证伪方式

若以下任一情况发生则假设不成立：1) `node plugins/scripts/verify-gate-mutations.mjs` 仍出现 `errors > 0` 或 `survived > 0`；2) `rewriteRelativeImports` 误改注释、普通字符串、模板字符串或裸模块说明符（如 `node:fs`）；3) 在隔离副本撤回自动重写逻辑后，`plugins/scripts/verify-gate-mutations.test.mjs` 的断言未失败。

## 免调研声明

本改动为 L1 单脚本路径解析缺陷修复，仅在既有零依赖测试脚本 `plugins/scripts/verify-gate-mutations.mjs` 内将手工导入替换升级为基于 Node 内置 `node:path` 与 `node:url` 的自动重写，不新增依赖、不修改公共契约或业务安全守卫逻辑。

## 回归验证

### 变异探针隔离执行自动重写相对导入

- 输入范围：涵盖 `DEFAULT_MUTANTS` 全部 5 个核心门禁目标（`silent-catch-core.mjs`、`security-guard.mjs`、`check-pr-body.mjs`、`ssrf.js`、`runtime-guard.js`），以及包含单行导入、多行导入、再导出、副作用导入、动态导入、显式 `rewriteImports` 覆盖、裸模块说明符（`node:fs`）、行/块注释与字符串/模板字面量的混合输入，外加未声明同级与上级相对导入的临时多文件夹具。
- 性质：隔离副本中的全部相对 ESM 导入说明符应解析至原目标文件目录对应的真实 `file://` URL，显式 `rewriteImports` 覆盖继续按传入 `rootDir` 生效，注释与字符串/模板字面量及裸说明符保持原样不变，`DEFAULT_MUTANTS` 达成 `5/5` 击杀、`0` 存活、`0` 报错。
- 属性用例：`plugins/scripts/verify-gate-mutations.test.mjs`
- 撤回后失败：在内存暂存原实现并移除 `rewriteRelativeImports` 内的自动词法重写后运行 `node --test plugins/scripts/verify-gate-mutations.test.mjs`，退出码为 1（4 条中 1 通过、3 失败）：`runMutationSuite kills all 5 core gate semantic mutants with zero survivors` 报 `AssertionError [ERR_ASSERTION]: 3 !== 5`（`security-guard-delete-removed` 与 `runtime-guard-ssh-unprotected` 报 `Cannot find module`），`rewriteRelativeImports` 用例报 `AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value`（`false == true`），`undeclared-relative-import` 用例报 `AssertionError [ERR_ASSERTION]: false !== true`（`unmutated baseline probe failed`）。
- 恢复后通过：恢复修复代码后运行同一命令，`4/4` 通过（退出码 0），并运行 `node plugins/scripts/verify-gate-mutations.mjs` 实测 `5/5 killed (survived=0, errors=0)`。

兄弟路径排查：已逐一核查 `DEFAULT_MUTANTS` 全部 5 个目标文件导入（`silent-catch-core.mjs`、`check-pr-body.mjs`、`ssrf.js` 仅依赖 Node 内置模块；`security-guard.mjs` 依赖同级与上级 3 个相对模块；`runtime-guard.js` 依赖 `../media/cost-guard.js`、`../media/catalog.js`、`../media/collect.js`），全部已由自动重写覆盖并清空手工 `rewriteImports`。
