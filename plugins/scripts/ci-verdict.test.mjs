import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateVerdict, applyVerdictLabel } from './ci-verdict.mjs'
import { deriveImpactMatrix } from './impact-matrix.mjs'

const roots = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'ci-verdict-'))
  roots.push(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  writeFileSync(join(root, 'README.md'), 'fixture\n')
  execFileSync('git', ['add', '.'], { cwd: root })
  execFileSync('git', ['-c', 'user.name=QA', '-c', 'user.email=qa@localhost', 'commit', '-qm', 'fixture'], { cwd: root })
  return root
}
const uiFiles = ['plugins/a/src/client/View.tsx']
const docsFiles = ['docs/guide.md']
const qa = files => ({ pass: true, summary: 'L0 passed', changedFiles: files })
const script = fileURLToPath(new URL('./ci-verdict.mjs', import.meta.url))

test('requires impact context and rejects malformed, pre-merge browser or contradictory matrices', () => {
  assert.equal(evaluateVerdict({ pass: true }).pass, false)
  const legacy = deriveImpactMatrix([])
  legacy.dimensions.browser.phase = 'pre-merge'
  // Old-policy shapes stay invalid: the shared Dev app is no longer the browser or Dev target.
  const legacyBrowserTarget = deriveImpactMatrix([])
  legacyBrowserTarget.dimensions.browser.target = 'dev'
  const legacyDevTarget = deriveImpactMatrix([])
  legacyDevTarget.dimensions.dev.target = 'dev'
  for (const impactMatrix of [{}, { dimensions: {} }, legacy, legacyBrowserTarget, legacyDevTarget, { ...deriveImpactMatrix([]), isUiChange: true }]) {
    assert.equal(evaluateVerdict(qa([]), { impactMatrix }).pass, false)
  }
  assert.equal(evaluateVerdict(qa(uiFiles), { impactMatrix: deriveImpactMatrix(docsFiles) }).pass, false)
  // Non-UI files carry no Dev gate anymore, so runtime-only and docs matrices are interchangeable...
  assert.equal(evaluateVerdict(qa(['plugins/a/src/server.js']), { impactMatrix: deriveImpactMatrix(docsFiles) }).pass, true)
  // ...and the surviving contradiction is a supplied matrix that overstates the browser requirement.
  assert.equal(evaluateVerdict(qa(docsFiles), { impactMatrix: deriveImpactMatrix(uiFiles) }).pass, false)
  assert.equal(evaluateVerdict({ pass: true }, { impactMatrix: deriveImpactMatrix(docsFiles) }).pass, true)
})

test('non-UI changes mark browser and Dev acceptance not applicable rather than passed', () => {
  for (const files of [[], docsFiles, ['scripts/server.mjs', 'docs/contracts/plugin-qa.md']]) {
    const verdict = evaluateVerdict(qa(files))
    assert.equal(verdict.pass, true)
    assert.equal(verdict.scope, 'pre-merge-static-tests')
    assert.equal(verdict.dimensions.browser.pass, null)
    assert.equal(verdict.dimensions.browser.status, 'not-applicable')
    assert.equal(verdict.dimensions.browser.target, 'worktree')
    assert.equal(verdict.dimensions.dev.required, false)
    assert.equal(verdict.dimensions.dev.pass, null)
    assert.equal(verdict.dimensions.dev.status, 'not-applicable')
    assert.equal(verdict.dimensions.dev.target, 'desktop-bot')
    assert.match(verdict.summary, /无客户端\/UI文件变更/)
  }
})

test('UI static CI passes while isolated-worktree browser verification stays post-merge pending and Dev is never required', () => {
  for (const files of [uiFiles, [...uiFiles, ...docsFiles], ['theme.scss']]) {
    const verdict = evaluateVerdict(qa(files))
    assert.equal(verdict.pass, true)
    assert.equal(verdict.dimensions.l0.status, 'passed')
    assert.equal(verdict.dimensions.browser.required, true)
    assert.equal(verdict.dimensions.browser.pass, null)
    assert.equal(verdict.dimensions.browser.status, 'pending')
    assert.equal(verdict.dimensions.browser.phase, 'post-merge')
    assert.equal(verdict.dimensions.browser.target, 'worktree')
    assert.equal(verdict.dimensions.dev.required, false)
    assert.equal(verdict.dimensions.dev.pass, null)
    assert.equal(verdict.dimensions.dev.status, 'not-applicable')
    assert.equal(verdict.dimensions.dev.phase, 'post-merge')
    assert.equal(verdict.dimensions.dev.target, 'desktop-bot')
    assert.doesNotMatch(verdict.summary, /ego-browser 通过/)
  }
})

