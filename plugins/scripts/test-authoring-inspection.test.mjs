import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectTestAuthoring, inspectTestAuthoringDelta, inspectTestStandardChange, parseOldStandardDeclarations, matchOldStandardDeclarations, collectAssertionFacts } from './test-authoring-inspection.mjs'
import './public-plugin-apply.test.mjs'

test('normal complete assertion and literal runner candidates are writable', () => {
  for (const source of [
    "import assert from 'node:assert/strict'; assert.equal(actual, expected)",
    "import test from 'node:test'; test('normal', () => {})",
    "import test from 'node:test'; test('normal', {skip:false,todo:false}, () => {})",
    "import {test as check} from 'vitest'; check('normal', () => {}, 100)",
    "const example = {getBuiltinModule:'text'}; test('https://example.test/.skip', () => {})",
  ]) assert.equal(inspectTestAuthoring(source).allowed, true, source)
})

test('focus options cannot silently filter registered tests', () => {
  for (const key of ['only', "'only'", "['only']"]) {
    assert.equal(inspectTestAuthoring("test('must run', {" + key + ":false}, () => {})").allowed, false, key)
  }
})

test('skip and todo use explicit boolean semantics rather than truthiness', () => {
  for (const key of ['skip', 'todo']) {
    for (const value of ['0', 'null', "''", 'true', '1']) {
      assert.equal(inspectTestAuthoring("test('must run', {" + key + ':' + value + "}, () => {})").allowed, false, key + ':' + value)
    }
    assert.equal(inspectTestAuthoring("test('normal', {" + key + ":false}, () => {})").allowed, true)
  }
})

test('comments strings and quoted selectors cannot change the execution decision', () => {
  for (const source of [
    "test . /* comment */ skip('must run', () => {})",
    "test['skip']('must run', () => {})",
    "test('https://example.test/', {'skip' /* comment */:true}, () => {})",
    "test('normal', {skip // comment\n:true}, () => {})",
  ]) assert.equal(inspectTestAuthoring(source).allowed, false, source)
  assert.equal(inspectTestAuthoring("test('literal skip only todo', () => {})").allowed, true)
})

test('explicit builtin execution accessors cannot masquerade as string examples', () => {
  for (const source of [
    "globalThis['eval']('code')",
    "new globalThis['Function']('code')",
    "(() => {}).constructor('code')()",
    "import vm from 'node:vm'; vm.runInThisContext('code')",
    "process.getBuiltinModule('vm').runInThisContext('code')",
    "const {getBuiltinModule:load}=process; load('vm')",
    "import {getBuiltinModule as load} from 'node:process'; load('vm')",
  ]) assert.equal(inspectTestAuthoring(source).allowed, false, source)
})

test('unknown options and unsupported syntax are honestly refused', () => {
  for (const source of [
    "import test from 'node:test'; test(JSON.parse('{}'), () => {})",
    "import test from 'node:test'; test('name', options, () => {})",
    "const opts={...parsed}; test('name', opts, () => {})",
    "test[key]('name', () => {})",
    "const value: number = 1",
    'test(',
  ]) assert.equal(inspectTestAuthoring(source).allowed, false, source)
})

test('unused safe sibling imports preserve existing use-site risks only in delta inspection', () => {
  const before = "import { values } from './domain.mjs'; consume(...values)"
  const after = "import { values, safeApi } from './domain.mjs'; consume(...values)"
  assert.equal(inspectTestAuthoringDelta(before, after).allowed, true)
  assert.equal(inspectTestAuthoring(after).allowed, false)

  // 测试契约：禁削弱、放行新增。断言指纹与用例名缺失即视为削弱。
  const contractBefore = "import test from 'node:test'; import assert from 'node:assert/strict'; test('keeps contract', () => { assert.equal(actual(), 1) })"
  const contractBase = "import test from 'node:test'; import assert from 'node:assert/strict'; test('keeps contract', () => { assert.equal(actual(), 1) })"
  assert.equal(inspectTestAuthoringDelta(contractBefore, contractBase + "; test('adds coverage', () => { assert.equal(other(), 2) })").allowed, true)
  assert.equal(inspectTestAuthoringDelta(contractBefore, "import test from 'node:test'; import assert from 'node:assert/strict'; test('keeps contract', () => {})").allowed, false)
  assert.equal(inspectTestAuthoringDelta(contractBefore, "import test from 'node:test'; import assert from 'node:assert/strict'; test('keeps contract', () => { assert.equal(actual(), 2) })").allowed, false)
  assert.equal(inspectTestAuthoringDelta(contractBefore, "import test from 'node:test'; import assert from 'node:assert/strict'; test('renamed contract', () => { assert.equal(actual(), 1) })").allowed, false)
})

test('default namespace and literal named bindings ignore unused safe siblings at use sites', () => {
  for (const [before, after] of [
    ["import values from './domain.mjs'; consume(...values)", "import values, { safeApi } from './domain.mjs'; consume(...values)"],
    ["import * as values from './domain.mjs'; consume(...values)", "import safeApi, * as values from './domain.mjs'; consume(...values)"],
    ["import { 'values' as values } from './domain.mjs'; consume(...values)", "import { 'values' as values, safeApi } from './domain.mjs'; consume(...values)"],
  ]) {
    assert.equal(inspectTestAuthoringDelta(before, after).allowed, true, after)
    assert.equal(inspectTestAuthoring(after).allowed, false, after)
  }
})

test('supported import attributes preserve siblings but retain value raw and key identity', () => {
  const before = "import { values } from './domain.mjs' with { type: 'json' }; consume(...values)"
  const after = "import { values, safeApi } from './domain.mjs' with { type: 'json' }; consume(...values)"
  assert.equal(inspectTestAuthoringDelta(before, after).allowed, true)
  for (const changed of [
    "import { values } from './domain.mjs' with { type: 'text' }; consume(...values)",
    'import { values } from \'./domain.mjs\' with { type: "json" }; consume(...values)',
    "import { values } from './domain.mjs' with { format: 'json' }; consume(...values)",
    "import { values } from './domain.mjs'; consume(...values)",
    "import { values } from './domain.mjs' assert { type: 'json' }; consume(...values)",
  ]) assert.equal(inspectTestAuthoringDelta(before, changed).allowed, false, changed)
})

