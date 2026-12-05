import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withFixtureRepo, runNodeCli, readRepoFile, REPO_ROOT } from './lib/git-fixture-repo.mjs'
import {
  NO_REGRESSION_TEST_SECTION,
  NO_REGRESSION_TEST_TRAILER,
  REGRESSION_EVIDENCE_SECTION,
  hasMeaningfulAddedCode,
  isFixLabel,
  isFixSubject,
  isProductCodePath,
  isTestFilePath,
  resolveCliOptions,
  verifyFixRegressionTest,
} from './verify-fix-regression-test.mjs'

const PROD_FILE = 'plugins/plugins/omnimux/src/host/demo.js'
const TEST_FILE = 'plugins/plugins/omnimux/src/host/demo.test.js'
const SPEC_FILE = 'specs/fix-demo.spec.md'
const CLI_PATH = `${REPO_ROOT}/scripts/verify-fix-regression-test.mjs`
const PROPERTY_TEST = [
  "import assert from 'node:assert/strict'",
  "import { f } from './demo.js'",
  'for (const input of [null, undefined]) assert.equal(f(input), 0)',
  '',
].join('\n')
const PROPERTY_CASE = [
  '### 缺省输入',
  '- 输入范围：遍历调用时省略参数和显式传入 null 的两种输入。',
  '- 性质：缺省值始终归一为 0。',
  `- 属性用例：\`${TEST_FILE}\``,
  `- 撤回后失败：在同一 Node 版本运行 node ${TEST_FILE}，首个样本的实际值 null，预期 0。`,
  '- 恢复后通过：同一命令和两个输入均通过，退出码为 0。',
].join('\n')
const RETAINED_CASE = [
  '### 原生窗口恢复',
  '- 输入范围：关闭再打开具有已保存位置的原生窗口。',
  '- 性质：窗口打开后保留原位置。',
  `- 原回归：\`${TEST_FILE}\``,
  '- 覆盖边界：原用例覆盖保存和读取的位置，真实窗口管理器的事件顺序依赖目标系统，当前夹具无法稳定重放。',
].join('\n')
const WAIVER_CASE = [
  '### 原生签名',
  '- 输入范围：有受支持签名身份的发布构建。',
  '- 性质：签名产生可通过系统验签的安装包。',
  '- 覆盖边界：签名身份和公证服务需要目标环境，当前没有可保留的自动用例，真机验签覆盖该发布路径。',
].join('\n')
const evidenceSpec = (...cases) => `# Demo\n\n## ${REGRESSION_EVIDENCE_SECTION}\n\n${cases.join('\n\n')}\n`

test('路径与标题分类覆盖产品源码、测试、构建产物与标签', () => {
  assert.equal(isFixSubject('fix(canvas): prevent stale slot state'), true)
  assert.equal(isFixSubject('fix!: handle null payload'), true)
  assert.equal(isFixSubject('bugfix: clamp zero duration'), true)
  assert.equal(isFixSubject('feat(canvas): add slot preview'), false)
  assert.equal(isFixSubject('docs: fix typo in readme'), false)

  assert.equal(isFixLabel('bug'), true)
  assert.equal(isFixLabel('regression'), true)
  assert.equal(isFixLabel('enhancement'), false)

  assert.equal(isProductCodePath(PROD_FILE), true)
  assert.equal(isProductCodePath('app/dsh-desktop-next/src/main.ts'), true)
  assert.equal(isProductCodePath('app/dsh-community-market/src/index.ts'), true)
  assert.equal(isProductCodePath('app/dsh-desktop-next/scripts/build.mjs'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux/scripts/build-client.mjs'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux-browser/extension/src/background/index.ts'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux-browser/extension/scripts/build.mjs'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux-browser/extension/src/background/index.test.ts'), false)
  assert.equal(isProductCodePath('plugins/scripts/verify-fix-regression-test.mjs'), true)
  assert.equal(isProductCodePath('plugins/scripts/auto-qa-gate.mjs'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux/lib/client.js'), false)
  assert.equal(isProductCodePath('docs/subsystems.md'), false)
  assert.equal(isProductCodePath(TEST_FILE), false)

  assert.equal(isTestFilePath(TEST_FILE), true)
  assert.equal(isTestFilePath('plugins/plugins/omnimux-social/src/contracts.type-test.ts'), true)
  assert.equal(isProductCodePath('plugins/plugins/omnimux-social/src/contracts.type-test.ts'), false)
  assert.equal(isTestFilePath('app/scripts/verify-desktop-acceptance.test.mjs'), true)
  assert.equal(isTestFilePath('plugins/scripts/verify-fix-regression-test.test.mjs'), true)
  assert.equal(isTestFilePath('plugins/scripts/test-dx-pipeline.mjs'), true)
  assert.equal(isTestFilePath('app/scripts/test-smoke.mjs'), true)
  assert.equal(isTestFilePath('plugins/scripts/verify-fix-regression-test.mjs'), false)
  assert.equal(isTestFilePath('plugins/plugins/omnimux/tests/fixtures/sample.js'), false)
  assert.equal(isTestFilePath('specs/fix-demo.spec.md'), false)
})

test('hasMeaningfulAddedCode 区分真实代码新增与纯注释/空行改动', () => {
  assert.equal(hasMeaningfulAddedCode('+++ b/a.test.js\n+\n+// only a comment\n+  /* block comment */\n'), false)
  assert.equal(hasMeaningfulAddedCode('+++ b/a.test.js\n+/*\n+ multi line\n+ comment\n+*/\n'), false)
  assert.equal(hasMeaningfulAddedCode('+++ b/a.test.js\n+assert.equal(actual, expected)\n'), true)
})

test('fix 改动修改产品源码但缺少回归测试时阻断', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.commit('fix(omnimux): handle undefined input')

    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.ok, false)
    assert.equal(result.status, 'missing-regression-test')
    assert.deepEqual(result.productFiles, [PROD_FILE])
    assert.deepEqual(result.qualifiedTests, [])
  })
})

