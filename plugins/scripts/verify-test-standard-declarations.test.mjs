import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withFixtureRepo, runNodeCli, readRepoFile, REPO_ROOT } from './lib/git-fixture-repo.mjs'
import { verifyTestStandardDeclarations, collectRangeDeclarations } from './verify-test-standard-declarations.mjs'

const TEST_FILE = 'plugins/demo/tests/a.test.mjs'
const SPEC_FILE = 'specs/demo.spec.md'
const BEFORE = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('keeps contract', () => { assert.equal(actual(), 1) })\n"
const AFTER = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('keeps contract', () => { assert.equal(actual(), 2) })\n"
const SPEC_HEADER = '# demo\n\n## 假设\n\n这条假设有足够长度以满足最小字数要求。\n\n## 证伪方式\n\n这条证伪方式也有足够长度以满足最小字数要求。\n'

test('未声明的既有断言削弱在本范围内被判定为违规', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, AFTER)
    const candidate = repo.commit('weaken without declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.candidate, candidate)
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].path, TEST_FILE)
    assert.equal(result.violations[0].reason, 'test-assertion-removed-or-rewritten')
    assert.deepEqual(result.violations[0].missing, ['keeps contract'])
  })
})

test('随本范围提交的逐条声明使削弱通过', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, AFTER)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：该断言逐字要求缺陷行为。\n  - 新期望与证据：改为 2 后实测通过。\n`)
    repo.commit('weaken with declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
    assert.equal(result.declarationCount, 1)
  })
})

test('未跟踪的 spec 声明不算数（H1：声明必须进本范围）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, AFTER)
    repo.commit('weaken')
    // 声明只写在工作区、没有提交：旧实现会据此放行，这里必须仍然违规。
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：未提交的声明不应生效。\n`)
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.deepEqual(result.violations[0].missing, ['keeps contract'])
    assert.equal(result.declarationCount, 0)
  })
})

test('放行后删除声明会被本范围校验发现', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：临时声明。\n`)
    repo.commit('declare first')
    repo.write(TEST_FILE, AFTER)
    repo.write(SPEC_FILE, '# demo\n\n没有声明了。\n')
    repo.commit('weaken and drop the declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.declarationCount, 0)
  })
})

test('只声明一部分时点名缺失用例', () => {
  withFixtureRepo(repo => {
    const twoCases = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('first', () => { assert.equal(a(), 1) })\ntest('second', () => { assert.equal(b(), 2) })\n"
    const weakened = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('first', () => { assert.equal(a(), 9) })\ntest('second', () => { assert.equal(b(), 9) })\n"
    repo.write(TEST_FILE, twoCases)
    const base = repo.commit('base')
    repo.write(TEST_FILE, weakened)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`first\`\n  - 理由：只声明一个。\n`)
    repo.commit('partial declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.deepEqual(result.violations[0].missing, ['second'])
  })
})

test('跳过选项即便有声明也是违规（不可经声明放行）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, BEFORE.replace("test('keeps contract', () =>", "test('keeps contract', { skip: true }, () =>"))
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：不该被放行。\n`)
    repo.commit('skip with declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].declarable, false)
  })
})

test('新增测试文件只做加法，不算违规', () => {
  withFixtureRepo(repo => {
    repo.write('README.md', 'base\n')
    const base = repo.commit('base')
    repo.write(TEST_FILE, BEFORE)
    repo.commit('add test')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
  })
})

test('无法解析的测试文件记为不可评估且不阻断（既有机制盲区）', () => {
  withFixtureRepo(repo => {
    const tsFile = 'plugins/demo/tests/a.test.ts'
    const tsBefore = "import { test, expect } from 'vitest'\ntest('typed', () => {\n  const value: number = 1\n  expect(value).toBe(1)\n})\n"
    repo.write(tsFile, tsBefore)
    const base = repo.commit('base')
    repo.write(tsFile, tsBefore.replace('= 1', '= 2'))
    repo.commit('weaken typed test')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
    assert.equal(result.unevaluable.length, 1)
    assert.equal(result.unevaluable[0].reason, 'unsupported-or-incomplete-test-syntax')
  })
})

test('声明收集只看本范围内已提交的 spec', () => {
  assert.deepEqual(collectRangeDeclarations([]), [])
  assert.deepEqual(collectRangeDeclarations([
    { status: 'D', path: SPEC_FILE, after: null },
    { status: 'M', path: TEST_FILE, after: Buffer.from('') },
  ]), [])
})

// —— R1 第二轮评审发现的绕过：以下用例逐一钉住它们 ——

const TS_FILE = 'plugins/demo/tests/a.test.ts'
const TS_SOURCE = "import { test, expect } from 'vitest'\ntest('typed', () => {\n  const value: number = 1\n  expect(value).toBe(1)\n})\n"

test('把可解析的测试改成解析不过去：违规且不可声明（H3）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    // 最小形态的「改成 TS」：加一个类型注解即让 acorn 解析失败。
    repo.write(TEST_FILE, "import test from 'node:test'\ntest('keeps contract', () => {\n  const n: number = 2\n})\n")
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：试图用声明放行。\n`)
    repo.commit('make unparseable, with a declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].reason, 'evaluation-made-unparseable')
    assert.equal(result.violations[0].declarable, false)
  })
})