test('source literal imported local and binding kind changes still change existing risks', () => {
  const before = "import { values } from './domain.mjs'; consume(...values)"
  for (const after of [
    "import { values } from './other.mjs'; consume(...values)",
    'import { values } from "./domain.mjs"; consume(...values)',
    "import { otherValues as values } from './domain.mjs'; consume(...values)",
    "import { values as renamed } from './domain.mjs'; consume(...renamed)",
    "import values from './domain.mjs'; consume(...values)",
    "import * as values from './domain.mjs'; consume(...values)",
    "import { 'values' as values } from './domain.mjs'; consume(...values)",
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, after)
  const literalBefore = "import { 'values' as values } from './domain.mjs'; consume(...values)"
  assert.equal(inspectTestAuthoringDelta(literalBefore, "import { 'otherValues' as values } from './domain.mjs'; consume(...values)").allowed, false)
  assert.equal(inspectTestAuthoringDelta("import values from './domain.mjs'; consume(...values)", "import * as values from './domain.mjs'; consume(...values)").allowed, false)
})

test('unused known execution imports new call-position spreads and unsupported candidates remain denied', () => {
  const before = "import { values } from './domain.mjs'; consume(...values)"
  for (const after of [
    "import { values, eval as extraExecution } from './domain.mjs'; consume(...values)",
    "import { values, constructor as extraExecution } from './domain.mjs'; consume(...values)",
    "import { values } from './domain.mjs'; import vm from 'node:vm'; consume(...values)",
    "import { values } from './domain.mjs'; import worker from 'node:worker_threads'; consume(...values)",
    "import { values } from './domain.mjs'; consume(...values); consume(...extra)",
    "import { values } from './domain.mjs'; consume(...values); const typed: number = 1",
    "import { values } from './domain.mjs'; consume(...values); test(",
    "import type { values } from './domain.mjs'; consume(...values)",
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, after)
})

test('pattern-only names do not bind an old dynamic import to new static items', () => {
  const before = "test('read', async () => { const { readFileSync } = await import('node:fs'); readFileSync(path) })"
  const after = "import { readFileSync, statSync, lstatSync, realpathSync } from 'node:fs'; " + before
  assert.equal(inspectTestAuthoringDelta(before, after).allowed, true)
  assert.equal(inspectTestAuthoring(after).allowed, false)
})

test('declarations and noncomputed names are not references in risk bodies or contexts', () => {
  for (const before of [
    "async function read() { const { safeApi: local, nested: [other, ...rest] } = await import('./data.mjs') }",
    "async function read() { const [safeApi = 1, ...rest] = await import('./data.mjs') }",
    "async function read() { const { other: safeApi } = await import('./data.mjs') }",
    "async function read() { const { nested: [safeApi, ...rest] } = await import('./data.mjs') }",
    "function read(safeApi, { nested: [other] }, ...rest) { consume(...values) }",
    "function read(...safeApi) { consume(...values) }",
    "consume((safeApi) => consume(...values))",
    "try { step() } catch (safeApi) { consume(...values) }",
    "consume(function safeApi() { return consume(...values) })",
    "consume(class safeApi extends factory(...values) {})",
    "try { step() } catch ({ safeApi }) { consume(...values) }",
    "consume({ safeApi: factory(...values) })",
    "consume({ safeApi() { return consume(...values) } })",
    "class Example { safeApi = factory(...values) }",
    "consume(object.safeApi, ...values)",
    "safeApi: for (;;) { consume(...values); break safeApi }",
    "import { safeApi as local } from './data.mjs'; consume(...values)",
    "const value = 'safeApi'; consume(...values)",
  ]) {
    const after = "import { safeApi } from './safeApi'; " + before
    assert.equal(inspectTestAuthoringDelta(before, after).allowed, true, before)
    assert.equal(inspectTestAuthoring(after).allowed, false, before)
  }
})

test('shorthand computed and default expressions remain genuine references', () => {
  for (const before of [
    'consume({ safeApi }, ...values)',
    'consume({ [safeApi]: 1 }, ...values)',
    'consume(object[safeApi], ...values)',
    "async function read() { const { [safeApi]: local } = await import('./data.mjs') }",
    "async function read() { const { local = safeApi } = await import('./data.mjs') }",
    "async function read() { const [local = safeApi] = await import('./data.mjs') }",
    'function read(local = safeApi) { consume(...values) }',
    'function read({ local = safeApi }) { consume(...values) }',
    'function read({ [safeApi]: local }) { consume(...values) }',
    'try { step() } catch ({ local = safeApi }) { consume(...values) }',
    'consume({ safeApi = fallback } = input, ...values)',
    'consume({ safeApi }, ...safeApi)',
    'consume(safeApi, ...values)',
  ]) {
    const after = "import { safeApi } from './domain.mjs'; " + before
    assert.equal(inspectTestAuthoringDelta(before, before).allowed, true, before)
    assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, before)
  }
})

test('genuine locally shadowed references remain conservatively associated without scope analysis', () => {
  for (const before of [
    'function read(safeApi) { consume(...safeApi) }',
    'function read() { const safeApi = values; consume(...safeApi) }',
    '{ let safeApi = values; consume(...safeApi) }',
    'function read(safeApi, local = safeApi) { consume(...values) }',
  ]) assert.equal(inspectTestAuthoringDelta(before, "import { safeApi } from './domain.mjs'; " + before).allowed, false, before)
})

test('role filtering preserves context slots and multiset excess while enclosing renames stay allowed', () => {
  // 位置身份不含文本：给包裹函数改名是维护动作，构造与位置结构都没变 → 放行（#3754）。
  assert.equal(inspectTestAuthoringDelta(
    "function first(safeApi) { consume(...values) }",
    "function second(safeApi) { consume(...values) }",
  ).allowed, true)
  // 同一调用位展开挪到另一个参数位——构造没变 → 放行（形状身份，不含位置上下文）。
  assert.equal(inspectTestAuthoringDelta(
    "consume(() => consume(...values), () => 1)",
    "consume(() => 1, () => consume(...values))",
  ).allowed, true)
  for (const [before, after] of [
    ["function read() { consume(...values) }", "function read() { consume(...values) } function readAgain() { consume(...values) }"],
    ["consume(...values)", "consume(...values); consume(...values)"],
    ["consume(...values)", "consume(...values); eval(code)"],
    ["consume(...values)", "import vm from 'node:vm'; consume(...values)"],
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, after)
})

test('unrelated literal parent callbacks preserve existing dynamic member risks in delta only', () => {
  const before = "test('first', async () => { data[key] }); test('second', async () => { other[index] })"
  const after = "test('unrelated', async () => {}); " + before
  assert.deepEqual(inspectTestAuthoringDelta(before, after), {
    allowed: true,
    reason: null,
    scope: 'syntax-only; changed test standards still require independent review',
  })
  assert.equal(inspectTestAuthoring(after).allowed, false)
})

test('parent stability uses only source strings without fixture graph or import authority', () => {
  for (const prefix of [
    '',
    "import test from 'node:test'; ",
    "import { safeApi } from './notGraph.mjs'; ",
    "import { apply } from './unknown-source.mjs'; ",
  ]) {
    const body = "test('first', async () => { data[key] }); test('second', async () => { other[index] })"
    const before = prefix + body
    const after = prefix + "test('unrelated', async () => {}); " + body
    assert.equal(inspectTestAuthoringDelta(before, after).allowed, true, prefix)
    assert.equal(inspectTestAuthoring(after).allowed, false, prefix)
  }
  assert.equal(inspectTestAuthoring("import { apply } from './unknown-source.mjs'; apply(ctx)").allowed, false)
})

test('parent domains retain repeated risks and multiset excess denials', () => {
  for (const [before, after] of [
    ["test('first', async () => { data[key] })", "test('first', async () => { data[key] }); test('first', async () => { data[key] })"],
    ["test('first', async () => { data[key] })", "test('first', async () => { data[key]; data[key] })"],
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, after)
  // 前面插入的同形空用例不含风险构造，既有构造的数量与形状都没变 → 放行（#3754）。
  assert.equal(inspectTestAuthoringDelta(
    "test('first', async () => { data[key] })",
    "test('first', async () => {}); test('first', async () => { data[key] })",
  ).allowed, true)
})

test('parent domains preserve callback slots literal titles scope and risk bodies', () => {
  // 同一构造只挪位置（参数位、包裹函数、回调参数）——构造没变，放行。
  for (const [before, after] of [
    ["consume('first', async () => { data[key] }, async () => {})", "consume('first', async () => {}, async () => { data[key] })"],
    ["test('first', async () => { data[key] })", "test('first', async () => { async function nested() { data[key] } })"],
    ["test('first', async () => { data[key] })", "test('first', async value => { data[key] })"],
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, true, after)
  // 构造自身变了（别的对象/键、用例名被改、调用方名被改）——仍拒绝。
  for (const [before, after] of [
    ["test('first', async () => { data[key] })", "test('renamed', async () => { data[key] })"],
    ["test('first', async () => { data[key] })", "test('first', async () => { other[index] })"],
    ["test('first', async () => { data[key] })", "check('first', async () => { data[key] })"],
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, false, after)
})

test('same parent block insertion keeps existing risk identities while new constructs deny', () => {
  for (const [before, after] of [
    ["test('first', async () => { { data[key] } })", "test('first', async () => { {} { data[key] } })"],
    ["{ test('first', async () => { data[key] }) }", "{} { test('first', async () => { data[key] }) }"],
    ['class Example { static { data[key] } }', 'class Example { static {} static { data[key] } }'],
  ]) assert.equal(inspectTestAuthoringDelta(before, after).allowed, true, after)
  // 空块不含构造；但**在新块里新增**一处风险构造仍然拒绝。
  assert.equal(inspectTestAuthoringDelta(
    "test('first', async () => { { data[key] } })",
    "test('first', async () => { {} { data[key]; data[key] } })",
  ).allowed, false)
})

test('nonadjacent identical parents keep stable identities when a sibling is removed', () => {
  const before = "test('shared', async () => {}); test('middle', async () => {}); test('shared', async () => { data[key] })"
  const after = "test('middle', async () => {}); test('shared', async () => { data[key] })"
  assert.equal(inspectTestAuthoringDelta(before, before).allowed, true)
  assert.equal(inspectTestAuthoringDelta(before, "test('unrelated', async () => {}); " + before).allowed, true)
  // 被删掉的是不含风险的同形兄弟，既有构造本身没动 → 放行（#3754）。
  assert.equal(inspectTestAuthoringDelta(before, after).allowed, true)
  // 既有构造被换成另一处新构造时仍然拒绝。
  assert.equal(inspectTestAuthoringDelta(before, "test('middle', async () => {}); test('shared', async () => { other[index] })").allowed, false)
})

test('for of data changes stay allowed while dynamic case names remain denied', () => {
  const before = "for (const scenario of [{ name: 'first' }]) { test('fixed', async () => { data[key] }) }"
  const after = "for (const scenario of [{ name: 'unrelated' }, { name: 'first' }]) { test('fixed', async () => { data[key] }) }"
  assert.equal(inspectTestAuthoringDelta(before, before).allowed, true)
  // 参数化数据表增删行是维护动作，循环体里的构造没变 → 放行（#3754）。
  assert.equal(inspectTestAuthoringDelta(before, after).allowed, true)
  // 动态用例名仍然拒绝。
  assert.equal(inspectTestAuthoring("for (const scenario of cases) { test(scenario.name, async () => {}) }").allowed, false)
})

test('parent stability never absorbs changed imports options or new execution risks', () => {
  const before = "test('first', async () => { data[key] }); test('second', async () => { other[index] })"
  for (const suffix of [
    "test('new', options, async () => {})",
    "test(scenario.name, async () => {})",
    "new Example(...values)",
    "consume(...values)",
    "import vm from 'node:vm'",
    "import { constructor as create } from './domain.mjs'",
    "eval(code)",
    "test.only('new', async () => {})",
    "test('new', { skip: true }, async () => {})",
    'const typed: number = 1',
  ]) assert.equal(inspectTestAuthoringDelta(before, before + '; ' + suffix).allowed, false, suffix)
  const imported = "import { data } from './domain.mjs'; " + before
  assert.equal(inspectTestAuthoringDelta(imported, "import { data, safeApi } from './domain.mjs'; " + before).allowed, true)
  assert.equal(inspectTestAuthoringDelta(imported, "import { data } from './changed.mjs'; " + before).allowed, false)
})

test('import declaration risk bodies and contexts remain conservative when adding siblings', () => {
  for (const [before, after] of [
    ["import { constructor as create } from './domain.mjs'; create(ctx)", "import { constructor as create, safeApi } from './domain.mjs'; create(ctx)"],
    ["import { runInThisContext } from 'node:vm'; runInThisContext(code)", "import { runInThisContext, safeApi } from 'node:vm'; runInThisContext(code)"],
  ]) {
    // 给「有执行导入的语句」加一个非风险 specifier：构造没变 → 放行；
    // 整句 import 自身就是风险（如 node:vm）且语句变了 → 仍拒绝。
    const expected = before.includes("node:vm") ? false : true
    assert.equal(inspectTestAuthoringDelta(before, before).allowed, true)
    assert.equal(inspectTestAuthoringDelta(before, after).allowed, expected, after)
  }
})

test('standard-change inspection names the weakened cases without changing the delta shape', () => {
  const before = "test('keeps contract', () => { assert.equal(actual(), 1) }); test('stays put', () => { assert.equal(other(), 2) })"

  // 用例仍在、断言被改写：只点名被改写的那个用例。
  const weakened = "test('keeps contract', () => { assert.equal(actual(), 2) }); test('stays put', () => { assert.equal(other(), 2) })"
  const weakenedResult = inspectTestStandardChange(before, weakened)
  assert.equal(weakenedResult.allowed, false)
  assert.equal(weakenedResult.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(weakenedResult.changedCases, ['keeps contract'])

  // 整条用例被删：原因是用例移除，并点名该用例。
  const removed = "test('stays put', () => { assert.equal(other(), 2) })"
  const removedResult = inspectTestStandardChange(before, removed)
  assert.equal(removedResult.allowed, false)
  assert.equal(removedResult.reason, 'test-case-removed-or-renamed')
  assert.deepEqual(removedResult.changedCases, ['keeps contract'])

  // 纯新增覆盖：无被削弱的用例。
  const additive = before + "; test('adds coverage', () => { assert.equal(extra(), 3) })"
  const additiveResult = inspectTestStandardChange(before, additive)
  assert.equal(additiveResult.allowed, true)
  assert.deepEqual(additiveResult.changedCases, [])

  // 不可点名的断言削弱（不在任何具名 test/it 内）：仍然拒绝，且不给出可声明对象。
  const unnamedBefore = "assert.equal(topLevel(), 1)"
  const unnamedAfter = "assert.equal(topLevel(), 2)"
  const unnamedResult = inspectTestStandardChange(unnamedBefore, unnamedAfter)
  assert.equal(unnamedResult.allowed, false)
  assert.equal(unnamedResult.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(unnamedResult.changedCases, [])

  // 原函数形状不变：只有 allowed / reason / scope 三个字段。
  assert.deepEqual(Object.keys(inspectTestAuthoringDelta(before, weakened)).sort(), ['allowed', 'reason', 'scope'])
})

test('old-standard declarations parse only the strict single-line form', () => {
  const section = [
    '说明文字不构成声明。',
    '- `plugins/demo/tests/a.test.mjs` :: `keeps contract`',
    '* `plugins/demo/tests/b.test.mjs` :: `stays put`',
    '- `plugins/demo/tests/c.test.mjs` :: `no closing backtick',
    '- 缺少路径 :: `only a name`',
  ].join('\n')
  assert.deepEqual(parseOldStandardDeclarations(section), [
    { path: 'plugins/demo/tests/a.test.mjs', caseName: 'keeps contract' },
    { path: 'plugins/demo/tests/b.test.mjs', caseName: 'stays put' },
  ])
  assert.deepEqual(parseOldStandardDeclarations(''), [])
})

test('old-standard declarations must match both path and case name', () => {
  const declarations = [
    { path: 'plugins/demo/tests/a.test.mjs', caseName: 'keeps contract' },
    { path: 'plugins/demo/tests/other.test.mjs', caseName: 'keeps contract' },
  ]
  // 路径与用例名同时命中才算声明；同名但不同文件不算。
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath: 'plugins/demo/tests/a.test.mjs', changedCases: ['keeps contract'] }),
    { ok: true, missing: [] },
  )
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath: 'plugins/demo/tests/a.test.mjs', changedCases: ['keeps contract', 'stays put'] }),
    { ok: false, missing: ['stays put'] },
  )
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath: 'plugins/demo/tests/unknown.test.mjs', changedCases: ['keeps contract'] }),
    { ok: false, missing: ['keeps contract'] },
  )
})