test('fix 改动同时新增有效回归测试时通过', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.commit('fix(omnimux): handle undefined input with regression test')

    const testOnly = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(testOnly.ok, false)
    assert.equal(testOnly.status, 'missing-regression-evidence')
    assert.deepEqual(testOnly.qualifiedTests, [TEST_FILE])

    const passed = runNodeCli([TEST_FILE], { cwd: repo.root })
    assert.equal(passed.status, 0)
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const historical = runNodeCli([TEST_FILE], { cwd: repo.root })
    assert.equal(historical.status, 1)
    assert.match(historical.stderr, /null !== 0/)
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')

    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE))
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'missing-regression-evidence')
    repo.commit('test: record property evidence')

    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.ok, true)
    assert.equal(result.status, 'covered')
    assert.deepEqual(result.qualifiedTests, [TEST_FILE])
    assert.deepEqual(result.evidence, [{ ref: SPEC_FILE, name: '缺省输入', mode: 'property', path: TEST_FILE, issues: [] }])
  })
})

test('缺失、占位、重复字段或引用非本次强化的测试时，回归记录被拒绝', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write('scripts/old.test.mjs', 'export const original = true\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.commit('fix: handle default values')

    for (const [key, placeholder] of [['输入范围', '待补充'], ['性质', '待补充'], ['撤回后失败', '**待补充**'], ['恢复后通过', '`待补充`']]) {
      repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE.replace(new RegExp(`^- ${key}：.*$`, 'm'), `- ${key}：${placeholder}`)))
      repo.commit(`docs: leave ${key} as a placeholder`)
      const result = verifyFixRegressionTest({ root: repo.root, base })
      assert.equal(result.status, 'invalid-regression-evidence')
      assert.deepEqual(result.evidence[0].issues, [`须填写 ${key}`])
    }

    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE.replace(TEST_FILE, 'scripts/old.test.mjs') + '\n- 性质：不能覆盖已填写的字段。'))
    repo.commit('docs: reference an unchanged test and duplicate a field')
    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.ok, false)
    assert.deepEqual(result.evidence[0].issues, ['重复字段 性质', '属性用例须引用本次新增或强化的测试文件'])
  })
})

