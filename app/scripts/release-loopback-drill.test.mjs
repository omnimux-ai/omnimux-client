import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runReleaseLoopbackDrill } from './release-loopback-drill.mjs'

const script = fileURLToPath(new URL('./release-loopback-drill.mjs', import.meta.url))

function makeRealFixtureDir(version) {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-drill-fixture-'))
  const payload = Buffer.alloc(2560, 0x41)
  payload.write(`fixture-dmg-${version}`, 0, 'utf8')
  const trailer = Buffer.alloc(512, 0)
  trailer.write('koly', 0, 'ascii')
  const dmg = Buffer.concat([payload, trailer])
  const exe = Buffer.alloc(128, 0)
  exe.write('MZ', 0, 'ascii')
  exe.writeUInt32LE(0x40, 0x3c)
  Buffer.from([0x50, 0x45, 0x00, 0x00]).copy(exe, 0x40)
  Buffer.from(`fixture-exe-${version}`).copy(exe, 0x44)
  writeFileSync(join(dir, `OmniMux-${version}-arm64.dmg`), dmg)
  writeFileSync(join(dir, `OmniMux-${version}-x64.dmg`), dmg)
  writeFileSync(join(dir, `OmniMux-${version}-x64-Setup.exe`), exe)
  return dir
}

test('runReleaseLoopbackDrill passes all 7 real-code updater scenarios', async () => {
  const report = await runReleaseLoopbackDrill()
  assert.equal(report.ok, true, JSON.stringify(report.scenarios.filter(s => !s.ok)))
  assert.equal(report.scenarios.length, 7)
  assert.equal(report.passedCount, 7)
  assert.equal(report.failedCount, 0)
  assert.equal(report.candidateMode, 'synthetic')
})

test('CLI --json exits 0 with structured output and supports real artifact directories', () => {
  const dir = makeRealFixtureDir('2.1.0')
  try {
    const res = spawnSync(process.execPath, [script, '--dir', dir, '--version', '2.1.0', '--json'], { encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
    const parsed = JSON.parse(res.stdout)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.candidateMode, 'real-artifacts')
    assert.equal(parsed.version, '2.1.0')
    assert.equal(parsed.passedCount, 7)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI rejects unknown or incomplete flags with exit code 2', () => {
  const unknown = spawnSync(process.execPath, [script, '--bogus'], { encoding: 'utf8' })
  assert.equal(unknown.status, 2)
  const missingDir = spawnSync(process.execPath, [script, '--dir'], { encoding: 'utf8' })
  assert.equal(missingDir.status, 2)
})