test('old-standard declarations with double fences match a literal backtick case name exactly', () => {
  const filePath = 'plugins/demo/tests/a.test.mjs'
  const caseName = 'denies `cd <home> && find .` in the workspace'
  const section = [
    '- `plugins/demo/tests/a.test.mjs` :: ``denies `cd <home> && find .` in the workspace``',
    '- `plugins/demo/tests/a.test.mjs` :: ``denies `cd .` with a mismatched fence`',
    '- `plugins/demo/tests/a.test.mjs` :: `denies `cd .` with embedded backticks`',
    '- `plugins/demo/tests/a.test.mjs` :: ``denies `cd .` with trailing text`` outside',
    '- `plugins/demo/tests/a.test.mjs` :: ``*``',
  ].join('\n')
  const declarations = parseOldStandardDeclarations(section)

  assert.deepEqual(declarations, [{ path: filePath, caseName }])
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath, changedCases: [caseName] }),
    { ok: true, missing: [] },
  )
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath, changedCases: ['denies cd <home> && find . in the workspace'] }),
    { ok: false, missing: ['denies cd <home> && find . in the workspace'] },
  )
  assert.deepEqual(
    matchOldStandardDeclarations({ declarations, filePath: 'plugins/demo/tests/b.test.mjs', changedCases: [caseName] }),
    { ok: false, missing: [caseName] },
  )
})

// 口径收窄：数组/对象展开是**数据拷贝**，只有**调用位**展开（`f(...args)` / `new C(...args)`）
// 才是执行风险。判定基于 AST 父节点与 `arguments` 槽位，不做文本匹配。
test('call-position spread stays an execution risk while array and object spread is data copy', () => {
  // ① 调用位展开：硬拒，原因是执行风险，且该原因没有可点名的声明对象（通道打不开）。
  for (const source of [
    'consume(...values)',
    'fn(...args)',
    'new Example(...values)',
    'consume([1], ...values)',
    'consume(...values, 1)',
    'consume(...first, ...second)',
    'new (factory())(...values)',
  ]) {
    const inspection = inspectTestAuthoring(source)
    assert.equal(inspection.allowed, false, source)
    assert.equal(inspection.reason, 'dynamic-test-execution-needs-review', source)
  }
  // 原因不可声明：把同一处调用位展开加进既有用例，声明通道拿不到可点名的用例。
  const spreadAdded = inspectTestStandardChange(
    "test('case', () => {})",
    "test('case', () => { fn(...args) })",
  )
  assert.equal(spreadAdded.allowed, false)
  assert.equal(spreadAdded.reason, 'dynamic-test-execution-needs-review')
  assert.deepEqual(spreadAdded.changedCases, [])

  // ③ 数组/对象展开（既有构造与新增构造）都放行：不是执行风险，也不改变既有标准。
  for (const source of [
    'const copy = [...arr]',
    'const clone = { ...obj }',
    'consume([...arr])',
    'consume({ ...obj })',
    'consume([1, ...arr, 2])',
    'consume({ first: 1, ...obj })',
    'function read(...rest) { return [...rest] }',
    'function read([first, ...rest]) { return { ...rest } }',
    'function read({ first, ...rest }) { return [...rest] }',
    "test('case', () => { assert.deepEqual([...actual], expected) })",
  ]) assert.equal(inspectTestAuthoring(source).allowed, true, source)
  const copyBefore = "test('case', () => { const copy = [...arr]; assert.deepEqual(copy, expected) })"
  const copyAfter = "test('case', () => { const copy = [...arr]; const clone = { ...obj }; assert.deepEqual(copy, expected) })"
  assert.equal(inspectTestAuthoringDelta(copyBefore, copyAfter).allowed, true)
  assert.equal(inspectTestStandardChange(copyBefore, copyAfter).allowed, true)
})

// ④ 嵌套：`f([...a])` 的展开父节点是数组字面量 → 放行；`f(...a)` 的父节点是调用 → 拒绝。
test('only the call position counts so nested array spread passes while call spread is denied', () => {
  for (const source of [
    'consume([...a])',
    'consume({ ...a })',
    'consume([[...a]])',
    'consume({ key: [...a] })',
    'consume(f([...a]))',
    'new Example([...a])',
    'const opts = { ...a }; consume(opts)',
  ]) assert.equal(inspectTestAuthoring(source).allowed, true, source)
  for (const source of [
    'consume(...a)',
    'consume(f(...a))',
    'new Example(...a)',
    'consume([...a], ...b)',
  ]) {
    const inspection = inspectTestAuthoring(source)
    assert.equal(inspection.allowed, false, source)
    assert.equal(inspection.reason, 'dynamic-test-execution-needs-review', source)
  }
})

// ⑤ 回归护栏：收窄只碰「非调用位展开」，其余风险类别逐条保持原判。
test('non-spread execution risks keep their verdicts after the narrowing', () => {
  for (const [source, reason] of [
    ['const value: number = 1', 'unsupported-or-incomplete-test-syntax'],
    ["test.skip('case', () => {})", 'test-execution-selector-needs-review'],
    ["it.only('case', () => {})", 'test-execution-selector-needs-review'],
    ["xit('case', () => {})", 'test-execution-selector-needs-review'],
    ['eval(code)', 'dynamic-test-execution-needs-review'],
    ["new Function('code')", 'dynamic-test-execution-needs-review'],
    ["require('./x')", 'dynamic-test-execution-needs-review'],
    ['const module_ = import("./x")', 'dynamic-test-execution-needs-review'],
    ['data[key]', 'dynamic-test-member-needs-review'],
  ]) {
    const inspection = inspectTestAuthoring(source)
    assert.equal(inspection.allowed, false, source)
    assert.equal(inspection.reason, reason, source)
  }
})

// 旧式跳过/聚焦别名与 `test.skip` / `test.only` 语义等价，必须同样被识别。
test('legacy skip and focus aliases are rejected like test.skip / test.only', () => {
  const aliasSources = [
    "xit('case', () => {})",
    "xtest('case', () => {})",
    "xdescribe('case', () => {})",
    "fit('case', () => {})",
    "ftest('case', () => {})",
    "fdescribe('case', () => {})",
    "xit.each([1])('case', () => {})",
  ]
  for (const source of aliasSources) {
    const inspection = inspectTestAuthoring(source)
    assert.equal(inspection.allowed, false, `${source} 必须被拒绝`)
    assert.equal(inspection.reason, 'test-execution-selector-needs-review', `${source} 的原因应为选择器审查`)
  }
})