test('旧证据、改标题和注释或代码块里的示例都不算本次记录', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE))
    const base = repo.commit('chore: init with prior evidence')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE.replace('### 缺省输入', '### 修改了标题')))
    repo.write('specs/example.md', `<!--\n${evidenceSpec(PROPERTY_CASE)}-->\n\n## ${REGRESSION_EVIDENCE_SECTION}\n\n\`\`\`\`md\n\`\`\`md\n${PROPERTY_CASE}\n\`\`\`\n\`\`\`\`\n`)
    repo.commit('fix: preserve defaults with no new visible evidence')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'missing-regression-evidence')

    repo.write('specs/copied.md', evidenceSpec(PROPERTY_CASE))
    repo.commit('docs: copy the same evidence into a new spec')
    const copied = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(copied.status, 'invalid-regression-evidence')
    assert.deepEqual(copied.evidence.map(item => item.ref), ['specs/copied.md'])

    repo.write('specs/copied.md', evidenceSpec(PROPERTY_CASE.replace(/^- 性质：(.*)$/m, '- 性质：**$1**')))
    repo.commit('docs: only format the copied evidence')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'invalid-regression-evidence')
    repo.remove('specs/copied.md')

    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE, '### 新用例只有标题'))
    repo.commit('docs: add an incomplete entry beside a prior record')
    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.status, 'invalid-regression-evidence')
    assert.deepEqual(result.evidence.map(item => item.name), ['新用例只有标题'])
  })
})

test('字段中的行内代码可以表示 HTML 注释标记', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE.replace(/^- 输入范围：.*$/m, '- 输入范围：可能出现 `<!--` 标记及空值。')))
    repo.commit('fix: normalize incomplete HTML markers')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'covered')
  })
})

test('重跑证据按运行链接识别更新，修改输入描述不能复用旧运行', () => {
  withFixtureRepo(repo => {
    const linked = PROPERTY_CASE
      .replace(/^- 撤回后失败：.*$/m, '- 撤回后失败：[首个样本仍为 null](https://example.com/runs/101)')
      .replace(/^- 恢复后通过：.*$/m, '- 恢复后通过：[同一命令和样本通过](https://example.com/runs/102)')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(SPEC_FILE, evidenceSpec(linked))
    const base = repo.commit('chore: init with earlier run evidence')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(linked.replace('两种输入。', '两种输入！').replace('首个样本仍为', '第一个样本仍为')))
    repo.commit('fix: only rephrase references to the old runs')
    const unchangedRuns = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(unchangedRuns.status, 'invalid-regression-evidence')
    assert.equal(unchangedRuns.evidence[0].issues.filter(issue => issue.includes('基线已有的运行证据')).length, 2)

    repo.write(SPEC_FILE, evidenceSpec(linked.replace('/runs/102', '/runs/104')))
    repo.commit('test: restore the fix without updating the historical run')
    const oneSided = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(oneSided.status, 'invalid-regression-evidence')
    assert.deepEqual(oneSided.evidence[0].issues, ['撤回后失败仍引用基线已有的运行证据'])

    repo.write(SPEC_FILE, evidenceSpec(linked.replace('/runs/102', '/runs/104')
      .replace('撤回后失败：[', '撤回后失败：新增的缺省时长断言失败。[')))
    repo.commit('test: rephrase the result while attaching the same historical log')
    const embedded = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(embedded.status, 'invalid-regression-evidence')
    assert.deepEqual(embedded.evidence[0].issues, ['撤回后失败仍引用基线已有的运行证据'])

    repo.write(SPEC_FILE, evidenceSpec(linked.replace('/runs/101', '/runs/103').replace('/runs/102', '/runs/104')))
    repo.commit('test: provide newer runs with the same result summaries')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'covered')
  })
})

test('一个缺陷的新证据不能掩盖另一个已修改缺陷的两条旧运行', () => {
  withFixtureRepo(repo => {
    const otherTest = TEST_FILE.replace('demo.test.js', 'retry.test.js')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE))
    const base = repo.commit('chore: init with prior evidence')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(otherTest, PROPERTY_TEST.replace('null, undefined', 'null, 3').replace('f(input), 0', 'f(input), input ?? 0'))
    const expanded = PROPERTY_CASE.replace('两种输入。', '两种输入及来自重试任务的恢复状态。')
    const fresh = PROPERTY_CASE.replace('### 缺省输入', '### 重试输入').replace(TEST_FILE, otherTest)
    repo.write(SPEC_FILE, evidenceSpec(expanded, fresh))
    repo.commit('fix: update both defaults and retry coverage')
    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.status, 'invalid-regression-evidence')
    assert.deepEqual(result.evidence.map(item => [item.name, item.issues.length]), [['缺省输入', 2], ['重试输入', 0]])
  })
})

