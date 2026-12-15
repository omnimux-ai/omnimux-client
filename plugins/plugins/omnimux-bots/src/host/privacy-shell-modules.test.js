import test from 'node:test'
import assert from 'node:assert/strict'

import * as privacy from './privacy.js'
import * as shellExpand from './privacy-shell-expand.js'
import * as shellVars from './privacy-shell-vars.js'
import * as shellSpecs from './privacy-shell-specs.js'
import * as shellGate from './privacy-shell-gate.js'
import * as shellParser from './privacy-shell-parser.js'

const EXPECTED_PRIVACY_EXPORTS = [
  'applySegmentAssignmentsToVars',
  'assertSafeShellInputText',
  'createPrivacyService',
  'expandBraceAlternations',
  'expandBraceAlternationsWithMeta',
  'expandParamString',
  'expandShellTilde',
  'extractAttachedOptionPathTails',
  'extractCdActionFromSegment',
  'extractCdTargetFromSegment',
  'extractCommandSubstitutionScripts',
  'extractSubshellScriptsFromSegment',
  'findInteractiveHistexpandReason',
  'getSegmentAttachedArgShortFlags',
  'getSegmentAttachedPathArgSpecs',
  'hasDirectHostModuleAccess',
  'isAssignPartUnquotedTilde',
  'isCdCommandName',
  'isFormUnquotedTilde',
  'normalizeCodeExpressions',
  'parseSequenceBody',
  'parseShellSegments',
  'safeAccessibleDir',
  'splitPosixCellsWithIfs',
]

test('privacy.js preserves exact 24-export surface and direct === identity to extracted shell modules', () => {
  assert.deepEqual(Object.keys(privacy).sort(), EXPECTED_PRIVACY_EXPORTS)

  assert.strictEqual(privacy.assertSafeShellInputText, shellExpand.assertSafeShellInputText)
  assert.strictEqual(privacy.expandBraceAlternations, shellExpand.expandBraceAlternations)
  assert.strictEqual(privacy.expandBraceAlternationsWithMeta, shellExpand.expandBraceAlternationsWithMeta)
  assert.strictEqual(privacy.expandParamString, shellExpand.expandParamString)
  assert.strictEqual(privacy.extractAttachedOptionPathTails, shellExpand.extractAttachedOptionPathTails)
  assert.strictEqual(privacy.extractCommandSubstitutionScripts, shellExpand.extractCommandSubstitutionScripts)
  assert.strictEqual(privacy.findInteractiveHistexpandReason, shellExpand.findInteractiveHistexpandReason)
  assert.strictEqual(privacy.hasDirectHostModuleAccess, shellExpand.hasDirectHostModuleAccess)
  assert.strictEqual(privacy.normalizeCodeExpressions, shellExpand.normalizeCodeExpressions)
  assert.strictEqual(privacy.parseSequenceBody, shellExpand.parseSequenceBody)

  assert.strictEqual(privacy.applySegmentAssignmentsToVars, shellVars.applySegmentAssignmentsToVars)
  assert.strictEqual(privacy.expandShellTilde, shellVars.expandShellTilde)
  assert.strictEqual(privacy.isAssignPartUnquotedTilde, shellVars.isAssignPartUnquotedTilde)
  assert.strictEqual(privacy.isFormUnquotedTilde, shellVars.isFormUnquotedTilde)
  assert.strictEqual(privacy.splitPosixCellsWithIfs, shellVars.splitPosixCellsWithIfs)

  assert.strictEqual(privacy.extractCdActionFromSegment, shellGate.extractCdActionFromSegment)
  assert.strictEqual(privacy.extractCdTargetFromSegment, shellGate.extractCdTargetFromSegment)
  assert.strictEqual(privacy.extractSubshellScriptsFromSegment, shellGate.extractSubshellScriptsFromSegment)
  assert.strictEqual(privacy.getSegmentAttachedArgShortFlags, shellGate.getSegmentAttachedArgShortFlags)
  assert.strictEqual(privacy.getSegmentAttachedPathArgSpecs, shellGate.getSegmentAttachedPathArgSpecs)
  assert.strictEqual(privacy.isCdCommandName, shellGate.isCdCommandName)

  assert.strictEqual(privacy.parseShellSegments, shellParser.parseShellSegments)
})