test('Host runtime changes no longer require Dev acceptance and never invent browser requirements', () => {
  const verdict = evaluateVerdict(qa(['plugins/a/src/service.js']))
  assert.equal(verdict.pass, true)
  assert.equal(verdict.dimensions.dev.required, false)
  assert.equal(verdict.dimensions.dev.status, 'not-applicable')
  assert.equal(verdict.dimensions.dev.pass, null)
  assert.equal(verdict.dimensions.dev.target, 'desktop-bot')
  assert.equal(verdict.dimensions.browser.status, 'not-applicable')
})

test('missing, false or truthy non-boolean L0 reports and prior CI failure are rejected', () => {
  for (const report of [null, { pass: false }, { pass: 'true' }]) {
    assert.equal(evaluateVerdict(report, { changedFiles: docsFiles }).pass, false)
  }
  for (const ciStatus of ['failure', 'cancelled', 'skipped', 'pending']) {
    assert.equal(evaluateVerdict(qa(uiFiles), { ciStatus }).pass, false)
  }
})

test('environment cannot turn pending worktree browser verification into a pass, borrow one from Dev, or waive static failure', () => {
  const root = sandbox()
  for (const pass of [true, false]) {
    // Required browser dimension (UI files) plus an L0 report whose pass flag is environment-independent.
    writeFileSync(join(root, 'qa.json'), JSON.stringify({ ...qa(uiFiles), pass }))
    const run = extraEnv => spawnSync(process.execPath, [script, '--report', 'qa.json', '--ci-status', 'success', '--dry-run', '--json'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, ...extraEnv },
    })
    const normal = run({ GITHUB_ACTIONS: '', GITHUB_RUN_ID: '', OMNIMUX_ALLOW_L0_UI_PASS: '' })
    const hosted = run({
      GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '123', OMNIMUX_ALLOW_L0_UI_PASS: '1',
      OMNIMUX_BROWSER_TARGET: 'l2', OMNIMUX_DEV_ACCEPTED: '1', OMNIMUX_REQUIRE_DEV: '1',
    })
    assert.equal(hosted.status, pass ? 0 : 1)
    assert.deepEqual(JSON.parse(hosted.stdout), JSON.parse(normal.stdout))
    const verdict = JSON.parse(hosted.stdout)
    assert.equal(verdict.dimensions.browser.required, true)
    assert.equal(verdict.dimensions.browser.target, 'worktree')
    assert.equal(verdict.dimensions.browser.status, 'pending')
    assert.equal(verdict.dimensions.browser.pass, null)
    // Dev acceptance is Bot-owned (`dev.target: 'desktop-bot'`): it cannot supply the
    // browser pass, and it cannot rescue a failed L0.
    assert.equal(verdict.dimensions.dev.required, false)
    assert.equal(verdict.dimensions.dev.status, 'not-applicable')
    assert.equal(verdict.dimensions.dev.pass, null)
    assert.equal(verdict.dimensions.l0.status, pass ? 'passed' : 'failed')
    assert.equal(verdict.pass, pass)
  }
})