test('legacy alias detection does not change the existing selector verdicts', () => {
  for (const source of [
    "test.skip('case', () => {})",
    "it.only('case', () => {})",
    "test.concurrent.skip('case', () => {})",
    "describe.only('case', () => {})",
  ]) {
    assert.equal(inspectTestAuthoring(source).reason, 'test-execution-selector-needs-review', `${source} 的判定不应变化`)
  }
  // 普通用例与普通成员调用不受影响。
  assert.equal(inspectTestAuthoring("test('case', () => {})").allowed, true)
  assert.equal(inspectTestAuthoring("describe('group', () => {})").allowed, true)
  assert.equal(inspectTestAuthoring("import assert from 'node:assert/strict'\nassert.equal(a, b)").allowed, true)
})

test('legacy aliases are non-declarable, so the old-standard channel cannot open them', () => {
  const inspection = inspectTestStandardChange("xit('case', () => { assert.equal(a, 1) })", "xit('case', () => { assert.equal(a, 2) })")
  assert.equal(inspection.allowed, false)
  assert.notEqual(inspection.reason, 'test-assertion-removed-or-rewritten')
})

// 独立复核指出：mocha 的 xcontext / xspecify 与 xdescribe / xit 是同一族别名；
// 另外 `it.skipIf(条件)` 的「条件恰好是对象字面量」形态原先能绕过。
test('mocha BDD aliases and skipIf-with-object condition are rejected too', () => {
  for (const source of ["xcontext('case', () => {})", "xspecify('case', () => {})"]) {
    const inspection = inspectTestAuthoring(source)
    assert.equal(inspection.allowed, false, `${source} 必须被拒绝`)
    assert.equal(inspection.reason, 'test-execution-selector-needs-review', `${source} 的原因应为选择器审查`)
  }
  // 条件不是回调而是对象字面量时，不能因为「看起来像 options」就放行。
  for (const source of ["it.skipIf({a:1})('case', () => {})", "test.runIf({a:1})('case', () => {})"]) {
    assert.equal(inspectTestAuthoring(source).allowed, false, `${source} 必须被拒绝`)
  }
  // mocha 的 `context` 是 describe 别名而非跳过/聚焦，不应被拒。
  assert.equal(inspectTestAuthoring("context('case', () => {})").allowed, true)
})

// #3754：既有且**未改动**的执行构造不再阻断编辑；新增构造与解析失败仍然硬拒。
test('pre-existing execution constructs stop blocking while new constructs and parse failures stay denied', () => {
  const keepsContract = table => `for (const [label, mutate] of ${table}) { test('keeps contract', () => { assert.equal(Object.prototype.hasOwnProperty.call(value, 'id'), false) }) }`

  // ① 两侧都含同一处 `.call(` 执行构造，本编辑只改了参数化数据表（祖先位置的数据）→ 放行。
  // 旧口径下这条会因为 ForOfStatement 的数据表进入位置身份而报不可声明的选择器原因。
  const tableBefore = keepsContract("[['a', () => {}]]")
  const tableAfter = keepsContract("[['a', () => {}], ['b', () => {}]]")
  assert.equal(inspectTestStandardChange(tableBefore, tableAfter).allowed, true)

  // 用例改名同样不再触发不可声明的选择器原因，而是打开 `## 旧标准变更` 声明通道并点名用例。
  const renamed = inspectTestStandardChange(
    "test('keeps contract', () => { assert.equal(Object.prototype.hasOwnProperty.call(value, 'id'), false) })",
    "test('keeps contract renamed', () => { assert.equal(Object.prototype.hasOwnProperty.call(value, 'id'), false) })",
  )
  assert.equal(renamed.allowed, false)
  assert.equal(renamed.reason, 'test-case-removed-or-renamed')
  assert.deepEqual(renamed.changedCases, ['keeps contract'])

  // ② 新增一处 `.skip`：硬拒，原因不可经声明放行。
  const skipped = inspectTestStandardChange(tableBefore, tableBefore + "test.skip('adds', () => {})")
  assert.equal(skipped.allowed, false)
  assert.equal(skipped.reason, 'test-execution-selector-needs-review')
  assert.deepEqual(skipped.changedCases, [])

  // ③ candidate 解析失败：读不出结构化结构就无法比较，绝对拒绝。
  const broken = inspectTestStandardChange("test('keeps contract', () => {})", "test('keeps contract', () => { const v: number = 1 })")
  assert.equal(broken.allowed, false)
  assert.equal(broken.reason, 'unsupported-or-incomplete-test-syntax')
  assert.deepEqual(broken.changedCases, [])
})

test('reachability keeps dead-code and skipped-case execution from upgrading into a live case', () => {
  // 构造本身没变，只是**从死代码/跳过用例搬进活用例**——可达性变了，必须拒绝。
  for (const [before, after] of [
    ["function dead() { eval(code) } test('a', () => {})", "function dead() {} test('a', () => { eval(code) })"],
    ["function dead() { data[key] } test('a', () => {})", "function dead() {} test('a', () => { data[key] })"],
    ["test.skip('s', () => { eval(code) }); test('a', () => {})", "test.skip('s', () => {}); test('a', () => { eval(code) })"],
    ["test.skip('s', () => { data[key] }); test('a', () => {})", "test.skip('s', () => {}); test('a', () => { data[key] })"],
  ]) assert.equal(inspectTestStandardChange(before, after).allowed, false, after)

  // 同一档位内挪位置（用例内套 if、跳过用例内套 if）仍放行——位置不在身份里。
  for (const [before, after] of [
    ["test('a', () => { eval(code) })", "test('a', () => { if (x) { eval(code) } })"],
    ["test('a', () => { data[key] })", "test('a', () => { if (x) { data[key] } })"],
    ["test.skip('s', () => { eval(code) })", "test.skip('s', () => { if (x) { eval(code) } })"],
  ]) assert.equal(inspectTestStandardChange(before, after).allowed, true, after)

  // 净新增与同档位复制仍然拒绝。
  for (const [before, after] of [
    ["test('a', () => {})", "test('a', () => { eval(code) })"],
    ["test('a', () => {})", "test('a', () => { data[key] })"],
    ["function dead() { eval(code) }", "function dead() { eval(code); eval(code) }"],
  ]) assert.equal(inspectTestStandardChange(before, after).allowed, false, after)
})

test('container skip and chained describe selectors inherit skip reach into inner runners', () => {
  // 外层是跳过容器时，内层运行器不得把档位升回 live-case。
  for (const [before, after] of [
    [
      "test.skip('g', () => { test('a', () => { eval(code) }) }); test('z', () => {})",
      "test.skip('g', () => { test('a', () => {}) }); test('z', () => { eval(code) })",
    ],
    [
      "test.skip('g', () => { test('a', () => { data[key] }) }); test('z', () => {})",
      "test.skip('g', () => { test('a', () => {}) }); test('z', () => { data[key] })",
    ],
    [
      "test.skip('g', () => { test('a', () => {}) }); test('z', () => { eval(code) })",
      "test.skip('g', () => { test('a', () => { eval(code) }) }); test('z', () => {})",
    ],
  ]) assert.equal(inspectTestStandardChange(before, after).allowed, false, after)

  // 链式选择器（`test.describe.skip`）同样要识别为运行器，内层用例不能被当成 module 档。
  for (const [before, after] of [
    [
      "test.describe.skip('g', () => { test('a', () => { eval(code) }) }); test('z', () => {})",
      "test.describe.skip('g', () => { test('a', () => {}) }); test('z', () => { eval(code) })",
    ],
    [
      "test.describe.skip('g', () => { test('a', () => { data[key] }) }); test('z', () => {})",
      "test.describe.skip('g', () => { test('a', () => {}) }); test('z', () => { data[key] })",
    ],
  ]) assert.equal(inspectTestStandardChange(before, after).allowed, false, after)

  // 跳过容器内挪位置仍放行。
  assert.equal(inspectTestStandardChange(
    "test.skip('g', () => { test('a', () => { eval(code) }) })",
    "test.skip('g', () => { test('a', () => { if (x) { eval(code) } }) })",
  ).allowed, true)
})

// #4100：动态用例名（模板字面量）静态化后，断言从「无主桶」迁入具名用例。
// A（跨桶多重集）：断言与循环变量无关、指纹不变 → 直接放行，无需声明。
test('cross-bucket comparison lets a pure case-name staticization through', () => {
  const before = "for (const name of ['a', 'b']) it(`covers ${name}`, () => { assert.equal(shared(), 1) })"
  const after = "it('covers a', () => { assert.equal(shared(), 1) }); it('covers b', () => { assert.equal(shared(), 1) })"
  const result = inspectTestStandardChange(before, after)
  assert.equal(result.allowed, true, JSON.stringify(result))
  assert.equal(result.attributionMigration, false)
})