test('运行链接定义更新也算本次撤回与恢复证据', () => {
  withFixtureRepo(repo => {
    const references = PROPERTY_CASE
      .replace(/^- 撤回后失败：.*$/m, '- 撤回后失败：[缺省值断言][red-run]')
      .replace(/^- 恢复后通过：.*$/m, '- 恢复后通过：[green-run][]')
    const spec = (red, green) => `${evidenceSpec(references)}\n[red-run]: https://example.com/runs/${red}\n[green-run]: https://example.com/runs/${green}\n`
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(SPEC_FILE, spec(101, 102))
    const base = repo.commit('chore: init with linked runs')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, spec(103, 104))
    repo.commit('fix: normalize values and record new runs via link definitions')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'covered')
  })
})

test('逐字复制旧测试到新路径不会成为本次新增的属性用例', () => {
  withFixtureRepo(repo => {
    const duplicated = TEST_FILE.replace('demo.test.js', 'duplicate.test.js')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE))
    const base = repo.commit('chore: init with previous coverage')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(duplicated, PROPERTY_TEST)
    repo.write('specs/duplicate.spec.md', evidenceSpec(PROPERTY_CASE.replace(TEST_FILE, duplicated)))
    repo.commit('fix: claim copied tests and records under new paths')
    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.status, 'invalid-regression-evidence')
    assert.deepEqual(result.qualifiedTests, [])
  })
})

test('只改名的测试可以保留原回归，但不能算新增或强化的属性用例', () => {
  withFixtureRepo(repo => {
    const renamed = TEST_FILE.replace('demo.test.js', 'default-value.test.js')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(TEST_FILE, "import assert from 'node:assert/strict'\nimport { f } from './demo.js'\nassert.equal(f(2), 2)\n")
    const base = repo.commit('chore: init with a passing regression')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.git(['mv', TEST_FILE, renamed])
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE.replace(TEST_FILE, renamed)))
    repo.commit('fix: handle default values and rename an unchanged test')

    const renamedOnly = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(renamedOnly.status, 'invalid-regression-evidence')
    assert.deepEqual(renamedOnly.qualifiedTests, [])

    repo.write(renamed, PROPERTY_TEST)
    repo.commit('test: enforce the missing-input property in the renamed file')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'covered')
  })
})

test('生成用例无法稳定复现时，可以保留修复前已有的原回归并写清覆盖边界', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(TEST_FILE, "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
    const base = repo.commit('chore: init with native regression')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(SPEC_FILE, evidenceSpec(RETAINED_CASE))
    repo.commit('fix: preserve native window position')

    const result = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(result.ok, true)
    assert.equal(result.status, 'retained')
    assert.deepEqual(result.qualifiedTests, [])

    const renamed = TEST_FILE.replace('demo.test.js', 'native-window.test.js')
    repo.git(['mv', TEST_FILE, renamed])
    repo.write(SPEC_FILE, evidenceSpec(RETAINED_CASE.replace(TEST_FILE, renamed)))
    repo.commit('test: keep the old regression under a more precise name')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'retained')

    repo.remove(renamed)
    repo.write('scripts/new.test.mjs', PROPERTY_TEST.replace('./demo.js', `../${PROD_FILE}`))
    repo.commit('test: unrelated coverage does not preserve the original regression')
    const deleted = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(deleted.status, 'invalid-regression-evidence')
    assert.deepEqual(deleted.evidence[0].issues, ['原回归须引用修复前后都保留的测试文件'])

    repo.write(SPEC_FILE, evidenceSpec(RETAINED_CASE
      .replace(TEST_FILE, 'scripts/new.test.mjs')
      .replace(/^- 覆盖边界：.*$/m, '- 覆盖边界：待验证')))
    repo.commit('docs: a new test cannot stand in as the original')
    const newOnly = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(newOnly.ok, false)
    assert.deepEqual(newOnly.evidence[0].issues, ['须填写 覆盖边界', '原回归须引用修复前后都保留的测试文件'])
  })
})

