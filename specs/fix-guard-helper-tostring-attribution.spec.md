# 修复：存活具名用例内零参 helper.toString() 序列化归因到调用方用例 (#791)

> Issue: [#791](https://github.com/omnimux-ai/omnimux-client/issues/791)

## 背景与根因

部分真实浏览器 E2E 测试（如 `plugins/plugins/omnimux-workflow/tests/e2e/unified-text-audio-slot-wells.e2e.test.mjs:591` 与 `plugins/plugins/omnimux-workflow/tests/e2e/canvas-group-capabilities.e2e.test.mjs:685`）将浏览器断言逻辑定义在顶层纯断言 helper（如 `driveBrowser`）内，再在存活具名 `test(...)` 用例中以零参 `driveBrowser.toString()` 序列化后传给 `ego-browser nodejs` 执行器。

延续 PR #776（`#773`）后，`plugins/scripts/test-authoring-inspection.mjs` 仍将除直接 `CallExpression`（`parent.callee === node && !parent.optional`）外的所有引用一律记为 `escapedHelpers`。由此造成双侧死锁：
1. 原位修改 `driveBrowser` 中的旧断言（如 `.wf-slot-well` 从 `44` 改为 `56`）时，`analyzeHelperAttribution` 因 `escapedHelpers.has('driveBrowser')` 返回 `changedCases: []`，即便在 `specs/*.spec.md` 的 `## 旧标准变更` 点名声明全部具名调用方也会被 `verify-test-standard-declarations.mjs` 硬拒（`declarable: false`）；
2. 将含动态 `await import(...)` 的顶层函数整体挪入 `test(...)` 内部又会改变动态导入可达性档位（`module -> live-case`），触发 `dynamic-test-execution-needs-review`。

## 方案与安全边界

- 在 `collectAssertionFacts` 的 `visit` 遍历中增传 `grandparent` 父链指针，仅当顶层纯断言 helper 标识符处于**未跳过、非独占、且直接位于活跃具名 `test`/`it` 用例内（`!inSkipped && caseName !== null && activeHelper === null`）**，并以严格非可选链、非计算属性的零参成员调用 `helper.toString()`（`parent.type === 'MemberExpression' && !parent.optional && !parent.computed && parent.property.name === 'toString'` 且 `grandparent.type === 'CallExpression' && !grandparent.optional && grandparent.arguments.length === 0`）出现时，不将其纳入 `escapedHelpers`。
- 对命中上述精确形态的 `CallExpression`，同步计入 `helperCallsTotal`、`helperCallsInCases` 与 `helperCallerCases`，并通过 `recordFact` 记入独立指纹 `{ type: 'HelperToString', name: calleeName }` 到所在具名用例，从而与直接调用 `HelperCall` 区分，防止在具名用例中悄然删除序列化调用或改写为普通空调用。
- 维持严格 fail-closed 边界：模块顶层、`beforeEach` 钩子、`describe` 回调、普通非 helper 函数体、`test.skip`/`test.only`、动态标题用例、带参 `helper.toString(1)`、计算属性 `helper['toString']()`、可选链 `helper?.toString()` / `helper.toString?.()`、`helper.toString.call(...)`、逗号间接调用 `(0, helper.toString)()`、属性赋值/删除、未调用引用 `const r = helper.toString`、局部或形参遮蔽、掏空/删改名、`after` 为死代码补调用及跨用例补窟一律保持硬拒绝。

## 假设

当顶层纯断言 helper 在改前后均未逃逸、未被遮蔽，仅在存活具名 `test`/`it` 用例内以严格零参 `helper.toString()` 序列化执行（或按既有规则被存活具名用例排他直接调用）且改前后均有至少一个活跃具名调用方时，原位改写该 helper 内断言可通过全部调用方具名用例精确代表并强制进入 `## 旧标准变更` 与独立评审闭环，而不会放宽任何无主断言、逃逸、遮蔽或动态风险边界。

## 证伪方式

以下任一情形出现即证伪上述假设：
1. 存活具名用例内以零参 `driveBrowser.toString()` 序列化的顶层纯断言 helper 原位修改断言后，`inspectTestStandardChange` 仍返回 `changedCases: []`，或 `verifyTestStandardDeclarations` 在完整声明调用方后仍拒绝放行。
2. 将零参 `helper.toString()` 放到顶层、`beforeEach`、`describe` 回调、非 helper 函数、`test.skip`/`test.only`、动态用例、或改写为带参/计算属性/可选链/`.call`/赋值/遮蔽/删掉序列化调用/掏空 helper/跨用例补窟时，守卫错误放行或退化出无声明通道。
3. `test-authoring-inspection.test.mjs`、`verify-test-standard-declarations.test.mjs`、`guard-anti-cheat.test.mjs` 任一既有守卫契约发生回归。

## 回归验证

### 存活具名用例零参 helper.toString() 归因与逃逸边界

- 输入范围：包含顶层 `async function driveBrowser(cfg)` 与 `await import('node:assert/strict')` 的序列化 E2E 测试文本对（覆盖单具名调用 `44 -> 56`、多具名调用方排序、纯新增断言、删除 `.toString()` 调用点、偷换 `.toString()` 为直接调用 `driveBrowser()`、跨用例补窟，以及顶层/`beforeEach`/`describe`/普通函数/`test.skip`/`test.only`/动态标题、未调用引用、`toString(1)`、`['toString']()`、`?.toString()`、`toString?.()`、`.toString.call()`、`(0, h.toString)()`、覆盖/`delete`、局部/形参遮蔽、掏空/改名、断链、死代码补调用等完整对抗矩阵）。
- 性质：仅在存活具名用例严格零参 `.toString()` 下改写断言时，`inspectTestStandardChange` 返回 `reason: 'test-assertion-removed-or-rewritten'`、`attributionMigration: false` 且 `changedCases` 精确列出排序后的全部具名调用方；删掉或偷换调用点及跨用例补窟均命中原调用方用例；纯新增放行；全部对抗变体保持 `allowed: false`、`changedCases: []` 且无 `attributionMigration`。
- 属性用例：`plugins/scripts/test-authoring-inspection.test.mjs`
- 撤回后失败：写入回归测试后、修改 `plugins/scripts/test-authoring-inspection.mjs` 前运行 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs`，`plugins/scripts/test-authoring-inspection.test.mjs:1206` 报 `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: actual: [] vs expected: [ 'Issue #339: unified text and audio slot wells' ]`。
- 恢复后通过：写入 `plugins/scripts/test-authoring-inspection.mjs` 修复并重跑 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs plugins/scripts/guard-anti-cheat.test.mjs`，全部 143 条用例通过（`pass 143, fail 0, skipped 0`），退出码为 0。

### CI 声明门禁对零参 helper.toString() 序列化用例的闭环校验

- 输入范围：基于真实 Git 夹具仓库提交序列（零参 `driveBrowser.toString()` 具名用例未声明改写、补充对应具名 `## 旧标准变更` 声明，以及在伪造 `:: *` 与具名声明掩护下混入 `toString(1)`、顶层 `toString()`、`test.skip` 内 `toString()` 与掏空 helper 的对抗提交）。
- 性质：`verifyTestStandardDeclarations` 对未声明改写阻断并开放具名用例声明通道（`declarable: true`、`missing: ['e2e serialized']`）；补全声明后校验通过（`violations.length === 0`）；所有越界逃逸与掏空提交即使携带 `:: *` 与具名声明仍硬拒（`violations.length === 1`、`declarable: false`）。
- 属性用例：`plugins/scripts/verify-test-standard-declarations.test.mjs`
- 撤回后失败：修复前运行 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs`，`plugins/scripts/verify-test-standard-declarations.test.mjs:509` 报 `AssertionError [ERR_ASSERTION]: false !== true`（`undeclared.violations[0].declarable` 为 `false`）。
- 恢复后通过：应用修复并重跑 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs plugins/scripts/guard-anti-cheat.test.mjs`，全部 143 条用例通过（`pass 143, fail 0, skipped 0`），退出码为 0。
