import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanArtifacts, parseCleanTmpArgs } from './clean-tmp.mjs'

describe('clean-tmp script', () => {
  const scriptPath = fileURLToPath(new URL('./clean-tmp.mjs', import.meta.url))
  let sandboxDir = null
  let tmpDir = ''
  let agentsPath = ''
  let dummyFilePath = ''
  let nestedDirPath = ''
  let nestedFilePath = ''

  before(() => {
    sandboxDir = mkdtempSync(join(tmpdir(), 'omnimux-clean-legacy-'))
    tmpDir = join(sandboxDir, '.tmp')
    agentsPath = join(tmpDir, 'AGENTS.md')
    dummyFilePath = join(tmpDir, 'dummy-probe.json')
    nestedDirPath = join(tmpDir, 'nested-probe')
    nestedFilePath = join(nestedDirPath, 'dump.log')
    mkdirSync(nestedDirPath, { recursive: true })
    writeFileSync(agentsPath, '# Test AGENTS\n', 'utf8')
    writeFileSync(dummyFilePath, '{"probe":true}', 'utf8')
    writeFileSync(nestedFilePath, 'log entry', 'utf8')
  })

  after(() => {
    if (sandboxDir) {
      rmSync(sandboxDir, { recursive: true, force: true })
    }
  })

  it('removes ephemeral payloads while preserving .tmp/AGENTS.md', () => {
    const res = spawnSync('node', [scriptPath], {
      cwd: sandboxDir,
      encoding: 'utf8',
    })
    assert.equal(res.status, 0)
    assert.equal(existsSync(agentsPath), true, 'AGENTS.md must be preserved')
    assert.equal(existsSync(dummyFilePath), false, 'dummy-probe.json must be incinerated')
    assert.equal(existsSync(nestedDirPath), false, 'nested-probe directory must be incinerated')
  })
})