test('PR 和队列压缩提交都能读取同一组属性与原回归记录', () => {
  withFixtureRepo(repo => {
    const nativeTest = TEST_FILE.replace('demo.test.js', 'native.test.js')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(nativeTest, "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
    const base = repo.commit('chore: init')
    repo.git(['switch', '-c', 'candidate'])
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE, RETAINED_CASE.replace(TEST_FILE, nativeTest)))
    repo.commit('update window defaults and regression records')
    const prResult = verifyFixRegressionTest({ root: repo.root, base, prTitle: 'fix: preserve window defaults' })
    assert.equal(prResult.ok, true)
    assert.deepEqual(prResult.evidence.map(item => item.mode), ['property', 'retained'])

    repo.git(['switch', 'main'])
    repo.git(['merge', '--squash', 'candidate'])
    repo.commit('fix: preserve window defaults (#42)')
    const queueResult = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(queueResult.ok, true)
    assert.deepEqual(queueResult.evidence, prResult.evidence)
  })
})

test('只在测试文件里加空行或注释、或删除测试文件，无法绕过门禁', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(TEST_FILE, "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n")
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(TEST_FILE, "import assert from 'node:assert/strict'\n// touch comment only\n\nassert.equal(1, 1)\n")
    repo.commit('fix(omnimux): touch test with comment only')

    const commentOnly = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(commentOnly.ok, false)
    assert.equal(commentOnly.status, 'missing-regression-test')
    assert.deepEqual(commentOnly.ignoredTestTouches, [TEST_FILE])

    repo.remove(TEST_FILE)
    repo.commit('fix(omnimux): delete test instead')
    const deletedTest = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(deletedTest.ok, false)
    assert.equal(deletedTest.status, 'missing-regression-test')
  })
})

test('非 fix 变更、以及仅改文档或工作流的 fix 变更自动放行', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write('README.md', 'hello\n')
    const base = repo.commit('chore: init')

    repo.write(PROD_FILE, 'export const f = x => x + 1\n')
    repo.commit('feat(omnimux): add increment helper')
    const featResult = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(featResult.ok, true)
    assert.equal(featResult.status, 'not-a-fix')
  })

  withFixtureRepo(repo => {
    repo.write('README.md', 'hello\n')
    const base = repo.commit('chore: init')
    repo.write('README.md', 'hello world\n')
    repo.commit('fix(docs): correct broken badge link')

    const docsFix = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(docsFix.ok, true)
    assert.equal(docsFix.status, 'no-product-code-changed')
  })
})

test('即使提交未用 fix 前缀，PR 标题或 bug 标签仍会触发门禁', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.commit('update fallback handling')

    const byTitle = verifyFixRegressionTest({
      root: repo.root,
      base,
      prTitle: 'fix(host): guard null fallback',
    })
    assert.equal(byTitle.ok, false)
    assert.equal(byTitle.status, 'missing-regression-test')

    const byLabel = verifyFixRegressionTest({
      root: repo.root,
      base,
      labels: ['bug'],
    })
    assert.equal(byLabel.ok, false)
    assert.equal(byLabel.status, 'missing-regression-test')
  })
})

test('已提交的 spec 无回归测试声明与 commit trailer 可显式豁免，但旧声明、未提交声明与过短声明无效', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(SPEC_FILE, `# old\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n历史上已有的旧声明不应该被后续提交直接复用放行。\n`)
    const base = repo.commit('chore: init with old spec')

    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    // 对旧 spec 做无关编辑以试图把 base 已有的旧声明带进 diff，同样不得复用放行
    repo.write(SPEC_FILE, `# old (touched)\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n历史上已有的旧声明不应该被后续提交直接复用放行。\n`)
    repo.commit('fix(omnimux): rely on stale spec')
    // base 里早有的声明不构成新豁免；未跟踪的工作区修改也不算数
    repo.write('specs/untracked.spec.md', `# untracked\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n这条声明未提交到 git，不应被 CI 侧门禁放行。\n`)
    const stale = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(stale.ok, false)
    assert.equal(stale.status, 'missing-regression-test')
    repo.remove('specs/untracked.spec.md')

    // 过短声明无效
    repo.write('specs/short.spec.md', `# short\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n手动测过了\n`)
    repo.commit('fix(omnimux): too short waiver')
    const tooShort = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(tooShort.ok, false)

    // 新增足够详细的已提交 spec 声明 → 放行
    repo.write('specs/short.spec.md', `# Valid\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n仅涉及 macOS Developer ID 签名环境脚本，无单测环境；已在真机完成完整签名与公证链路验证。\n`)
    repo.commit('fix(omnimux): add committed waiver')
    assert.equal(verifyFixRegressionTest({ root: repo.root, base }).status, 'missing-regression-evidence')
    repo.write('specs/short.spec.md', `${evidenceSpec(WAIVER_CASE)}\n## ${NO_REGRESSION_TEST_SECTION}\n\n仅涉及 macOS Developer ID 签名环境脚本，无单测环境；已在真机完成完整签名与公证链路验证。\n`)
    repo.commit('docs: describe the scope and limits of the workaround')
    const waivedBySpec = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(waivedBySpec.ok, true)
    assert.equal(waivedBySpec.status, 'waived')
    assert.equal(waivedBySpec.waivers[0].source, 'spec-section')
  })

  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(SPEC_FILE, evidenceSpec(WAIVER_CASE))
    repo.commit(`fix(omnimux): native notarization tweak\n\n${NO_REGRESSION_TEST_TRAILER}: 仅涉及签名工具链外部环境调用，已在真机打包实测并附上公证日志。`)

    const waivedByTrailer = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(waivedByTrailer.ok, true)
    assert.equal(waivedByTrailer.status, 'waived')
    assert.equal(waivedByTrailer.waivers[0].source, 'commit-trailer')
  })
})

