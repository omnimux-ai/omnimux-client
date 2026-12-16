import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { classifyMediaPath, parseNumstatZ, verifyTrackedMedia } from './verify-tracked-media.mjs'

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

test('parseNumstatZ parses regular and rename/copy NUL-separated records', () => {
  const raw = [
    '-\t-\tdocs/evidence/shot.png',
    '10\t2\tREADME.md',
    '-\t-\t',
    'old/name.png',
    'docs/evidence/renamed.png',
    '',
  ].join('\0')
  assert.deepEqual(parseNumstatZ(raw), [
    { path: 'docs/evidence/shot.png', isBinary: true },
    { path: 'README.md', isBinary: false },
    { path: 'docs/evidence/renamed.png', isBinary: true },
  ])
})

test('classifyMediaPath blocks forbidden media directories, enforces size caps, and passes text/allowlisted assets', () => {
  // Plain text files in docs/evidence pass
  assert.equal(classifyMediaPath('docs/evidence/task-1/report.json', 2048, false).allowed, true)

  // Forbidden media directories fail regardless of size
  for (const forbidden of [
    'docs/evidence/task-1/shot.png',
    'plugins/docs/evidence/task-1/shot.webp',
    'ui-demo/preview-light.png',
    'plugins/plugins/omnimux-market/catalog/covers/home/x.png',
    'plugins/plugins/omnimux-browser/extension/dist/icons/icon-128.png',
  ]) {
    const verdict = classifyMediaPath(forbidden, 512, true)
    assert.equal(verdict.allowed, false, forbidden)
  }

  // Non-allowlisted media fails (README showcase GIFs, app/assets screenshots)
  assert.equal(classifyMediaPath('docs/readme/showcase/demo.gif', 100 * 1024, true).allowed, false)
  assert.equal(classifyMediaPath('app/assets/desktop-hero-zh.png', 100 * 1024, true).allowed, false)

  // Allowlisted desktop/plugin/vendor/fixture assets pass within size caps and fail above caps
  assert.equal(classifyMediaPath('app/vendor/dsh-runtime/pkg.tgz', 10 * 1024 * 1024, true).allowed, true)
  assert.equal(classifyMediaPath('app/dsh-desktop-next/build/app-icon-mac.png', 1500 * 1024, true).allowed, true)
  assert.equal(classifyMediaPath('app/dsh-desktop-next/build/app-icon-mac.png', 3 * 1024 * 1024, true).allowed, false)
  assert.equal(classifyMediaPath('plugins/plugins/omnimux/assets/skill-card-covers/card.webp', 50 * 1024, true).allowed, true)
  assert.equal(classifyMediaPath('plugins/plugins/omnimux/assets/skill-card-covers/card.webp', 300 * 1024, true).allowed, false)
  assert.equal(classifyMediaPath('plugins/plugins/omnimux-viewer/assets/screenshot-1-media.png', 50 * 1024, true).allowed, false)
  assert.equal(classifyMediaPath('plugins/tests/fixtures/sample.png', 16 * 1024, true).allowed, true)
})

test('verifyTrackedMedia works end-to-end in --diff and --staged modes without false positives on legacy untouched media', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'verify-tracked-media-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const git = args => execFileSync('git', ['-C', repo, ...args], { env: gitEnv, encoding: 'utf8' })
  const write = (rel, content) => {
    const abs = join(repo, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
  }

  git(['init', '-b', 'main'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test User'])

  // Seed legacy screenshot in base commit (must NOT fail on later pure code commits)
  write('docs/evidence/legacy/old-shot.png', PNG_HEADER)
  write('README.md', '# repo\n')
  git(['add', '.'])
  git(['commit', '-m', 'base commit'])
  const baseSha = git(['rev-parse', 'HEAD']).trim()

  // Pure code + allowlisted build icon + json report commit passes --diff
  write('app/dsh-desktop-next/build/icon.png', PNG_HEADER)
  write('docs/evidence/new-task/report.json', '{"ok":true}\n')
  write('README.md', '# repo updated\n')
  git(['add', '.'])
  git(['commit', '-m', 'allowlisted change'])
  const cleanHead = git(['rev-parse', 'HEAD']).trim()

  const cleanRes = verifyTrackedMedia({ root: repo, mode: 'diff', base: baseSha, head: cleanHead })
  assert.equal(cleanRes.ok, true, cleanRes.violations.join('\n'))
  assert.equal(cleanRes.checked, 1)

  // Staged forbidden screenshot is blocked in --staged mode
  write('docs/evidence/new-task/shot.png', PNG_HEADER)
  git(['add', 'docs/evidence/new-task/shot.png'])
  const stagedRes = verifyTrackedMedia({ root: repo, mode: 'staged' })
  assert.equal(stagedRes.ok, false)
  assert.ok(stagedRes.violations.some(msg => msg.includes('docs/evidence/new-task/shot.png')))

  // Committed showcase GIF is blocked in --diff mode
  write('docs/readme/showcase/demo.gif', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64)]))
  git(['add', 'docs/readme/showcase/demo.gif'])
  git(['commit', '-m', 'add media'])
  const badHead = git(['rev-parse', 'HEAD']).trim()
  const badDiffRes = verifyTrackedMedia({ root: repo, mode: 'diff', base: baseSha, head: badHead })
  assert.equal(badDiffRes.ok, false)
  assert.equal(badDiffRes.violations.length, 2)

  // Branch diverging behind advancing main uses merge-base, not two-dot diff
  git(['checkout', '-b', 'feature/clean', cleanHead])
  write('README.md', '# feature docs\n')
  git(['add', 'README.md'])
  git(['commit', '-m', 'feature doc change'])
  const featureHead = git(['rev-parse', 'HEAD']).trim()

  git(['checkout', 'main'])
  write('docs/evidence/upstream-other/shot.png', PNG_HEADER)
  git(['add', 'docs/evidence/upstream-other/shot.png'])
  git(['commit', '-m', 'main moved ahead'])
  const movedMain = git(['rev-parse', 'HEAD']).trim()

  const divergedRes = verifyTrackedMedia({ root: repo, mode: 'diff', base: movedMain, head: featureHead })
  assert.equal(divergedRes.ok, true, divergedRes.violations.join('\n'))
  assert.equal(divergedRes.checked, 0)
})