test('privacy-shell-expand handles input safety, history/module guards, brace sequences, param expansion, and subcommands', () => {
  assert.doesNotThrow(() => shellExpand.assertSafeShellInputText('echo hello world\n'))
  assert.throws(() => shellExpand.assertSafeShellInputText('echo \x1b[31mred'), /control/i)

  assert.equal(shellExpand.findInteractiveHistexpandReason('echo !!'), 'Interactive bash history expansion (!) is blocked near protected scope.')
  assert.equal(shellExpand.findInteractiveHistexpandReason("echo '!!'"), null)

  assert.equal(shellExpand.normalizeCodeExpressions("import('node:' + 'fs')"), 'import("node:fs")')
  assert.equal(shellExpand.hasDirectHostModuleAccess("const f = require('node:' + 'fs')"), true)
  assert.equal(shellExpand.hasDirectHostModuleAccess('const sum = 1 + 2'), false)

  const seq = shellExpand.parseSequenceBody('1..3', 10)
  assert.deepEqual(seq, { values: ['1', '2', '3'], overflowed: false })

  const braceRes = shellExpand.expandBraceAlternationsWithMeta('src/{a,b}.js')
  assert.equal(braceRes.overflowed, false)
  assert.equal(braceRes.hasRemaining, false)
  assert.deepEqual(braceRes.branches, ['src/a.js', 'src/b.js'])
  assert.deepEqual(shellExpand.expandBraceAlternations('item{1..2}', { requireComma: true, allowSequence: true }), ['item1', 'item2'])

  const envVars = new Map([['FOO', new Set(['bar'])]])
  const expanded = shellExpand.expandParamString('${FOO:-fallback}', { vars: envVars, strictShell: true })
  assert.equal(expanded.primary, 'bar')
  assert.equal(expanded.unresolvableReason, null)

  assert.deepEqual(shellExpand.extractCommandSubstitutionScripts('echo $(pwd) `id`'), ['pwd', 'id'])

  const tails = shellExpand.extractAttachedOptionPathTails('-C/tmp/dir', {
    argShortFlags: new Set(['C']),
    pathArgShortFlags: new Set(['C']),
  })
  assert.deepEqual(tails, ['/tmp/dir'])

  const re = shellExpand.unexpandedBracesToRegex('{foo,bar}.txt')
  assert.ok(re instanceof RegExp)
  assert.equal(re.test('foo.txt'), true)
  assert.equal(re.test('baz.txt'), false)
})

test('privacy-shell-vars handles tilde expansion, IFS cell splitting, and assignment tracking', () => {
  const tilde = shellVars.expandShellTilde('~/docs/a.txt', { home: '/work/user' })
  assert.deepEqual(tilde, ['/work/user/docs/a.txt'])

  assert.equal(shellVars.isFormUnquotedTilde({ hasUnquotedTildePrefix: true }, '~/x'), true)
  assert.equal(shellVars.isFormUnquotedTilde({ unquotedTildeBranches: new Set() }, '~/x'), false)
  assert.equal(shellVars.isAssignPartUnquotedTilde({ hasUnquotedAssignTilde: true }, '~/sub'), true)

  const cells = Array.from('$ITEMS', ch => ({ ch, qt: null, q: false, brace: false }))
  const splitRes = shellVars.splitPosixCellsWithIfs(cells, {
    vars: new Map([['ITEMS', new Set(['alpha beta'])]]),
    dialect: 'posix',
  })
  assert.deepEqual(splitRes.words, ['alpha', 'beta'])
  assert.equal(splitRes.hasIfsMultiWord, true)

  const parsed = shellParser.parseShellSegments('TARGET=/tmp/alpha', { dialect: 'posix' })
  const firstSeg = parsed.at(0)
  assert.ok(firstSeg)
  const vars = new Map()
  shellVars.applySegmentAssignmentsToVars(firstSeg, { vars, dialect: 'posix' })
  assert.deepEqual([...vars.get('TARGET')], ['/tmp/alpha'])
})