test('一个缺陷的显式豁免不能覆盖同一规格中的其他缺陷', () => {
  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    const other = [
      '### 原生窗口',
      '- 输入范围：在目标系统打开新窗口。',
      '- 性质：窗口可接收焦点。',
      '- 覆盖边界：目前无原生窗口回归，仍需要在目标环境实测。',
    ].join('\n')
    const first = `${evidenceSpec(WAIVER_CASE, other)}\n## ${NO_REGRESSION_TEST_SECTION}\n\n### 原生签名\n\n签名工具链只在目标环境可用，已用目标机器完成安装包验签。\n`
    repo.write(SPEC_FILE, first)
    repo.commit('fix: validate signing and native windows')
    const incomplete = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(incomplete.status, 'invalid-regression-evidence')
    assert.deepEqual(incomplete.evidence[0].issues, [])
    assert.match(incomplete.evidence[1].issues.join(' '), /本缺陷.*无回归测试声明/)

    repo.write(SPEC_FILE, `${first}\n### 原生窗口\n\n目前没有窗口环境夹具，已在目标机器实测打开窗口及焦点切换。\n`)
    repo.commit('docs: record the separate native-window alternative verification')
    const complete = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(complete.status, 'waived')
    assert.equal(complete.waivers.length, 2)
    assert.deepEqual(complete.evidence.map(item => item.issues), [[], []])
  })
})

test('把旧规格豁免或旧 trailer 复制到新缺陷时阻断', () => {
  withFixtureRepo(repo => {
    const priorReason = '签名工具链只在目标环境可用，已用原发布机器完成安装包验签。'
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write('specs/old-signing.spec.md', `# Old signing\n\n## ${NO_REGRESSION_TEST_SECTION}\n\n${priorReason}\n`)
    const base = repo.commit(`fix: original signing issue\n\n${NO_REGRESSION_TEST_TRAILER}: ${priorReason}`)
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    const current = evidenceSpec(WAIVER_CASE.replace('### 原生签名', '### 新环境中的原生签名'))
    repo.write(SPEC_FILE, `${current}\n## ${NO_REGRESSION_TEST_SECTION}\n\n### 新环境中的原生签名\n\n${priorReason}\n`)
    repo.commit('fix: support signing from the new environment using the old waiver')
    const copiedSpec = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(copiedSpec.status, 'invalid-regression-evidence')
    assert.deepEqual(copiedSpec.waivers, [])

    repo.write(SPEC_FILE, current)
    repo.commit(`docs: copy the earlier commit waiver instead\n\n${NO_REGRESSION_TEST_TRAILER}: ${priorReason}`)
    const copiedTrailer = verifyFixRegressionTest({ root: repo.root, base })
    assert.equal(copiedTrailer.status, 'invalid-regression-evidence')
    assert.deepEqual(copiedTrailer.waivers, [])
  })
})