test('原本不可解析的文件被改写：要求文件级声明（H3）', () => {
  withFixtureRepo(repo => {
    repo.write(TS_FILE, TS_SOURCE)
    const base = repo.commit('base')
    repo.write(TS_FILE, "import test from 'node:test'\ntest('typed', () => {})\n")
    repo.commit('rewrite an unparseable baseline')
    const flagged = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(flagged.violations.length, 1)
    assert.equal(flagged.violations[0].reason, 'unparseable-baseline-changed')
    assert.deepEqual(flagged.violations[0].missing, ['*'])
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TS_FILE}\` :: \`*\`\n  - 理由：原本就解析不了，无法枚举具名用例。\n`)
    repo.commit('declare at file level')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])
  })
})

test('两侧都不可解析时仅报告不阻断（TS 日常改动不受影响）', () => {
  withFixtureRepo(repo => {
    repo.write(TS_FILE, TS_SOURCE)
    const base = repo.commit('base')
    repo.write(TS_FILE, TS_SOURCE.replace('= 1', '= 2'))
    repo.commit('edit a TS test in place')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
    assert.equal(result.unevaluable.length, 1)
  })
})

test('把受保护测试改名到非保护位置：按旧路径要求声明（H4）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(`${TEST_FILE}.bak`, AFTER)
    repo.remove(TEST_FILE)
    repo.commit('move the test out of the protected set')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].path, TEST_FILE)
    assert.deepEqual(result.violations[0].missing, ['keeps contract'])
  })
})

test('base 上已有的声明不能当本次授权复用（H2）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const declared = `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：早先某次合法削弱留下的声明。\n`
    repo.write(SPEC_FILE, declared)
    const base = repo.commit('base already carries a declaration')
    repo.write(TEST_FILE, AFTER)
    // 只对 spec 做无关改动，不新增任何声明行。
    repo.write(SPEC_FILE, `${declared}\n（本次只加了一行无关文字）\n`)
    repo.commit('weaken while merely touching the spec')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.declarationCount, 0)
  })
})