test('privacy-shell-specs handles wrapper parsing, strict core options, pwsh cmdlets, and diff operands', () => {
  const envSeg = shellParser.parseShellSegments('env -u TEST_VAR ls -la', { dialect: 'posix' }).at(0)
  const wrapRes = shellSpecs.parseWrapperOptions(envSeg.tokens, 1, shellSpecs.WRAPPER_SPECS.env, { strictShell: true })
  assert.equal(wrapRes.violation, null)
  assert.equal(wrapRes.nextIndex, 3)

  const badLs = shellParser.parseShellSegments('ls -L dir', { dialect: 'posix' }).at(0)
  const lsArgTokens = badLs.tokens.slice(1)
  const lsViolation = shellSpecs.checkStrictCoreOptions(lsArgTokens, shellSpecs.STRICT_CORE_OPTION_SPECS.ls, 'ls')
  assert.match(lsViolation, /Option "-L" in "ls" is blocked/)

  const badGci = shellParser.parseShellSegments('get-childitem -recurse .', { dialect: 'pwsh' }).at(0)
  const gciViolation = shellSpecs.checkStrictPwshCmdletOptions(
    badGci.tokens.slice(1),
    shellSpecs.STRICT_PWSH_CMDLET_SPECS['get-childitem'],
    'get-childitem',
  )
  assert.match(gciViolation, /Option "-recurse" in "get-childitem" is blocked/)

  const diffSeg = shellParser.parseShellSegments('diff -ru /tmp/a /tmp/b', { dialect: 'posix' }).at(0)
  const diffOps = shellSpecs.extractDiffOperandTokens(diffSeg.tokens.slice(1))
  assert.equal(diffOps.hasRecursive, true)
  assert.deepEqual(diffOps.operandTokens.map(tok => tok.dequoted), ['/tmp/a', '/tmp/b'])
})

test('privacy-shell-gate and parser enforce strict allowlists and extract wrapper, cd, and subshell metadata', () => {
  const gated = shellParser.parseShellSegments('cat file.txt', { dialect: 'posix', strictShell: true })
  assert.equal(gated.unresolvableReason, null)
  assert.equal(gated.length, 1)

  const blocked = shellParser.parseShellSegments('curl https://example.com', { dialect: 'posix', strictShell: true })
  assert.match(blocked.unresolvableReason, /not in the strict privacy allowlist/)

  const awkSeg = shellParser.parseShellSegments('awk -f script.awk input.txt', { dialect: 'posix' }).at(0)
  const shortFlags = shellGate.getSegmentAttachedArgShortFlags(awkSeg, 'posix')
  assert.equal(shortFlags.has('f'), true)
  const pathSpecs = shellGate.getSegmentAttachedPathArgSpecs(awkSeg, 'posix')
  assert.equal(pathSpecs.cmdPathArgShort.has('f'), true)

  const subSeg = shellParser.parseShellSegments('env -u FOO bash -c "pwd"', { dialect: 'posix' }).at(0)
  assert.deepEqual(shellGate.extractSubshellScriptsFromSegment(subSeg, 'posix'), ['pwd'])

  assert.equal(shellGate.isCdCommandName('pushd', 'posix'), true)
  assert.equal(shellGate.isCdCommandName('Set-Location', 'pwsh'), true)

  const cdSeg = shellParser.parseShellSegments('command cd /tmp/work', { dialect: 'posix' }).at(0)
  const cdAction = shellGate.extractCdActionFromSegment(cdSeg, 'posix')
  assert.equal(cdAction.kind, 'cd')
  assert.deepEqual(cdAction.branches, ['/tmp/work'])
  const cdTarget = shellGate.extractCdTargetFromSegment(cdSeg, 'posix')
  assert.equal(cdTarget.dequoted, '/tmp/work')
})