test('累计压缩队列按当前 PR 的一阶父提交隔离豁免', () => {
  withFixtureRepo(repo => {
    const otherFile = PROD_FILE.replace('demo.js', 'native-window.js')
    repo.write(PROD_FILE, 'export const f = x => x\n')
    repo.write(otherFile, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.git(['switch', '-c', 'signing-pr'])
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.write(SPEC_FILE, evidenceSpec(WAIVER_CASE))
    const signing = 'No-Regression-Test: 签名身份仅目标环境可用，已在隔离设备完成安装包签名和系统验签。'
    repo.commit(`fix: handle signing identities\n\n${signing}`)

    repo.git(['switch', 'main'])
    repo.git(['switch', '-c', 'native-pr'])
    repo.write(otherFile, 'export const f = x => x ?? 0\n')
    const otherSpec = 'specs/native.spec.md'
    repo.write(otherSpec, evidenceSpec([
      '### 原生窗口',
      '- 输入范围：目标平台唤醒后创建的窗口。',
      '- 性质：首个窗口被正确聚焦。',
      '- 覆盖边界：当前没有可保留的自动回归，需在真实窗口管理器中操作。',
    ].join('\n')))
    const native = 'No-Regression-Test: 系统唤醒与焦点依赖窗口管理器，已在目标系统实测唤醒和聚焦。'
    repo.commit(`fix: focus the first native window\n\n${native}`)

    repo.git(['switch', 'main'])
    repo.git(['merge', '--squash', 'signing-pr'])
    const predecessor = repo.commit(`fix: handle signing identities (#41)\n\n${signing}`)
    assert.equal(verifyFixRegressionTest({ root: repo.root, base, head: predecessor }).status, 'waived')
    repo.git(['merge', '--squash', 'native-pr'])
    const candidate = repo.commit(`fix: focus the first native window (#42)\n\n${native}`)

    const result = verifyFixRegressionTest({ root: repo.root, base: `${candidate}^1`, head: candidate })
    assert.equal(result.status, 'waived')
    assert.equal(result.comparisonBase, predecessor)
    assert.deepEqual(result.evidence.map(item => item.ref), [otherSpec])
    assert.equal(result.waivers.length, 1)
  })
})

test('CLI 解析环境变量与退出码行为一致', () => {
  const fromEnv = resolveCliOptions(['.', 'origin/main'], {
    PR_TITLE: 'fix(core): guard crash',
    PR_LABELS: '["bug","qa:pass"]',
  })
  assert.equal(fromEnv.prTitle, 'fix(core): guard crash')
  assert.deepEqual(fromEnv.labels, ['bug', 'qa:pass'])

  withFixtureRepo(repo => {
    repo.write(PROD_FILE, 'export const f = x => x\n')
    const base = repo.commit('chore: init')
    repo.write(PROD_FILE, 'export const f = x => x ?? 0\n')
    repo.commit('fix(omnimux): missing test')

    const failed = runNodeCli([CLI_PATH, repo.root, base])
    assert.equal(failed.status, 1)
    assert.match(failed.stdout, /阻断/)
    assert.match(failed.stdout, /AGENTS\.md#一坑一测试/)

    repo.write(TEST_FILE, PROPERTY_TEST)
    repo.write(SPEC_FILE, evidenceSpec(PROPERTY_CASE))
    repo.commit('test(omnimux): add regression test')
    const passed = runNodeCli([CLI_PATH, repo.root, base])
    assert.equal(passed.status, 0)
    assert.match(passed.stdout, /已包含有效回归测试/)
    assert.match(passed.stdout, /回归记录通过结构校验/)
  })
})

test('quality-gate.yml 真实执行 fix 回归测试门禁与其单测（元门禁）', () => {
  const workflow = readRepoFile(`${REPO_ROOT}/..`, '.github/workflows/quality-gate.yml')
  assert.ok(workflow, 'quality-gate.yml must exist')
  const executed = workflow
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
  assert.ok(
    executed.some(line => /^node\s+--test\s+scripts\/verify-fix-regression-test\.test\.mjs\b/.test(line)),
    'quality-gate.yml must execute verify-fix-regression-test.test.mjs',
  )
  assert.ok(
    executed.some(line => /^node\s+scripts\/verify-fix-regression-test\.mjs\b/.test(line)),
    'quality-gate.yml must execute verify-fix-regression-test.mjs',
  )
  assert.ok(executed.includes('regression_base="$QA_BASE"'))
  assert.ok(executed.includes('if [ "$GITHUB_EVENT_NAME" = merge_group ]; then'))
  assert.ok(executed.includes('regression_base="${QA_HEAD}^1"'))
  assert.ok(executed.includes('node scripts/verify-fix-regression-test.mjs . "$regression_base" --head "$QA_HEAD"'))
  assert.match(workflow, /types: \[opened, synchronize, reopened, edited, labeled, unlabeled\]/)
})