// B（归因迁移）：断言随循环变量改写、指纹变化 → 不直接放行，但标记可经文件级声明审查；
// 真实减少或夹带放宽必须仍然硬拒。
test('attribution migration is flagged only when no assertion was lost or loosened', () => {
  const before = "for (const name of ['a', 'b']) it(`covers ${name}`, () => { assert.equal(needs([name]), true); assert.match(summary, /旧口径/) })"
  const after = "it('covers a', () => { assert.equal(needs(['a']), true); assert.match(summary, /新口径/) }); it('covers b', () => { assert.equal(needs(['b']), true); assert.match(summary, /新口径/) })"
  const migrated = inspectTestStandardChange(before, after)
  assert.equal(migrated.allowed, false)
  assert.equal(migrated.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(migrated.changedCases, [])
  assert.equal(migrated.attributionMigration, true, JSON.stringify(migrated))

  // 真实减少：少一条断言（before 4 条 → after 3 条）→ 不是归因迁移。
  const dropped = "it('covers a', () => { assert.equal(needs(['a']), true) }); it('covers b', () => { assert.equal(needs(['b']), true); assert.match(summary, /新口径/) })"
  const droppedResult = inspectTestStandardChange(before, dropped)
  assert.equal(droppedResult.allowed, false)
  assert.equal(droppedResult.reason, 'test-assertion-removed-or-rewritten')
  assert.equal(droppedResult.attributionMigration, false, JSON.stringify(droppedResult))

  // 夹带放宽：assert.equal → assert.ok → 形状不同，不是归因迁移。
  const loosened = "it('covers a', () => { assert.ok(needs(['a'])); assert.match(summary, /新口径/) }); it('covers b', () => { assert.equal(needs(['b']), true); assert.match(summary, /新口径/) })"
  const loosenedResult = inspectTestStandardChange(before, loosened)
  assert.equal(loosenedResult.allowed, false)
  assert.equal(loosenedResult.attributionMigration, false, JSON.stringify(loosenedResult))
})

// 评审 F1：同一指纹既在无主断言、又在具名用例里时，删掉无主那条、具名那条原样保留
// 不能被「无主减少由具名新增补上」的补偿式放行（具名侧本次新增为 0）。
test('删掉无主断言、保留同指纹的具名断言仍然拒绝（F1 旁路）', () => {
  const before = "assert.equal(shared(), 1); test('x', () => { assert.equal(shared(), 1) })"
  const after = "test('x', () => { assert.equal(shared(), 1) })"
  const result = inspectTestStandardChange(before, after)
  assert.equal(result.allowed, false, JSON.stringify(result))
  assert.equal(result.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(result.changedCases, [])
  assert.equal(result.attributionMigration, false)
})

// 评审 F3：归因迁移要求 after 无主断言归零；「迁一半、留一条无主」不算迁移完成。
test('迁移后残留无主断言仍然拒绝（F3 归零）', () => {
  // 归因迁移成立（具名侧补齐了原无主形状）但同时残留一条无主断言：必须拒。
  const before = "for (const n of ['a']) it(`x ${n}`, () => { assert.equal(covered(), 1); assert.equal(extra(), 2) })"
  const after = "it('x a', () => { assert.equal(covered(), 1); assert.equal(extra(), 2) }); assert.equal(residual(), 3)"
  const result = inspectTestStandardChange(before, after)
  assert.equal(result.allowed, false, JSON.stringify(result))
  assert.equal(result.reason, 'test-assertion-removed-or-rewritten')
  assert.equal(result.attributionMigration, false)
})

// 补偿式没有把合法迁移一起拦死：无主 3 → 0、具名 0 → 3 仍放行。
test('合法的整批归因迁移仍然放行', () => {
  const before = "assert.equal(a(), 1); assert.equal(b(), 2); assert.equal(c(), 3)"
  const after = "test('owns all', () => { assert.equal(a(), 1); assert.equal(b(), 2); assert.equal(c(), 3) })"
  const result = inspectTestStandardChange(before, after)
  assert.equal(result.allowed, true, JSON.stringify(result))
})

// #4099：同一文件里存在多个模板循环（UI 与非 UI 两套断言形状）时，静态化后每个
// 新用例应各自等于某个模板的完整形状集合。这是「每个新用例覆盖全部形状」判定的
// 必要放宽，#4102 的第 3、4 条证伪必须同时保持红。
test('同一文件里的多个模板循环可以各自完整迁移（#4099 场景）', () => {
  // 两个模板的形状集合不同（模板1 多一条 assert.ok），且断言值也变（模拟 #4099 的
  // 'human' → 'desktop-bot'），因此走 B 通道。每个新用例只需等于某一个模板。
  const before = "for (const a of ['x']) it(`ui ${a}`, () => { assert.equal(target(), 'human'); assert.ok(flag) }); for (const b of ['y']) it(`non ${b}`, () => { assert.equal(other(), 'human') })"
  const after = "it('ui x', () => { assert.equal(target(), 'desktop-bot'); assert.ok(flag) }); it('non y', () => { assert.equal(other(), 'desktop-bot') })"
  const result = inspectTestStandardChange(before, after)
  assert.equal(result.allowed, false, JSON.stringify(result))
  assert.equal(result.attributionMigration, true, JSON.stringify(result))

  // 只迁移一半（ui 用例被裁掉一条断言）→ 对不上任何模板 → 拒。
  const partial = "it('ui x', () => { assert.equal(target(), 'desktop-bot') }); it('non y', () => { assert.equal(other(), 'desktop-bot') })"
  const partialResult = inspectTestStandardChange(before, partial)
  assert.equal(partialResult.attributionMigration, false, JSON.stringify(partialResult))
})

// #4107：单模板等价性证明（不是口头等价）。新判定「每个新用例形状集合 == 某个模板
// 的完整形状集合」与原判定「每个新用例覆盖无主形状并集全部」在域「新用例形状 ⊆
// before 无主形状集合」内必须完全一致。这里用同一输入分别跑两版实现并逐条比对。
// 域外（新用例引入 S 外形状，如 assert.equal→assert.ok）新判定更严，属有意收紧，
// 由第 4 条证伪覆盖。
test('单模板下新判定与原判定等价（域：新用例形状 ⊆ 无主形状集合）', () => {
  const total = map => [...map.values()].reduce((sum, n) => sum + n, 0)
  const legacyMigration = (before, after) => {
    const b = collectAssertionFacts(before)
    const a = collectAssertionFacts(after)
    if (!b || !a) return false
    if (!b.unattributedStructural.size) return false
    if (total(a.structuralAssertions) < total(b.structuralAssertions)) return false
    if (total(a.unattributedAssertions) > 0) return false
    const attributed = new Map()
    for (const own of a.caseStructural.values()) for (const [fp, n] of own) attributed.set(fp, (attributed.get(fp) || 0) + n)
    if (total(attributed) < total(b.unattributedStructural)) return false
    for (const [fp, n] of b.unattributedStructural) if ((a.structuralAssertions.get(fp) || 0) < n) return false
    const inherited = [...b.unattributedStructural.keys()]
    const names = [...a.caseStructural.keys()].filter(name => !b.cases.has(name))
    if (!names.length) return false
    for (const name of names) {
      const own = a.caseStructural.get(name)
      for (const fp of inherited) if ((own.get(fp) || 0) < 1) return false
    }
    return true
  }
  const cases = [
    // 合法单模板迁移（值变化）→ 两版都 true
    ["for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human'); assert.ok(f) })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot'); assert.ok(f) })"],
    // 缺一条断言 → 两版都 false
    ["for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human'); assert.ok(f) })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot') })"],
    // 残留无主断言 → 两版都 false
    ["for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human') })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot') }); assert.equal(z(), 1)"],
    // 真实减少（两个用例变一个）→ 两版都 false
    ["for (const a of ['x', 'y']) it(`u ${a}`, () => { assert.equal(t(), 'human') })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot') })"],
    // 多个新用例各自 ⊂S、并集 = S → 两版都 false（每个用例都不完整）
    ["for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human'); assert.ok(f) })",
      "it('u1', () => { assert.equal(t(), 'desktop-bot') }); it('u2', () => { assert.ok(f) })"],
    // own 形状集合 = S 但某形状计数不同（两条同形状）→ 两版都 true
    ["for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human'); assert.ok(f) })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot'); assert.equal(u(), 'desktop-bot'); assert.ok(f) })"],
    // 没有新出现的具名用例（用例名不变）→ 两版都 false
    ["it('u x', () => { assert.equal(t(), 'human') })",
      "it('u x', () => { assert.equal(t(), 'desktop-bot') })"],
  ]
  const verdicts = cases.map(([before, after]) => {
    const legacy = legacyMigration(before, after)
    const current = inspectTestStandardChange(before, after).attributionMigration === true
    assert.equal(current, legacy, JSON.stringify({ before, after, legacy, current }))
    return current
  })
  // 测试必须有区分力：至少一条 true、至少一条 false。
  assert.ok(verdicts.includes(true), '等价性样本必须包含 true')
  assert.ok(verdicts.includes(false), '等价性样本必须包含 false')

  // 域外（own 引入 S 外形状，属真正的超集）：新规则更严——这是有意收紧，
  // 由「夹带 assert.equal→assert.ok」的第 4 条证伪覆盖，不属等价性域。
  const supersetBefore = "for (const a of ['x']) it(`u ${a}`, () => { assert.equal(t(), 'human') })"
  const supersetAfter = "it('u x', () => { assert.equal(t(), 'desktop-bot'); assert.ok(extra()) })"
  assert.equal(legacyMigration(supersetBefore, supersetAfter), true, '旧规则对超集放行')
  assert.equal(inspectTestStandardChange(supersetBefore, supersetAfter).attributionMigration === true, false, '新规则对超集收紧')
})

test('unchanged live-called top-level assertion helpers stay preserved across full attribution migration while mutations and bypasses remain denied', () => {
  const helper = 'function checkUpload(form) { assert.equal(form.a, 1); assert.equal(form.b, 2) }\n'
  const before = helper +
    "for (const x of ['a', 'b']) { test(`handles ${x}`, () => { checkUpload(make(x)); assert.equal(run(x), 1) }) }\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"

  // 1. Path A (exact fingerprint preserved): moving dynamic loop inside a named test with unchanged helper and preserved call count -> allowed.
  const pathA = helper +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  assert.equal(inspectTestStandardChange(before, pathA).allowed, true)

  // 2. Path B (unrolled static cases with literal value substitution, unchanged helper and preserved call count) -> attributionMigration: true.
  const pathB = helper +
    "test('handles a', () => { checkUpload(make('a')); assert.equal(run('a'), 2) })\n" +
    "test('handles b', () => { checkUpload(make('b')); assert.equal(run('b'), 2) })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const pathBRes = inspectTestStandardChange(before, pathB)
  assert.equal(pathBRes.allowed, false)
  assert.equal(pathBRes.reason, 'test-assertion-removed-or-rewritten')
  assert.equal(pathBRes.attributionMigration, true, JSON.stringify(pathBRes))

  // 3. Adversarial Attack 1: mutating or weakening the helper body during migration -> denied, attributionMigration: false.
  const mutatedHelper = 'function checkUpload(form) { assert.equal(form.a, 1) }\n' +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const mutatedRes = inspectTestStandardChange(before, mutatedHelper)
  assert.equal(mutatedRes.allowed, false)
  assert.equal(mutatedRes.attributionMigration, false)

  // 4. Adversarial Attack 2 (F3 bypass): hiding a new residual assertion inside a newly added helper -> denied, attributionMigration: false.
  const newSneakyHelper = helper +
    'function sneaky() { assert.equal(residual(), 3) }\n' +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); sneaky(); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const sneakyRes = inspectTestStandardChange(before, newSneakyHelper)
  assert.equal(sneakyRes.allowed, false)
  assert.equal(sneakyRes.attributionMigration, false)

  // 5. Adversarial Attack 3 (dead helper): leaving checkUpload untouched while dropping its invocation in the migrated test -> denied!
  const droppedCall = helper +
    "test('handles all items', () => { for (const x of ['a', 'b']) { assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const droppedCallRes = inspectTestStandardChange(before, droppedCall)
  assert.equal(droppedCallRes.allowed, false)
  assert.equal(droppedCallRes.attributionMigration, false)

  // 6. Adversarial Attack 4 (partial migration): two dynamic loops, only one migrated -> denied!
  const twoLoopsBefore = helper +
    "for (const x of ['a']) { test(`one ${x}`, () => { checkUpload(make(x)); assert.equal(run(x), 1) }) }\n" +
    "for (const y of ['b']) { test(`two ${y}`, () => { checkUpload(make(y)); assert.ok(other(y)) }) }\n"
  const partialAfter = helper +
    "test('one all', () => { for (const x of ['a']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "for (const y of ['b']) { test(`two ${y}`, () => { checkUpload(make(y)); assert.ok(other(y)) }) }\n"
  const partialRes = inspectTestStandardChange(twoLoopsBefore, partialAfter)
  assert.equal(partialRes.allowed, false)
  assert.equal(partialRes.attributionMigration, false)

  // 7. Adversarial Attack 5 (shadowed helper): locally shadowing checkUpload inside a migrated case -> denied!
  const shadowedAfter = helper +
    "test('handles all items', () => { const checkUpload = () => {}; for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const shadowedRes = inspectTestStandardChange(before, shadowedAfter)
  assert.equal(shadowedRes.allowed, false)
  assert.equal(shadowedRes.attributionMigration, false)

  // 8. Blocker B1: top-level helper reassignment (=, &&=, destructuring, for-of target, update) -> denied!
  for (const mutation of [
    'checkUpload = () => {}\n',
    'checkUpload &&= () => {}\n',
    '[checkUpload] = [() => {}]\n',
    '({ a: checkUpload } = { a: () => {} })\n',
    'for (checkUpload of [() => {}]) {}\n',
    'checkUpload++\n',
  ]) {
    const reassigned = helper + mutation +
      "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
      "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
    const res = inspectTestStandardChange(before, reassigned)
    assert.equal(res.allowed, false, mutation)
    assert.equal(res.attributionMigration, false, mutation)
  }

  // 9. Blocker B2: dropping helper call from migrated loop while padding existing test, or faking args, or dropping from N-1 of N Path B cases -> denied!
  const paddedExisting = helper +
    "test('handles all items', () => { for (const x of ['a', 'b']) { assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  assert.equal(inspectTestStandardChange(before, paddedExisting).allowed, false)
  assert.equal(inspectTestStandardChange(before, paddedExisting).attributionMigration, false)

  const fakedArgs = helper +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(fakeValidForm); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  assert.equal(inspectTestStandardChange(before, fakedArgs).allowed, false)

  const droppedInOneUnrolled = helper +
    "test('handles a', () => { checkUpload(make('a')); assert.equal(run('a'), 2) })\n" +
    "test('handles b', () => { assert.equal(run('b'), 2) })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  assert.equal(inspectTestStandardChange(before, droppedInOneUnrolled).allowed, false)
  assert.equal(inspectTestStandardChange(before, droppedInOneUnrolled).attributionMigration, false)

  // 10. Blocker B3: Path B migration must NOT weaken or delete pre-existing named tests behind `:: *`!
  const weakenedExisting = helper +
    "test('handles a', () => { checkUpload(make('a')); assert.equal(run('a'), 2) })\n" +
    "test('handles b', () => { checkUpload(make('b')); assert.equal(run('b'), 2) })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.ok(true) })\n"
  const weakenedExistingRes = inspectTestStandardChange(before, weakenedExisting)
  assert.equal(weakenedExistingRes.allowed, false)
  assert.equal(weakenedExistingRes.attributionMigration, false)

  const deletedExisting = helper +
    "test('handles a', () => { checkUpload(make('a')); assert.equal(run('a'), 2) })\n" +
    "test('handles b', () => { checkUpload(make('b')); assert.equal(run('b'), 2); checkUpload(make('b')); assert.equal(run('b'), 2) })\n"
  const deletedExistingRes = inspectTestStandardChange(before, deletedExisting)
  assert.equal(deletedExistingRes.allowed, false)
  assert.equal(deletedExistingRes.attributionMigration, false)

  // 11. Blocker B4: pre-existing skipped tests ({ skip: true } or test.skip) must NOT count as live named cases or live helper call sites!
  const beforeWithSkipOption = helper +
    "for (const x of ['a']) { test(`handles ${x}`, () => { checkUpload(make(x)); assert.equal(run(x), 1) }) }\n" +
    "test('already skipped', { skip: true }, () => {})\n"
  const movedIntoSkipOption = helper +
    "test('already skipped', { skip: true }, () => { for (const x of ['a']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n"
  assert.equal(inspectTestStandardChange(beforeWithSkipOption, movedIntoSkipOption).allowed, false)
  assert.equal(inspectTestStandardChange(beforeWithSkipOption, movedIntoSkipOption).attributionMigration, false)

  const beforeWithTestSkip = helper +
    "for (const x of ['a']) { test(`handles ${x}`, () => { checkUpload(make(x)); assert.equal(run(x), 1) }) }\n" +
    "test.skip('already skipped', () => {})\n"
  const movedIntoNestedSkip = helper +
    "test.skip('already skipped', () => { test('fake live inside skip', () => { for (const x of ['a']) { checkUpload(make(x)); assert.equal(run(x), 1) } }) })\n"
  assert.equal(inspectTestStandardChange(beforeWithTestSkip, movedIntoNestedSkip).allowed, false)
  assert.equal(inspectTestStandardChange(beforeWithTestSkip, movedIntoNestedSkip).attributionMigration, false)

  // 12. Minor Defect 2: a top-level function with a runner call inside default params is NOT a pure assertion helper.
  const runnerInParamBefore = "function sneaky(x = test('hidden', () => {})) { assert.equal(1, 1) }\n" +
    "for (const x of ['a']) { test(`handles ${x}`, () => { sneaky(); assert.equal(run(x), 1) }) }\n"
  const runnerInParamAfter = "function sneaky(x = test('hidden', () => {})) { assert.equal(1, 1) }\n" +
    "test('handles all', () => { for (const x of ['a']) { sneaky(); assert.equal(run(x), 1) } })\n"
  assert.equal(inspectTestStandardChange(runnerInParamBefore, runnerInParamAfter).allowed, false)

  // 13. Blocker R2-B1: computed literal skip/only selectors/options and curried skipped selectors must NOT credit live cases.
  for (const [skipHead, label] of [
    ["test['skip']('already skipped', () => {", "test['skip']"],
    ["describe['skip']('already skipped', () => {", "describe['skip']"],
    ["test.describe['skip']('already skipped', () => {", "test.describe['skip']"],
    ["test('already skipped', { ['skip']: true }, () => {", "computed ['skip'] option"],
    ["test('already skipped', { ['only']: true }, () => {", "computed ['only'] option"],
    ["xit.each([1])('already skipped', () => {", 'xit.each'],
    ["test.skipIf({ a: 1 })('already skipped', () => {", 'test.skipIf'],
  ]) {
    const b = helper +
      "for (const x of ['a']) { test(`handles ${x}`, () => { checkUpload(make(x)); assert.equal(run(x), 1) }) }\n" +
      `${skipHead}})\n`
    const a = helper +
      `${skipHead} test('fake live', () => { for (const x of ['a']) { checkUpload(make(x)); assert.equal(run(x), 1) } }) })\n`
    const r = inspectTestStandardChange(b, a)
    assert.equal(r.allowed, false, label)
    assert.equal(r.attributionMigration, false, label)
  }

  // 14. Blocker R2-B2: reassigning or shadowing a top-level assertion helper on an already-static file (non-migration edit) -> hard deny!
  const staticBefore = helper +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const staticReassigned = helper +
    'checkUpload = () => {}\n' +
    "test('handles all items', () => { for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  const staticShadowed = helper +
    "test('handles all items', () => { const checkUpload = () => {}; for (const x of ['a', 'b']) { checkUpload(make(x)); assert.equal(run(x), 1) } })\n" +
    "test('existing', () => { checkUpload(make('c')); assert.equal(run('c'), 1) })\n"
  for (const evil of [staticReassigned, staticShadowed]) {
    const r = inspectTestStandardChange(staticBefore, evil)
    assert.equal(r.allowed, false)
    assert.equal(r.reason, 'test-assertion-removed-or-rewritten')
    assert.deepEqual(r.changedCases, [])
    assert.equal(r.attributionMigration, false)
  }
})

// #773：仅被活跃具名用例调用的顶层纯断言 helper 在原位改写断言时，应把变更归因到调用方用例（`changedCases`）；
// 一旦存在无主调用、逃逸、遮蔽、死代码/仅 skip 调用、空体删断言、跨用例补窟或混入无主削弱，仍硬拒（不可声明）。
test('sole-named-case top-level assertion helpers attribute in-place edits to callers while escaping or unattributed paths remain non-declarable', () => {
  // 1. 单个具名调用方（含 E2E 常见的顶层函数内嵌异步箭头体）→ 归因到该具名用例
  const e2eBefore = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'async function driveBrowser(cfg) {',
    '  const fn = async () => {',
    "    assert.equal(readChip(), '音频 1')",
    "    assert.match(readHidden(), /^aud:0$/)",
    '  }',
    '  return fn()',
    '}',
    "test('e2e case', async () => { await driveBrowser({}) })",
  ].join('\n')
  const e2eAfter = e2eBefore.replace("'音频 1'", "'音频 3'").replace('/^aud:0$/', '/^aud:2$/')
  const singleRes = inspectTestStandardChange(e2eBefore, e2eAfter)
  assert.equal(singleRes.allowed, false)
  assert.equal(singleRes.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(singleRes.changedCases, ['e2e case'])
  assert.equal(singleRes.attributionMigration, false)

  // 2. 多个具名调用方 → 归因到全部调用方用例（按名称排序）
  const multiBefore = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'function check(v) { assert.equal(v, 1) }',
    "test('case B', () => { check(1) })",
    "test('case A', () => { check(1) })",
  ].join('\n')
  const multiRes = inspectTestStandardChange(multiBefore, multiBefore.replace('v, 1', 'v, 2'))
  assert.equal(multiRes.allowed, false)
  assert.equal(multiRes.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(multiRes.changedCases, ['case A', 'case B'])
  assert.equal(multiRes.attributionMigration, false)

  // 3. 传递 helper 调用链（outerCheck -> innerCheck）：修改 innerCheck 或删除外层对 innerCheck 的调用均归因到 case A
  const chainBefore = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'function innerCheck(v) { assert.equal(v, 1) }',
    'function outerCheck(v) { assert.ok(v !== undefined); innerCheck(v) }',
    "test('case A', () => { outerCheck(1) })",
  ].join('\n')
  const innerEdited = inspectTestStandardChange(chainBefore, chainBefore.replace('v, 1', 'v, 9'))
  assert.equal(innerEdited.allowed, false)
  assert.deepEqual(innerEdited.changedCases, ['case A'])
  assert.equal(innerEdited.attributionMigration, false)

  const droppedNested = inspectTestStandardChange(chainBefore, chainBefore.replace('; innerCheck(v)', ''))
  assert.equal(droppedNested.allowed, false)
  assert.deepEqual(droppedNested.changedCases, ['case A'])
  assert.equal(droppedNested.attributionMigration, false)

  // 4. helper 内纯新增断言（不删改旧断言）→ 放行
  const singleHelper = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'function check(v) { assert.equal(v, 1) }',
    "test('case A', () => { check(1) })",
  ].join('\n')
  const additiveInHelper = singleHelper.replace('assert.equal(v, 1)', 'assert.equal(v, 1); assert.ok(v > 0)')
  assert.equal(inspectTestStandardChange(singleHelper, additiveInHelper).allowed, true)

  // 5. 同文件存在未修改兄弟 helper 时，仅归因被改写 helper 的调用方
  const twoHelpersBefore = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'function keepCheck(v) { assert.equal(v, 1) }',
    'function editCheck(v) { assert.equal(v, 2) }',
    "test('keep case', () => { keepCheck(1) })",
    "test('edit case', () => { editCheck(2) })",
  ].join('\n')
  const siblingRes = inspectTestStandardChange(twoHelpersBefore, twoHelpersBefore.replace('v, 2', 'v, 3'))
  assert.equal(siblingRes.allowed, false)
  assert.deepEqual(siblingRes.changedCases, ['edit case'])

  // 6-9 对抗组：以下场景一律保持 changedCases: [] 且 attributionMigration: false（不可放行）
  const expectUnattributable = (before, after, label) => {
    const res = inspectTestStandardChange(before, after)
    assert.equal(res.allowed, false, `${label}: must stay denied`)
    assert.equal(res.reason, 'test-assertion-removed-or-rewritten', label)
    assert.deepEqual(res.changedCases, [], `${label}: must not expose changedCases`)
    assert.equal(res.attributionMigration, false, `${label}: must not mark attributionMigration`)
  }

  // 6. 同时存在无主调用点（顶层调用 / 动态模板用例 / beforeEach 钩子，或在 after 中新增无主调用）
  for (const [unattrCall, label, addedReason] of [
    ['check(0)', 'top-level caller', 'test-assertion-removed-or-rewritten'],
    ['for (const n of ["x"]) test(`dyn ${n}`, () => { check(n) })', 'dynamic template caller', 'dynamic-test-options-needs-review'],
    ['beforeEach(() => { check(0) })', 'hook caller', 'test-assertion-removed-or-rewritten'],
  ]) {
    const b = `${singleHelper}\n${unattrCall}`
    expectUnattributable(b, b.replace('v, 1', 'v, 9'), `pre-existing ${label}`)
    const addedRes = inspectTestStandardChange(singleHelper, `${singleHelper.replace('v, 1', 'v, 9')}\n${unattrCall}`)
    assert.equal(addedRes.allowed, false, `added ${label}: must stay denied`)
    assert.equal(addedRes.reason, addedReason, `added ${label}`)
    assert.deepEqual(addedRes.changedCases, [], `added ${label}: must not expose changedCases`)
    assert.notEqual(addedRes.attributionMigration, true, `added ${label}: must not mark attributionMigration`)
  }

  // 7. helper 发生逃逸（export / 赋值别名 / 高阶函数传参 / 可选链调用，无论改前或改后）
  for (const [escapeExpr, label] of [
    ['export { check }', 'export specifier'],
    ['const fn = check', 'value alias'],
    ['[1].forEach(check)', 'callback argument'],
    ["test('case opt', () => { check?.(1) })", 'optional chaining call'],
  ]) {
    const b = `${singleHelper}\n${escapeExpr}`
    expectUnattributable(b, b.replace('v, 1', 'v, 9'), `pre-existing escape (${label})`)
    expectUnattributable(singleHelper, `${singleHelper.replace('v, 1', 'v, 9')}\n${escapeExpr}`, `added escape (${label})`)
  }

  // 8. 死 helper / 仅在 skip 容器调用 / after 丢弃最后活跃调用方或移入既有 skip 容器
  const deadBefore = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nfunction check(v) { assert.equal(v, 1) }\n"
  expectUnattributable(deadBefore, deadBefore.replace('v, 1', 'v, 9'), 'dead helper')
  const skipOnlyBefore = `${deadBefore}test.skip('s', () => { check(1) })`
  expectUnattributable(skipOnlyBefore, skipOnlyBefore.replace('v, 1', 'v, 9'), 'skip-only helper')
  const beforeWithSkipShell = `${singleHelper}\ntest.skip('s', () => {})`
  const movedToSkipAfter = `${deadBefore}test('case A', () => {})\ntest.skip('s', () => { check(1) })`.replace('v, 1', 'v, 9')
  expectUnattributable(beforeWithSkipShell, movedToSkipAfter, 'moved caller into pre-existing test.skip')
  const droppedLastCallerAfter = `${deadBefore}test('case A', () => {})`.replace('v, 1', 'v, 9')
  expectUnattributable(singleHelper, droppedLastCallerAfter, 'dropped last live caller')

  // 9. 掏空 helper 或重命名 helper 兼改写断言导致不再归属于原 topLevelHelperBodies
  expectUnattributable(singleHelper, singleHelper.replace('assert.equal(v, 1)', ''), 'emptied helper')
  expectUnattributable(
    singleHelper,
    singleHelper.replace(/\bcheck\b/g, 'checkRenamed').replace('v, 1', 'v, 9'),
    'renamed helper with edited assertion',
  )

  // 10. 跨用例补窟对抗：削弱 check 的同时在无关用例 other 中补回同指纹断言，仍须命中 case A
  const paddingBefore = `${singleHelper}\ntest('other', () => {})`
  const paddingAfter = `${singleHelper.replace('v, 1', 'v, 9')}\ntest('other', () => { assert.equal(v, 1) })`
  const paddingRes = inspectTestStandardChange(paddingBefore, paddingAfter)
  assert.equal(paddingRes.allowed, false)
  assert.deepEqual(paddingRes.changedCases, ['case A'])

  // 11. 混入非 helper 无主断言删除时不可降级成仅具名声明
  const mixedBefore = `${singleHelper}\nassert.equal(loose(), 1)`
  const mixedAfter = singleHelper.replace('v, 1', 'v, 9')
  expectUnattributable(mixedBefore, mixedAfter, 'mixed non-helper unattributed drop')

  // 12. 传递链外层 helper 存在逃逸或无主调用时，编辑内层 helper 也必须硬拒
  const escapedChain = `${chainBefore}\nexport { outerCheck }`
  expectUnattributable(escapedChain, escapedChain.replace('v, 1', 'v, 9'), 'transitive escaped caller helper')
  const unattrChain = `${chainBefore}\nouterCheck(0)`
  expectUnattributable(unattrChain, unattrChain.replace('v, 1', 'v, 9'), 'transitive unattributed caller helper')

  // 13. 顶层 helper 自身形参遮蔽同行/自身 helper（默认参数/解构参数/自遮蔽/改前已遮蔽）→ 一律硬拒（不可声明）
  for (const [paramSig, label] of [
    ['function outerCheck(v, innerCheck = () => {})', 'default param shadowing innerCheck'],
    ['function outerCheck(v, { innerCheck = () => {} } = {})', 'destructured param shadowing innerCheck'],
  ]) {
    const paramShadowAfter = chainBefore.replace('function outerCheck(v)', paramSig)
    expectUnattributable(chainBefore, paramShadowAfter, label)
  }
  const preShadowChain = chainBefore.replace('function outerCheck(v)', 'function outerCheck(innerCheck)')
  expectUnattributable(preShadowChain, preShadowChain.replace('v, 1', 'v, 9'), 'pre-existing helper param shadowing')

  const recursiveBefore = [
    "import test from 'node:test'",
    "import assert from 'node:assert/strict'",
    'function check(v) { assert.equal(v, 1); if (v > 0) check(v - 1) }',
    "test('rec case', () => { check(1) })",
  ].join('\n')
  const recursiveParamShadow = recursiveBefore.replace('function check(v)', 'function check(v, check = () => {})')
  expectUnattributable(recursiveBefore, recursiveParamShadow, 'recursive self-parameter shadowing')

  // 14. 编辑 helper 同时夹带执行风险/跳过选择器 → 不可声明风险原因且 changedCases 为空
  const withEvalAfter = `${singleHelper.replace('v, 1', 'v, 9')}\ntest('evil', () => { eval(code) })`
  const evalRes = inspectTestStandardChange(singleHelper, withEvalAfter)
  assert.equal(evalRes.allowed, false)
  assert.equal(evalRes.reason, 'dynamic-test-execution-needs-review')
  assert.deepEqual(evalRes.changedCases, [])
})

