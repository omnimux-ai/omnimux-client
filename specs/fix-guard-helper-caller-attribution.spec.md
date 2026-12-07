# 修复：仅被具名用例调用的顶层纯断言 helper 原位改写归因到调用方用例 (#773)

> Issue: [#773](https://github.com/omnimux-ai/omnimux-client/issues/773)

## 背景与根因

延续 PR #392 的顶层断言 helper 保护脉络：真实浏览器 E2E 与集成测试（如 `plugins/plugins/omnimux-workflow/tests/e2e/canvas-mention-ux.e2e.test.mjs`）常将浏览器断言逻辑放在顶层纯断言 helper（如 `driveBrowser`）内，再由具名 `test(...)` 直接调用。此前 `plugins/scripts/test-authoring-inspection.mjs` 对这类顶层 helper 的原位断言改写一律将其记入 `unattributedAssertions`（`changedCases: []`、`attributionMigration: false`），在 `verify-test-standard-declarations.mjs` 下表现为不可声明死锁（`declarable: false`），即便调用方具名用例已在 `## 旧标准变更` 逐条声明也无法进入独立评审；而将含既有动态下标表达式的顶层函数挪入 `test(...)` 又会改变可达性档位触发 `dynamic-test-member-needs-review`。

## 方案与安全边界

- 在 `collectAssertionFacts` 中基于 `referenceIdentifiers(ast)` 与节点父指针追踪四项纯静态结构事实：`helperOwnAssertions`（helper 内断言多重集）、`helperNestedCalls`（helper 内调用子 helper 多重集）、`helperCallerCases`（活跃具名 `test`/`it` 直接调用方集合）与 `escapedHelpers`（任何非 `parent.callee === node && !parent.optional` 直接调用的引用，如 `export`、赋值别名、参数传递、可选链调用或成员存取等）。
- 在 `analyzeHelperAttribution` 中仅当 helper 及其沿 `helperCallEdges` 传递回溯的全部上层调用方 helper 均未逃逸、未被遮蔽（`shadowedHelpers`）、无任何非 helper 无主/动态/钩子/顶层调用点（`helperCallsInNonHelperUnattributed === 0`），且在 `before` 与 `after` 均至少存在 1 个活跃具名调用方用例时，将其视为可排他归因到具名调用方用例。
- 当 `inspectTestStandardChange` 检测到**仅有**满足上述条件的顶层 helper 内部断言或子 helper 调用减少、且无非 helper 无主削弱或不可归因 helper 削弱时，将 `beforeAttr.cases` 并入具名 `weakenedCases`（必须通过 `## 旧标准变更` 逐条点名声明并通过独立评审）；任何逃逸、遮蔽、无主调用、仅 `skip` 调用、空体/删改名、`after` 断链、跨用例补条填窟或混入风险构造仍维持硬拒绝（`changedCases: []`、`attributionMigration: false`、`declarable: false`）。

## 假设

当顶层纯断言 helper（及其传递调用链上的全部上层 helper）在修改前后均未逃逸、未被局部遮蔽、不存在任何顶层/动态/钩子/仅跳过用例调用点且始终由至少一个活跃具名 `test`/`it` 用例排他调用时，原位改写该 helper 内断言或嵌套子 helper 调用的变更可以通过调用方具名用例集合精确代表，从而在不放宽任何无主断言、死代码、逃逸或跨用例补条边界的前提下打通 `## 旧标准变更` 声明与独立评审闭环。

## 证伪方式

以下任一情形出现即证伪上述假设：
1. 仅由具名 `test`/`it` 排他调用的顶层纯断言 helper（含 `driveBrowser` 类嵌套异步函数）在原位修改业务断言后，`inspectTestStandardChange` 仍返回 `changedCases: []`，或 `verify-test-standard-declarations` 未能通过声明全部调用方放行。
2. 当 helper 存在任一逃逸引用（`export`、别名赋值、高阶函数传参、可选链调用）、局部遮蔽/重赋值、顶层/动态/钩子/`test.skip` 调用、体内清空/改名断链、传递外层 helper 逃逸，或跨用例在无关 `other` 中补回同指纹断言时，守卫放行或退化出可绕过声明的通道。
3. 既有 `test-authoring-inspection.test.mjs`、`verify-test-standard-declarations.test.mjs` 与 `guard-anti-cheat.test.mjs` 中任一现有守卫契约发生回归。

## 回归验证

### 顶层纯断言 helper 调用方归因与逃逸边界

- 输入范围：含顶层纯断言 helper 的 ESM 测试文本对（覆盖单具名调用 E2E 异步箭头内嵌断言、多具名调用方排序、`outerCheck -> innerCheck` 传递调用链及删内层调用、helper 内纯新增、未改动兄弟 helper 共存，以及 `check(0)` / 动态标题循环 / `beforeEach` / `export` / 别名赋值 / 回调传参 / `check?.()` / 死 helper / 仅 `test.skip` 调用 / 掏空与重命名断链 / 跨用例补窟 / 混合非 helper 无主削弱 / 传递外层逃逸与风险注入等对抗矩阵）。
- 性质：仅在无逃逸、无遮蔽、无无主调用且改前后均存在活跃具名调用方时，`inspectTestStandardChange` 返回 `reason: 'test-assertion-removed-or-rewritten'` 且 `changedCases` 精确列出排序后的全部调用方具名用例（跨用例补回亦不放行）；上述所有对抗场景均维持 `allowed: false`、`changedCases: []` 且不开放 `attributionMigration`。
- 属性用例：`plugins/scripts/test-authoring-inspection.test.mjs`
- 撤回后失败：在添加回归测试后、尚未于 `plugins/scripts/test-authoring-inspection.mjs` 写入调用方归因逻辑前运行 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs`，`plugins/scripts/test-authoring-inspection.test.mjs:1022` 报 `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: actual: [] vs expected: ['e2e case']`（调用方用例未能进入 `changedCases`）。
- 恢复后通过：写入 `test-authoring-inspection.mjs` 修复并重跑 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs plugins/scripts/guard-anti-cheat.test.mjs`，全部 141 条用例通过（`pass 141, fail 0, skipped 0`），退出码为 0。

### CI 声明门禁对顶层纯断言 helper 的闭环校验

- 输入范围：基于真实 Git 夹具仓库提交序列（多具名调用方 `case A` / `case B` 共用顶层 `check` helper 时的无声明改写、仅声明单个调用方、声明全部调用方，以及同时伪造 `:: *` 与具名声明掩盖 `export { check }`、顶层 `check(0)`、死 helper 与掏空 helper 的对抗提交）。
- 性质：`verifyTestStandardDeclarations` 对无声明或漏声明仅点名缺失的具名调用方（`declarable: true`）；补全所有调用方后校验通过；对逃逸、无主调用、死 helper 与掏空 helper 即使存在 `:: *` 与全部具名声明仍维持 `violations.length === 1` 与 `declarable: false`。
- 属性用例：`plugins/scripts/verify-test-standard-declarations.test.mjs`
- 撤回后失败：在修复前运行 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs`，`plugins/scripts/verify-test-standard-declarations.test.mjs:432` 报 `AssertionError [ERR_ASSERTION]: false !== true`（`undeclared.violations[0].declarable` 为 `false`，未点名调用方 `['case A', 'case B']`）。
- 恢复后通过：应用修复并重跑 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs plugins/scripts/guard-anti-cheat.test.mjs`，全部 141 条用例通过（`pass 141, fail 0, skipped 0`），退出码为 0。

### 顶层纯断言 helper 形参遮蔽防护

- 输入范围：顶层纯断言 helper 在形参位置遮蔽同级/内层 helper 或递归自遮蔽（默认参数 `outerCheck(v, innerCheck = () => {})`、解构默认参数 `outerCheck(v, { innerCheck = () => {} } = {})`、递归自遮蔽 `check(v, check = () => {})` 以及 `before` 已存在 `outerCheck(innerCheck)` 参数遮蔽）。
- 性质：即使遮蔽发生于 `topLevelHelperNodes` 自身形参位，`shadowedHelpers` 也必须捕获该绑定使 `inspectTestStandardChange` 返回 `allowed: false`、`reason: 'test-assertion-removed-or-rewritten'`、`changedCases: []`、`attributionMigration: false`。
- 属性用例：`plugins/scripts/test-authoring-inspection.test.mjs`
- 撤回后失败：当 `node.params.forEach(checkShadowPattern)` 仍被误包裹在 `if (!topLevelHelperNodes.has(node))` 内时运行 `node --test plugins/scripts/test-authoring-inspection.test.mjs`，`plugins/scripts/test-authoring-inspection.test.mjs:1083` 报 `AssertionError [ERR_ASSERTION]: default param shadowing innerCheck: must stay denied (true !== false)`。
- 恢复后通过：将形参及内层绑定遮蔽检查移出 `!topLevelHelperNodes.has(node)` 门控并重跑 `node --test plugins/scripts/test-authoring-inspection.test.mjs plugins/scripts/verify-test-standard-declarations.test.mjs plugins/scripts/guard-anti-cheat.test.mjs`，全部 141 条用例通过（`pass 141, fail 0, skipped 0`），退出码为 0。