test('obsolete browser and fallback CLI arguments fail and remove old qa:pass', () => {
  const root = sandbox()
  const log = join(root, 'labels.log')
  writeFileSync(join(root, 'qa.json'), JSON.stringify(qa(uiFiles)))
  writeFileSync(join(root, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LABEL_LOG"\n')
  chmodSync(join(root, 'gh'), 0o755)
  for (const args of [['--allow-l0-fallback'], ['--require-browser'], ['--browser-report', 'report.json'], ['--browser-target', 'l2']]) {
    writeFileSync(log, '')
    const result = spawnSync(process.execPath, [script, '--report', 'qa.json', '--pr', '605', '--json', ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, LABEL_LOG: log, GITHUB_REPOSITORY: 'owner/repo' },
    })
    assert.equal(result.status, 1, result.stdout)
    assert.match(readFileSync(log, 'utf8'), /--remove-label qa:pass/)
    assert.doesNotMatch(readFileSync(log, 'utf8'), /--add-label/)
    assert.match(result.stdout, /未知或缺值参数/)
  }
})

test('label API delegates removal and conditional addition', () => {
  for (const pass of [true, false]) {
    const calls = []
    const result = applyVerdictLabel(605, pass, false, { repo: 'owner/repo', execCommand: (_cmd, args) => { calls.push(args.at(-2)); return { status: 0 } } })
    assert.equal(result.ok, true)
    assert.deepEqual(calls, pass ? ['--remove-label', '--add-label'] : ['--remove-label'])
  }
})

test('CLI derives impact from explicit files or strict git diff and clears failure labels', () => {
  const root = sandbox()
  writeFileSync(join(root, 'qa.json'), JSON.stringify({ pass: true }))
  writeFileSync(join(root, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LABEL_LOG"\n')
  chmodSync(join(root, 'gh'), 0o755)
  const log = join(root, 'labels.log')
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}`, LABEL_LOG: log, GITHUB_REPOSITORY: 'owner/repo' }
  const run = args => spawnSync(process.execPath, [script, '--report', 'qa.json', '--pr', '605', '--json', ...args], { cwd: root, env, encoding: 'utf8' })
  const passed = run(['--changed-files', 'docs/guide.md'])
  assert.equal(passed.status, 0, passed.stderr)
  assert.match(readFileSync(log, 'utf8'), /--remove-label qa:pass\n.*--add-label qa:pass/)
  for (const args of [[], ['--files-from-git', '--base', 'missing-ref'], ['--unknown']]) {
    writeFileSync(log, '')
    const failed = run(args)
    assert.equal(failed.status, 1)
    assert.match(readFileSync(log, 'utf8'), /--remove-label qa:pass/)
    assert.doesNotMatch(readFileSync(log, 'utf8'), /--add-label/)
  }
  writeFileSync(join(root, 'x.tsx'), 'export default null\n')
  const ui = run(['--files-from-git', '--base', 'HEAD'])
  assert.equal(ui.status, 0, ui.stderr)
  const uiVerdict = JSON.parse(ui.stdout)
  assert.equal(uiVerdict.impactMatrix.isUiChange, true)
  assert.equal(uiVerdict.impactMatrix.dimensions.browser.target, 'worktree')
  assert.equal(uiVerdict.impactMatrix.dimensions.dev.required, false)
  assert.equal(uiVerdict.impactMatrix.dimensions.dev.target, 'desktop-bot')
  assert.equal(uiVerdict.dimensions.browser.required, true)
  assert.equal(uiVerdict.dimensions.browser.status, 'pending')
  assert.equal(uiVerdict.dimensions.dev.status, 'not-applicable')
  assert.equal(existsSync(join(root, 'docs/evidence')), false)
})

test('workflow passes event-specific diff context and always evaluates failures', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/quality-gate.yml', import.meta.url), 'utf8')
  assert.match(workflow, /QA_BASE:.*pull_request\.base\.sha.*merge_group\.base_sha/)
  assert.match(workflow, /Evaluate CI verdict\n\s+if:.*always\(\)/)
  assert.match(workflow, /--files-from-git --base "\$QA_BASE"/)
  assert.match(workflow, /--ci-status "\$CI_STATUS"/)
  assert.doesNotMatch(workflow, /OMNIMUX_ALLOW_L0_UI_PASS|--allow-l0-fallback|--require-browser|--browser-report/)
  assert.match(workflow, /syncQaPassLabel\(\{ prNumber: process\.env\.PR_NUMBER, pass: false \}\)/)
})

test('verdict aggregation runtime imports only Node built-ins and local zero-dep modules', () => {
  const files = ['ci-verdict.mjs', 'impact-matrix.mjs', 'lib/git-changed-files.mjs', 'qa-label.mjs']
  for (const rel of files) {
    const source = readFileSync(new URL(`./${rel}`, import.meta.url), 'utf8')
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      const specifier = match[1]
      assert.ok(
        specifier.startsWith('node:') || specifier.startsWith('./'),
        `${rel} must stay free of third-party package imports, found ${specifier}`,
      )
    }
  }
  const impactSource = readFileSync(new URL('./impact-matrix.mjs', import.meta.url), 'utf8')
  assert.match(impactSource, /import\('\.\/lib\/git-changed-files\.mjs'\)/)
  assert.doesNotMatch(impactSource, /auto-qa-gate\.mjs/)
})