// #791：仅被存活具名用例以零参 `.toString()` 序列化的顶层纯断言 helper 在原位改写断言时，
// 应归因到调用方具名用例；非零参、计算属性、可选链、无主位置、遮蔽、掏空与跨用例补窟仍硬拒。
test('live named-case zero-arg helper.toString() serialization attributes in-place edits while blocking escapes', () => {
  const e2eBefore = [
    "import test from 'node:test'",
    'async function driveBrowser(config) {',
    "  const assert = (await import('node:assert/strict')).default",
    '  for (const tile of config.tiles) {',
    '    assert.equal(tile.width, 44)',
    '    assert.equal(tile.height, 44)',
    '  }',
    '}',
    "test('Issue #339: unified text and audio slot wells', async () => {",
    '  const config = { tiles: [] }',
    '  child.stdin.end(`const driveBrowser = ${driveBrowser.toString()}; await driveBrowser(${JSON.stringify(config)});`)',
    '})',
  ].join('\n')

  // 1. 单个具名用例序列化 driveBrowser.toString()，原位改写 44 -> 56 应归因到该具名用例
  const e2eAfter56 = e2eBefore
    .replace('assert.equal(tile.width, 44)', 'assert.equal(tile.width, 56)')
    .replace('assert.equal(tile.height, 44)', 'assert.equal(tile.height, 56)')
  const singleRes = inspectTestStandardChange(e2eBefore, e2eAfter56)
  assert.equal(singleRes.allowed, false)
  assert.equal(singleRes.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(singleRes.changedCases, ['Issue #339: unified text and audio slot wells'])
  assert.equal(singleRes.attributionMigration, false)

  // 2. 多个具名用例共用同一 serialized helper → changedCases 列出排序后的全部调用方
  const multiBefore = [
    "import test from 'node:test'",
    'async function driveBrowser(config) {',
    "  const assert = (await import('node:assert/strict')).default",
    '  assert.equal(config.width, 44)',
    '}',
    "test('case Z', () => { run(`const d = ${driveBrowser.toString()}`) })",
    "test('case A', () => { run(`const d = ${driveBrowser.toString()}`) })",
  ].join('\n')
  const multiRes = inspectTestStandardChange(multiBefore, multiBefore.replace('44', '56'))
  assert.equal(multiRes.allowed, false)
  assert.equal(multiRes.reason, 'test-assertion-removed-or-rewritten')
  assert.deepEqual(multiRes.changedCases, ['case A', 'case Z'])
  assert.equal(multiRes.attributionMigration, false)

  // 3. helper 内纯新增断言不触发削弱拦截
  const additiveAfter = e2eBefore.replace(
    'assert.equal(tile.height, 44)',
    'assert.equal(tile.height, 44)\n    assert.ok(tile.alpha > 0)',
  )
  assert.equal(inspectTestStandardChange(e2eBefore, additiveAfter).allowed, true)

  // 4. 删掉用例内的 driveBrowser.toString() 调用点，或偷换成直接调用 driveBrowser()，必须命中调用方用例
  const droppedSerializeAfter = e2eBefore.replace(
    'child.stdin.end(`const driveBrowser = ${driveBrowser.toString()}; await driveBrowser(${JSON.stringify(config)});`)',
    'child.stdin.end("")',
  )
  const droppedSerializeRes = inspectTestStandardChange(e2eBefore, droppedSerializeAfter)
  assert.equal(droppedSerializeRes.allowed, false)
  assert.deepEqual(droppedSerializeRes.changedCases, ['Issue #339: unified text and audio slot wells'])

  const swappedToDirectAfter = e2eBefore.replace(
    'child.stdin.end(`const driveBrowser = ${driveBrowser.toString()}; await driveBrowser(${JSON.stringify(config)});`)',
    'driveBrowser()',
  )
  const swappedRes = inspectTestStandardChange(e2eBefore, swappedToDirectAfter)
  assert.equal(swappedRes.allowed, false)
  assert.deepEqual(swappedRes.changedCases, ['Issue #339: unified text and audio slot wells'])

  // 5. 跨用例补窟对抗：削弱 driveBrowser 同时在无关用例 other 补回旧断言，仍须命中原调用方
  const padBefore = `${e2eBefore}\ntest('other', () => {})`
  const padAfter = `${e2eAfter56}\ntest('other', () => { assert.equal(tile.width, 44); assert.equal(tile.height, 44) })`
  const padRes = inspectTestStandardChange(padBefore, padAfter)
  assert.equal(padRes.allowed, false)
  assert.deepEqual(padRes.changedCases, ['Issue #339: unified text and audio slot wells'])

  // 6. 对抗矩阵：以下越界/逃逸/无主/遮蔽/掏空场景必须一律不可归因（changedCases: [], attributionMigration: false）
  const expectDenied = (before, after, label) => {
    const res = inspectTestStandardChange(before, after)
    assert.equal(res.allowed, false, `${label}: must stay denied`)
    assert.deepEqual(res.changedCases, [], `${label}: must not expose changedCases`)
    assert.notEqual(res.attributionMigration, true, `${label}: must not mark attributionMigration`)
  }

  // 6a. 非具名存活容器（顶层 / beforeEach / describe 作用域 / 非 helper 普通函数 / test.skip / test.only / 动态标题）
  const serializeHelper = [
    "import test from 'node:test'",
    'async function driveBrowser(cfg) {',
    "  const assert = (await import('node:assert/strict')).default",
    '  assert.equal(cfg.w, 44)',
    '}',
  ].join('\n')
  const liveSerializeBase = `${serializeHelper}\ntest('live case', () => { run(\`\${driveBrowser.toString()}\`) })`
  for (const [outsideExpr, label] of [
    ['const topSerialized = driveBrowser.toString()', 'module top-level toString'],
    ['beforeEach(() => { run(driveBrowser.toString()) })', 'beforeEach toString'],
    ["describe('suite', () => { const s = driveBrowser.toString(); test('inner', () => run(s)) })", 'describe-scope toString'],
    ['function wrapper() { return driveBrowser.toString() }', 'plain helper wrapper toString'],
    ["test.skip('skipped', () => { run(driveBrowser.toString()) })", 'test.skip toString'],
    ["test.only('focused', () => { run(driveBrowser.toString()) })", 'test.only toString'],
    ['for (const n of ["a"]) test(`dyn ${n}`, () => { run(driveBrowser.toString()) })', 'dynamic title test toString'],
  ]) {
    const pre = `${liveSerializeBase}\n${outsideExpr}`
    expectDenied(pre, pre.replace('44', '56'), `pre-existing ${label}`)
    expectDenied(liveSerializeBase, `${liveSerializeBase.replace('44', '56')}\n${outsideExpr}`, `added ${label}`)
  }

  // 6b. 非严格零参 `.toString()` 变体（引用逃逸 / 传参 / 计算属性 / 可选链 / .call / 逗号表达式 / 重写 / delete）
  for (const [escapeStmt, label] of [
    ['const ref = driveBrowser.toString', 'unbound toString property'],
    ['driveBrowser.toString(1)', 'non-zero arg toString'],
    ["driveBrowser['toString']()", 'computed toString'],
    ['driveBrowser?.toString()', 'optional object chaining'],
    ['driveBrowser.toString?.()', 'optional call chaining'],
    ['driveBrowser.toString.call(other)', 'toString.call escape'],
    ['(0, driveBrowser.toString)()', 'indirect sequence call'],
    ["driveBrowser.toString = () => ''", 'overwrite toString property'],
    ['delete driveBrowser.toString', 'delete toString property'],
  ]) {
    const withStmt = `${serializeHelper}\ntest('live case', () => { ${escapeStmt} })`
    expectDenied(withStmt, withStmt.replace('44', '56'), `pre-existing ${label}`)
    expectDenied(liveSerializeBase, `${liveSerializeBase.replace('44', '56')}\ntest('esc', () => { ${escapeStmt} })`, `added ${label}`)
  }

  // 6c. 局部/形参遮蔽、掏空断言、删改名、丢弃最后存活调用点
  const shadowedLocal = `${liveSerializeBase}\ntest('shadow', () => { const driveBrowser = () => {} })`
  expectDenied(liveSerializeBase, shadowedLocal.replace('44', '56'), 'local shadowing inside another test')
  const shadowedParam = liveSerializeBase.replace('async function driveBrowser(cfg)', 'async function driveBrowser(cfg, driveBrowser = () => {})')
  expectDenied(liveSerializeBase, shadowedParam.replace('44', '56'), 'self param shadowing')
  expectDenied(liveSerializeBase, liveSerializeBase.replace('assert.equal(cfg.w, 44)', ''), 'emptied serialized helper')
  expectDenied(liveSerializeBase, liveSerializeBase.replace(/driveBrowser/g, 'driveRenamed').replace('44', '56'), 'renamed serialized helper')
  expectDenied(liveSerializeBase, `${serializeHelper}\ntest('live case', () => {})`.replace('44', '56'), 'dropped last live toString caller with weakened body')
  const deadSerialized = `${serializeHelper}\ntest('other', () => {})`
  expectDenied(deadSerialized, `${deadSerialized.replace('44', '56')}\ntest('added', () => { run(driveBrowser.toString()) })`, 'dead helper newly serialized in after')
})