test('CLI 对未声明削弱退出码为 1（H5：退出逻辑需有自动化覆盖）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, AFTER)
    repo.commit('weaken')
    const cli = `${REPO_ROOT}/scripts/verify-test-standard-declarations.mjs`
    const failed = runNodeCli([cli, repo.root, base])
    assert.equal(failed.status, 1)
    assert.match(failed.stdout, /发现 1 处未声明的既有标准削弱/)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：本次授权。\n`)
    repo.commit('declare in range')
    assert.equal(runNodeCli([cli, repo.root, base]).status, 0)
  })
})

test('quality-gate 中存在声明校验步骤（H5：元门禁）', () => {
  const workflow = readRepoFile(REPO_ROOT + '/..', '.github/workflows/quality-gate.yml')
  assert.ok(workflow, '.github/workflows/quality-gate.yml 必须存在')
  assert.match(workflow, /node scripts\/verify-test-standard-declarations\.mjs/)
  assert.match(workflow, /node --test scripts\/verify-test-standard-declarations\.test\.mjs/)
})

// —— 第三轮评审：F1 误报、F2 口径漂移、F3 元门禁强度 ——

test('新增无法解析的测试文件属于纯加法，不得误报（F1）', () => {
  withFixtureRepo(repo => {
    repo.write('README.md', 'base\n')
    const base = repo.commit('base')
    // 新增 .test.ts 是仓库里的常见动作（origin/main 上已有数十个），必须零违规。
    repo.write(TS_FILE, TS_SOURCE)
    repo.commit('add a TS test')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])
  })
})

test('声明写在 specs/<feature>.md（无 .spec 后缀）同样有效（F2）', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, BEFORE)
    const base = repo.commit('base')
    repo.write(TEST_FILE, AFTER)
    // `isSpecPath` 认 `specs/*.md`；声明来源必须与 hook 一致，否则出现「hook 认、CI 不认」。
    repo.write('specs/demo.md', `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`keeps contract\`\n  - 理由：本次授权。\n`)
    repo.commit('weaken with a declaration in specs/demo.md')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
    assert.equal(result.declarationCount, 1)
  })
})

test('声明校验步骤必须真的执行该命令，而不是被 echo 或注释掉（F3 加固）', () => {
  const workflow = readRepoFile(REPO_ROOT + '/..', '.github/workflows/quality-gate.yml')
  assert.ok(workflow)
  assert.match(workflow, /^\s*node scripts\/verify-test-standard-declarations\.mjs \. "\$QA_BASE"\s*$/m)
  assert.match(workflow, /^\s*node --test scripts\/verify-test-standard-declarations\.test\.mjs\s*$/m)
})

test('含无归属断言的测试文件被整体删除时：要求文件级声明（模块退役场景）', () => {
  withFixtureRepo(repo => {
    const helperWithAssert = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nfunction check(v) { assert.equal(v, 1) }\ntest('uses helper', () => { check(1) })\n"
    repo.write(TEST_FILE, helperWithAssert)
    const base = repo.commit('base with helper assertion')
    repo.remove(TEST_FILE)
    repo.commit('retire module and its test')
    const flagged = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(flagged.violations.length, 1)
    assert.equal(flagged.violations[0].declarable, true)
    assert.deepEqual(flagged.violations[0].missing, ['*'])
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 理由：模块整体退役，测试文件随模块删除。\n`)
    repo.commit('declare retired test file at file level')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])
  })
})

// #4100：动态用例名静态化后断言从「无主桶」迁入具名用例，指纹必然变化。
// 这类归因迁移走文件级 `:: *` 声明；无声明仍拒，真实减少则声明也不能盖。
const MIGRATION_BEFORE = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nfor (const name of ['a', 'b']) test(`covers ${name}`, () => { assert.equal(needs([name]), true); assert.match(summary, /旧口径/) })\n"
const MIGRATION_AFTER = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('covers a', () => { assert.equal(needs(['a']), true); assert.match(summary, /新口径/) })\ntest('covers b', () => { assert.equal(needs(['b']), true); assert.match(summary, /新口径/) })\n"

test('归因迁移无文件级声明时仍判违规，并点名 `*`', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, MIGRATION_BEFORE)
    const base = repo.commit('base template case names')
    repo.write(TEST_FILE, MIGRATION_AFTER)
    repo.commit('staticize without declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].reason, 'test-assertion-removed-or-rewritten')
    assert.equal(result.violations[0].declarable, true)
    assert.deepEqual(result.violations[0].missing, ['*'])
  })
})

test('归因迁移 + 文件级 `:: *` 声明 → 放行', () => {
  withFixtureRepo(repo => {
    repo.write(TEST_FILE, MIGRATION_BEFORE)
    const base = repo.commit('base template case names')
    repo.write(TEST_FILE, MIGRATION_AFTER)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 原断言：模板用例名下的旧口径正则。\n  - 必须改的理由：用例名静态化，断言随口径改写。\n  - 新期望与证据：新口径正则，实跑通过。\n`)
    repo.commit('staticize with file-level declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.deepEqual(result.violations, [])
    assert.equal(result.declarationCount, 1)
  })
})

test('文件级声明不能覆盖无主断言的真实减少', () => {
  withFixtureRepo(repo => {
    const threeLoose = "import assert from 'node:assert/strict'\nassert.equal(a(), 1)\nassert.equal(b(), 2)\nassert.equal(c(), 3)\n"
    const twoOwned = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('owns two', () => { assert.equal(a(), 1); assert.equal(b(), 2) })\n"
    repo.write(TEST_FILE, threeLoose)
    const base = repo.commit('base three unattributed assertions')
    repo.write(TEST_FILE, twoOwned)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 理由：试图用文件级声明盖住被删掉的一条断言。\n`)
    repo.commit('drop one assertion behind a file-level declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].reason, 'test-assertion-removed-or-rewritten')
    assert.equal(result.violations[0].declarable, false)
  })
})

// 评审 F1：删掉无主断言、保留同指纹的具名断言——补偿式不成立，文件级声明也盖不住。
test('F1 旁路不能用文件级声明放行', () => {
  withFixtureRepo(repo => {
    const before = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nassert.equal(shared(), 1)\ntest('x', () => { assert.equal(shared(), 1) })\n"
    const after = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('x', () => { assert.equal(shared(), 1) })\n"
    repo.write(TEST_FILE, before)
    const base = repo.commit('base with duplicate fingerprint')
    repo.write(TEST_FILE, after)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 理由：试图用文件级声明盖住无主断言的删除。\n`)
    repo.commit('drop unattributed behind a file-level declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].reason, 'test-assertion-removed-or-rewritten')
    assert.equal(result.violations[0].declarable, false)
  })
})

// 评审 F3：迁移后残留无主断言——不是完整迁移，文件级声明同样盖不住。
test('F3 残留无主断言不能用文件级声明放行', () => {
  withFixtureRepo(repo => {
    const before = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nfor (const n of ['a']) it(`x ${n}`, () => { assert.equal(covered(), 1); assert.equal(extra(), 2) })\n"
    const after = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nit('x a', () => { assert.equal(covered(), 1); assert.equal(extra(), 2) })\nassert.equal(residual(), 3)\n"
    repo.write(TEST_FILE, before)
    const base = repo.commit('base template case')
    repo.write(TEST_FILE, after)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 理由：试图用文件级声明盖住残留的无主断言。\n`)
    repo.commit('partial migration behind a file-level declaration')
    const result = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].reason, 'test-assertion-removed-or-rewritten')
    assert.equal(result.violations[0].declarable, false)
  })
})

test('含原样保留的顶层断言 helper 时：完整归因迁移可通过，削弱/漏调 helper 仍硬拒', () => {
  withFixtureRepo(repo => {
    const helper = "import test from 'node:test'\nimport assert from 'node:assert/strict'\nfunction check(v) { assert.equal(v, 1) }\n"
    const before = helper + "for (const n of ['a', 'b']) test(`covers ${n}`, () => { check(1); assert.equal(needs([n]), true) })\n"
    const pathAAfter = helper + "test('covers all', () => { for (const n of ['a', 'b']) { check(1); assert.equal(needs([n]), true) } })\n"
    const pathBAfter = helper + "test('covers a', () => { check(1); assert.equal(needs(['a']), true) })\ntest('covers b', () => { check(1); assert.equal(needs(['b']), true) })\n"
    const deadHelperAfter = helper + "test('covers all', () => { for (const n of ['a', 'b']) { assert.equal(needs([n]), true) } })\n"

    repo.write(TEST_FILE, before)
    const base = repo.commit('base helper + dynamic template')

    // 1. Path A（纯静态化、保留 helper 且调用次数不降）→ 零违规直接放行
    repo.write(TEST_FILE, pathAAfter)
    repo.commit('staticize loop preserving helper')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])

    // 2. 丢弃 helper 调用 → 即使带 `:: *` 声明仍不可放行
    repo.write(TEST_FILE, deadHelperAfter)
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n  - 理由：试图丢掉 helper 调用。\n`)
    repo.commit('drop helper call behind file-level declaration')
    const deadRes = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(deadRes.violations.length, 1)
    assert.equal(deadRes.violations[0].declarable, false)

    // 3. Path B（展开字面量 + 保留 helper + 有效 `:: *` 声明）→ 放行
    repo.write(TEST_FILE, pathBAfter)
    repo.commit('unroll loop preserving helper with declaration')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])

    // 4. B1/B3 对抗：对 helper 重新赋值或在 Path B 期间削弱既有具名用例 → 即使带 `:: *` 仍硬拒
    const withExistingBefore = helper + "for (const n of ['a', 'b']) test(`covers ${n}`, () => { check(1); assert.equal(needs([n]), true) })\ntest('existing', () => { assert.equal(keep(), 1) })\n"
    repo.write(TEST_FILE, withExistingBefore)
    const base2 = repo.commit('base helper + dynamic + existing named case')

    repo.write(TEST_FILE, helper + "check = () => {}\ntest('covers all', () => { for (const n of ['a', 'b']) { check(1); assert.equal(needs([n]), true) } })\ntest('existing', () => { assert.equal(keep(), 1) })\n")
    repo.commit('reassign helper in Path A')
    const reassignRes = verifyTestStandardDeclarations({ root: repo.root, base: base2 })
    assert.equal(reassignRes.violations.length, 1)
    assert.equal(reassignRes.violations[0].declarable, false)

    repo.write(TEST_FILE, helper + "test('covers a', () => { check(1); assert.equal(needs(['a']), true) })\ntest('covers b', () => { check(1); assert.equal(needs(['b']), true) })\ntest('existing', () => { assert.ok(true) })\n")
    repo.commit('weaken existing named case during Path B')
    const weakenExistingRes = verifyTestStandardDeclarations({ root: repo.root, base: base2 })
    assert.equal(weakenExistingRes.violations.length, 1)
    assert.equal(weakenExistingRes.violations[0].declarable, false)
  })
})

test('仅被具名用例调用的顶层纯断言 helper 原位改写须按调用方用例声明，逃逸/无主调用仍硬拒 (#773)', () => {
  withFixtureRepo(repo => {
    const baseSource = [
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      'function check(v) { assert.equal(v, 1) }',
      "test('case A', () => { check(1) })",
      "test('case B', () => { check(1) })",
    ].join('\n')

    repo.write(TEST_FILE, baseSource)
    const base = repo.commit('base sole-named-case helper with two callers')

    // 1. 未声明时阻断，并精确点名两个调用方用例且允许声明
    repo.write(TEST_FILE, baseSource.replace('v, 1', 'v, 2'))
    repo.commit('rewrite helper assertion without declaration')
    const undeclared = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(undeclared.violations.length, 1)
    assert.equal(undeclared.violations[0].declarable, true)
    assert.deepEqual(undeclared.violations[0].missing, ['case A', 'case B'])

    // 2. 只声明 case A 仍缺失 case B
    repo.write(SPEC_FILE, `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`case A\`\n  - 理由：只声明一个调用方。\n`)
    repo.commit('declare only case A')
    const partial = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(partial.violations.length, 1)
    assert.equal(partial.violations[0].declarable, true)
    assert.deepEqual(partial.violations[0].missing, ['case B'])

    // 3. 补全全部调用方具名声明后放行
    repo.write(
      SPEC_FILE,
      `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`case A\`\n- \`${TEST_FILE}\` :: \`case B\`\n  - 理由：需求更新契约期望值。\n`,
    )
    repo.commit('declare both calling cases')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])

    // 4. 对抗：即使同时写了文件级 :: * 与具名声明，逃逸 / 无主调用 / 死 helper / 掏空 helper 一律硬拒（declarable: false）
    const adversarialCases = [
      [baseSource + '\nexport { check }', 'escaped helper'],
      [baseSource + '\ncheck(0)', 'unattributed top-level caller'],
      ["import test from 'node:test'\nimport assert from 'node:assert/strict'\nfunction check(v) { assert.equal(v, 1) }\n", 'dead helper'],
    ]
    for (const [advBefore, label] of adversarialCases) {
      repo.write(TEST_FILE, advBefore)
      repo.write(SPEC_FILE, SPEC_HEADER)
      const advBase = repo.commit(`base for ${label}`)
      repo.write(TEST_FILE, advBefore.replace('v, 1', 'v, 9'))
      repo.write(
        SPEC_FILE,
        `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n- \`${TEST_FILE}\` :: \`case A\`\n- \`${TEST_FILE}\` :: \`case B\`\n  - 理由：试图声明。\n`,
      )
      repo.commit(`edit ${label} behind declarations`)
      const advRes = verifyTestStandardDeclarations({ root: repo.root, base: advBase })
      assert.equal(advRes.violations.length, 1, label)
      assert.equal(advRes.violations[0].declarable, false, label)
    }

    // 掏空 helper 体也须硬拒
    repo.write(TEST_FILE, baseSource)
    repo.write(SPEC_FILE, SPEC_HEADER)
    const emptyBase = repo.commit('base before emptying helper')
    repo.write(TEST_FILE, baseSource.replace('assert.equal(v, 1)', ''))
    repo.write(
      SPEC_FILE,
      `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n- \`${TEST_FILE}\` :: \`case A\`\n- \`${TEST_FILE}\` :: \`case B\`\n  - 理由：试图声明掏空 helper。\n`,
    )
    repo.commit('empty helper behind declarations')
    const emptyRes = verifyTestStandardDeclarations({ root: repo.root, base: emptyBase })
    assert.equal(emptyRes.violations.length, 1)
    assert.equal(emptyRes.violations[0].declarable, false)
  })
})

test('零参 helper.toString() 序列化的具名用例原位改写可按用例声明放行，越界逃逸仍硬拒 (#791)', () => {
  withFixtureRepo(repo => {
    const baseSource = [
      "import test from 'node:test'",
      'async function driveBrowser(cfg) {',
      "  const assert = (await import('node:assert/strict')).default",
      '  assert.equal(cfg.width, 44)',
      '}',
      "test('e2e serialized', () => {",
      '  run(`const d = ${driveBrowser.toString()};`)',
      '})',
    ].join('\n')

    repo.write(TEST_FILE, baseSource)
    const base = repo.commit('base serialized helper e2e')

    // 1. 未声明时阻断，但开放该具名调用方声明通道
    repo.write(TEST_FILE, baseSource.replace('44', '56'))
    repo.commit('update serialized assertion without declaration')
    const undeclared = verifyTestStandardDeclarations({ root: repo.root, base })
    assert.equal(undeclared.violations.length, 1)
    assert.equal(undeclared.violations[0].declarable, true)
    assert.deepEqual(undeclared.violations[0].missing, ['e2e serialized'])

    // 2. 补充匹配的具名声明后放行
    repo.write(
      SPEC_FILE,
      `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`e2e serialized\`\n  - 理由：卡片尺寸规格从 44 升级为 56。\n`,
    )
    repo.commit('declare serialized e2e case')
    assert.deepEqual(verifyTestStandardDeclarations({ root: repo.root, base }).violations, [])

    // 3. 越界逃逸（带参 toString(1) / 顶层 toString() / test.skip 内 toString() / 掏空 body）即使同时写 :: * 与具名声明也须硬拒
    const advVariants = [
      [baseSource + "\ntest('bad arg', () => { driveBrowser.toString(1) })", 'non-zero arg toString'],
      [baseSource + '\nconst x = driveBrowser.toString()', 'top-level toString'],
      ["import test from 'node:test'\nasync function driveBrowser(cfg) {\n  const assert = (await import('node:assert/strict')).default\n  assert.equal(cfg.width, 44)\n}\ntest.skip('e2e serialized', () => { run(driveBrowser.toString()) })", 'skip-only toString'],
    ]
    for (const [advBefore, label] of advVariants) {
      repo.write(TEST_FILE, advBefore)
      repo.write(SPEC_FILE, SPEC_HEADER)
      const advBase = repo.commit(`base for ${label}`)
      repo.write(TEST_FILE, advBefore.replace('44', '56'))
      repo.write(
        SPEC_FILE,
        `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n- \`${TEST_FILE}\` :: \`e2e serialized\`\n  - 理由：尝试绕过。\n`,
      )
      repo.commit(`edit ${label} behind declarations`)
      const advRes = verifyTestStandardDeclarations({ root: repo.root, base: advBase })
      assert.equal(advRes.violations.length, 1, label)
      assert.equal(advRes.violations[0].declarable, false, label)
    }

    repo.write(TEST_FILE, baseSource)
    repo.write(SPEC_FILE, SPEC_HEADER)
    const emptyBase = repo.commit('base before emptying serialized helper')
    repo.write(TEST_FILE, baseSource.replace('assert.equal(cfg.width, 44)', ''))
    repo.write(
      SPEC_FILE,
      `${SPEC_HEADER}\n## 旧标准变更\n\n- \`${TEST_FILE}\` :: \`*\`\n- \`${TEST_FILE}\` :: \`e2e serialized\`\n  - 理由：尝试声明掏空。\n`,
    )
    repo.commit('empty serialized helper behind declarations')
    const emptyRes = verifyTestStandardDeclarations({ root: repo.root, base: emptyBase })
    assert.equal(emptyRes.violations.length, 1)
    assert.equal(emptyRes.violations[0].declarable, false)
  })
})