describe('clean-tmp stale and dist mode', () => {
  const DAY_MS = 86_400_000
  const setMtimeAgeDays = (targetPath, ageDays, nowMs) => {
    const t = new Date(nowMs - ageDays * DAY_MS)
    utimesSync(targetPath, t, t)
  }

  const runCmd = (cmd, args, cwd) => {
    const res = spawnSync(cmd, args, { cwd, encoding: 'utf8' })
    if (res.status !== 0) {
      throw new Error(`${cmd} ${args.join(' ')} failed (${res.status}): ${res.stderr}`)
    }
  }

  function setupRepoFixture(t, version = '2.0.32') {
    const root = mkdtempSync(join(tmpdir(), 'omnimux-clean-stale-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    runCmd('git', ['init', '-b', 'main'], root)
    runCmd('git', ['config', 'user.name', 'clean-test'], root)
    runCmd('git', ['config', 'user.email', 'clean@example.test'], root)

    mkdirSync(join(root, '.tmp'), { recursive: true })
    mkdirSync(join(root, 'plugins/.tmp'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/dist/mac-release'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/dist/release-runs'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/dist/release-download'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/dist/release-assets/arm64'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/dist/mac-smoke'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/.desktop-build/downloads'), { recursive: true })

    writeFileSync(join(root, 'app/dsh-desktop-next/package.json'), JSON.stringify({ name: 'dsh-desktop-next', version }) + '\n')
    writeFileSync(join(root, '.tmp/AGENTS.md'), '# tracked tmp instructions\n')
    writeFileSync(join(root, '.tmp/tracked-keep.txt'), 'tracked content\n')
    runCmd('git', ['add', '-f', 'app/dsh-desktop-next/package.json', '.tmp/AGENTS.md', '.tmp/tracked-keep.txt'], root)
    runCmd('git', ['commit', '-m', 'seed'], root)
    return root
  }

  it('dry-run reports stale .tmp and old dist artifacts without deleting anything', (t) => {
    const nowMs = Date.now()
    const root = setupRepoFixture(t, '2.0.32')

    const staleTmp = join(root, '.tmp/old-dir')
    const staleTmpFile = join(staleTmp, 'trace.log')
    const staleDist = join(root, 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.31-arm64.dmg')
    mkdirSync(staleTmp, { recursive: true })
    writeFileSync(staleTmpFile, 'old log\n')
    writeFileSync(staleDist, 'old dmg\n')
    setMtimeAgeDays(staleTmpFile, 10, nowMs)
    setMtimeAgeDays(staleTmp, 10, nowMs)
    setMtimeAgeDays(staleDist, 10, nowMs)

    const dry = cleanArtifacts({ repoRoot: root, stale: true, dryRun: true, nowMs })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.removed.some((item) => item.relPath === '.tmp/old-dir'), true)
    assert.equal(dry.removed.some((item) => item.relPath === 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.31-arm64.dmg'), true)
    assert.equal(existsSync(staleTmpFile), true)
    assert.equal(existsSync(staleDist), true)
  })

  it('removes >7d .tmp payloads while preserving AGENTS.md, tracked files, recent nested dirs, and symlink targets', (t) => {
    const nowMs = Date.now()
    const root = setupRepoFixture(t, '2.0.32')
    const outsideTarget = join(root, 'outside-secret-dir')
    const outsideFile = join(outsideTarget, 'keep.txt')
    mkdirSync(outsideTarget, { recursive: true })
    writeFileSync(outsideFile, 'must remain intact\n')

    // Tracked file intentionally aged >7d must be protected.
    setMtimeAgeDays(join(root, '.tmp/AGENTS.md'), 30, nowMs)
    setMtimeAgeDays(join(root, '.tmp/tracked-keep.txt'), 30, nowMs)

    // Old dir in root .tmp and plugins/.tmp.
    const oldRootDir = join(root, '.tmp/stale-review')
    const oldRootFile = join(oldRootDir, 'dump.txt')
    mkdirSync(oldRootDir, { recursive: true })
    writeFileSync(oldRootFile, 'old\n')
    setMtimeAgeDays(oldRootFile, 9, nowMs)
    setMtimeAgeDays(oldRootDir, 9, nowMs)

    const oldPluginTmp = join(root, 'plugins/.tmp/stale-plugin.log')
    writeFileSync(oldPluginTmp, 'old plugin\n')
    setMtimeAgeDays(oldPluginTmp, 8, nowMs)

    // Fresh entry <7d.
    const freshFile = join(root, '.tmp/fresh-probe.log')
    writeFileSync(freshFile, 'fresh\n')
    setMtimeAgeDays(freshFile, 2, nowMs)

    // Old parent directory whose nested grandchild was touched 1 day ago (must NOT delete).
    const activeParent = join(root, '.tmp/old-parent-active-child')
    const activeSub = join(activeParent, 'nested')
    const activeLeaf = join(activeSub, 'recent.txt')
    mkdirSync(activeSub, { recursive: true })
    writeFileSync(activeLeaf, 'active\n')
    setMtimeAgeDays(activeLeaf, 1, nowMs)
    setMtimeAgeDays(activeSub, 14, nowMs)
    setMtimeAgeDays(activeParent, 14, nowMs)

    // Symlink in .tmp pointing outside (unlink symlink itself only, never touch outsideTarget).
    const symEntry = join(root, '.tmp/old-link')
    symlinkSync(outsideTarget, symEntry)
    const oldDate = new Date(nowMs - 10 * DAY_MS)
    runCmd('touch', ['-h', '-t', formatTouchStamp(oldDate), symEntry], root)

    const res = cleanArtifacts({ repoRoot: root, stale: true, nowMs })
    assert.equal(existsSync(join(root, '.tmp/AGENTS.md')), true)
    assert.equal(existsSync(join(root, '.tmp/tracked-keep.txt')), true)
    assert.equal(existsSync(oldRootDir), false)
    assert.equal(existsSync(oldPluginTmp), false)
    assert.equal(existsSync(freshFile), true)
    assert.equal(existsSync(activeLeaf), true)
    assert.equal(existsSync(symEntry), false, 'stale symlink itself should be unlinked')
    assert.equal(readFileSync(outsideFile, 'utf8'), 'must remain intact\n', 'symlink target must never be deleted')
    assert.equal(res.skipped.some((s) => s.relPath === '.tmp/tracked-keep.txt' && s.reason === 'tracked-git-entry'), true)
    assert.equal(res.skipped.some((s) => s.relPath === '.tmp/old-parent-active-child' && s.reason === 'within-max-age'), true)
  })

  it('prunes old-version desktop dist artifacts while protecting active version and .desktop-build/downloads', (t) => {
    const nowMs = Date.now()
    const root = setupRepoFixture(t, '2.0.32')

    const oldReleaseDmg = join(root, 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.31-arm64.dmg')
    const boundaryTrapDmg = join(root, 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.3-arm64.dmg')
    const currentReleaseDmg = join(root, 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.32-arm64.dmg')
    const oldRunDir = join(root, 'app/dsh-desktop-next/dist/release-runs/2.0.31-2026-11-01T00-00-00Z')
    const currentRunDir = join(root, 'app/dsh-desktop-next/dist/release-runs/2.0.32-2026-12-01T00-00-00Z')
    const oldAsset = join(root, 'app/dsh-desktop-next/dist/release-assets/arm64/OmniMux-2.0.31-arm64.zip')
    const oldSmoke = join(root, 'app/dsh-desktop-next/dist/mac-smoke/mac-arm64')
    const oldDownload = join(root, 'app/dsh-desktop-next/.desktop-build/downloads/electron-v39.zip')

    for (const file of [oldReleaseDmg, boundaryTrapDmg, currentReleaseDmg, oldAsset, oldDownload]) {
      writeFileSync(file, 'payload\n')
      setMtimeAgeDays(file, 15, nowMs)
    }
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/dist/release-assets/arm64'), 15, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/dist/release-assets'), 15, nowMs)
    mkdirSync(oldRunDir, { recursive: true })
    writeFileSync(join(oldRunDir, 'summary.json'), '{}\n')
    setMtimeAgeDays(join(oldRunDir, 'summary.json'), 15, nowMs)
    setMtimeAgeDays(oldRunDir, 15, nowMs)

    mkdirSync(currentRunDir, { recursive: true })
    writeFileSync(join(currentRunDir, 'summary.json'), '{}\n')
    setMtimeAgeDays(join(currentRunDir, 'summary.json'), 15, nowMs)
    setMtimeAgeDays(currentRunDir, 15, nowMs)

    mkdirSync(oldSmoke, { recursive: true })
    writeFileSync(join(oldSmoke, 'app.txt'), 'smoke\n')
    setMtimeAgeDays(join(oldSmoke, 'app.txt'), 15, nowMs)
    setMtimeAgeDays(oldSmoke, 15, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/dist/mac-smoke'), 15, nowMs)

    const pass1 = cleanArtifacts({ repoRoot: root, stale: true, nowMs })
    assert.equal(existsSync(oldReleaseDmg), false)
    assert.equal(existsSync(boundaryTrapDmg), false, '2.0.3 must not match currentVersion 2.0.32')
    assert.equal(existsSync(oldRunDir), false)
    assert.equal(existsSync(oldAsset), false)
    assert.equal(existsSync(join(root, 'app/dsh-desktop-next/dist/release-assets')), false, 'emptied stale container dirs should be removed')
    assert.equal(existsSync(join(root, 'app/dsh-desktop-next/dist/release-download')), true, 'fresh empty container dir must be preserved under --stale')
    assert.equal(existsSync(join(root, 'app/dsh-desktop-next/dist/mac-smoke')), false)
    assert.equal(existsSync(currentReleaseDmg), true, 'current version DMG protected by default')
    assert.equal(existsSync(currentRunDir), true, 'current version run dir protected by default')
    assert.equal(existsSync(oldDownload), true, '.desktop-build/downloads must never be pruned')
    assert.equal(pass1.skipped.some((s) => s.relPath === 'app/dsh-desktop-next/dist/mac-release/OmniMux-2.0.32-arm64.dmg' && s.reason === 'current-version'), true)

    cleanArtifacts({ repoRoot: root, stale: true, includeCurrentVersion: true, nowMs })
    assert.equal(existsSync(currentReleaseDmg), false, '--include-current-version allows pruning stale active version')
    assert.equal(existsSync(currentRunDir), false)
    assert.equal(existsSync(oldDownload), true)
  })

  it('works cleanly in non-Git directories and fails closed on malformed desktop package.json', (t) => {
    const nowMs = Date.now()
    const nonGit = mkdtempSync(join(tmpdir(), 'omnimux-clean-nongit-'))
    t.after(() => rmSync(nonGit, { recursive: true, force: true }))
    const tmpSub = join(nonGit, '.tmp')
    const distSub = join(nonGit, 'app/dsh-desktop-next/dist')
    mkdirSync(tmpSub, { recursive: true })
    mkdirSync(distSub, { recursive: true })
    const oldTmp = join(tmpSub, 'stale.txt')
    const freshTmp = join(tmpSub, 'fresh.txt')
    const staleDmg = join(distSub, 'OmniMux-2.0.31-arm64.dmg')
    writeFileSync(oldTmp, 'old\n')
    writeFileSync(freshTmp, 'fresh\n')
    writeFileSync(staleDmg, 'dmg\n')
    setMtimeAgeDays(oldTmp, 10, nowMs)
    setMtimeAgeDays(freshTmp, 1, nowMs)
    setMtimeAgeDays(staleDmg, 10, nowMs)

    const nonGitRes = cleanArtifacts({ repoRoot: nonGit, stale: true, nowMs })
    assert.equal(existsSync(oldTmp), false)
    assert.equal(existsSync(freshTmp), true)
    assert.equal(existsSync(staleDmg), false)
    assert.equal(nonGitRes.removed.length, 2)

    // Malformed desktop package.json must fail closed and retain stale dist artifacts.
    writeFileSync(join(nonGit, 'app/dsh-desktop-next/package.json'), '{not-valid-json')
    const protectedDmg = join(distSub, 'OmniMux-2.0.32-arm64.dmg')
    writeFileSync(protectedDmg, 'keep\n')
    setMtimeAgeDays(protectedDmg, 20, nowMs)
    assert.throws(() => cleanArtifacts({ repoRoot: nonGit, stale: true, nowMs }), /cannot parse desktop version/)
    assert.equal(existsSync(protectedDmg), true)

    const cliFail = spawnSync('node', ['scripts/clean-tmp.mjs', '--stale', '--repo-root', nonGit], { encoding: 'utf8' })
    assert.equal(cliFail.status, 1)
    assert.match(cliFail.stderr, /cannot parse desktop version/)
    assert.equal(existsSync(protectedDmg), true)
  })

  it('rejects unknown flags and invalid max-age-days on CLI', () => {
    assert.throws(() => parseCleanTmpArgs(['--bogus']), /unknown flag/)
    assert.throws(() => parseCleanTmpArgs(['--max-age-days', '-1']), /non-negative/)
    const cliErr = spawnSync('node', ['scripts/clean-tmp.mjs', '--unknown-flag'], { encoding: 'utf8' })
    assert.equal(cliErr.status, 1)
    assert.match(cliErr.stderr, /unknown flag/)
  })

  it('prunes stale .desktop-build targets and runtime while protecting downloads and recent builds', (t) => {
    const nowMs = Date.now()
    const root = setupRepoFixture(t, '2.0.32')
    const staleDownload = join(root, 'app/dsh-desktop-next/.desktop-build/downloads/cached.zip')
    const staleRuntime = join(root, 'app/dsh-desktop-next/.desktop-build/runtime/bin.txt')
    const staleArm64 = join(root, 'app/dsh-desktop-next/.desktop-build/targets/arm64/app.txt')
    const freshX64 = join(root, 'app/dsh-desktop-next/.desktop-build/targets/x64/app.txt')

    mkdirSync(join(root, 'app/dsh-desktop-next/.desktop-build/runtime'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/.desktop-build/targets/arm64'), { recursive: true })
    mkdirSync(join(root, 'app/dsh-desktop-next/.desktop-build/targets/x64'), { recursive: true })
    writeFileSync(staleDownload, 'keep download\n')
    writeFileSync(staleRuntime, 'old runtime\n')
    writeFileSync(staleArm64, 'old arm64\n')
    writeFileSync(freshX64, 'fresh x64\n')

    setMtimeAgeDays(staleDownload, 20, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/.desktop-build/downloads'), 20, nowMs)
    setMtimeAgeDays(staleRuntime, 12, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/.desktop-build/runtime'), 12, nowMs)
    setMtimeAgeDays(staleArm64, 12, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/.desktop-build/targets/arm64'), 12, nowMs)
    setMtimeAgeDays(freshX64, 1, nowMs)
    setMtimeAgeDays(join(root, 'app/dsh-desktop-next/.desktop-build/targets/x64'), 1, nowMs)

    const res = cleanArtifacts({ repoRoot: root, stale: true, nowMs })
    assert.equal(existsSync(staleDownload), true, '.desktop-build/downloads must remain protected')
    assert.equal(existsSync(staleRuntime), false, 'stale .desktop-build/runtime must be removed')
    assert.equal(existsSync(staleArm64), false, 'stale .desktop-build/targets/arm64 must be removed')
    assert.equal(existsSync(freshX64), true, 'recent .desktop-build/targets/x64 must be preserved')
    assert.equal(res.removed.some((item) => item.category === 'desktop-build' && item.relPath === 'app/dsh-desktop-next/.desktop-build/targets/arm64'), true)
  })
})

function formatTouchStamp(date) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}.${pad(date.getSeconds())}`
}
