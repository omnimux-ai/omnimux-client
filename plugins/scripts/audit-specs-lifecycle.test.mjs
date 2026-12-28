import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditSpecsLifecycle, formatSummary, parseArgs } from './audit-specs-lifecycle.mjs'

test('auditSpecsLifecycle classifies active, completed, stale, missing-status, and broken links without mutating files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specs-audit-test-'))
  try {
    const nowMs = Date.UTC(2026, 11, 28)
    const oldDate = new Date(nowMs - 60 * 24 * 60 * 60 * 1000)
    const freshDate = new Date(nowMs - 2 * 24 * 60 * 60 * 1000)

    const activeFile = join(dir, 'active.md')
    const doneFile = join(dir, 'done.md')
    const staleFile = join(dir, 'stale.md')
    const bareFile = join(dir, 'bare.md')
    const brokenFile = join(dir, 'broken.md')

    writeFileSync(activeFile, '---\nstatus: active\n---\n# Active\n')
    writeFileSync(doneFile, '---\nstatus: completed\n---\n# Done\n')
    writeFileSync(staleFile, '---\nstatus: active\n---\n# Old Active\n')
    writeFileSync(bareFile, '# Untyped note\n')
    writeFileSync(brokenFile, '---\nstatus: active\n---\nSee [missing](./does-not-exist.md).\n')

    for (const f of [activeFile, doneFile, bareFile, brokenFile]) utimesSync(f, freshDate, freshDate)
    utimesSync(staleFile, oldDate, oldDate)

    const report = auditSpecsLifecycle({ dir, staleDays: 45, nowMs })
    assert.deepEqual(report.counts, {
      total: 5,
      active: 2,
      completedArchiveCandidate: 1,
      staleCandidate: 1,
      missingStatus: 1,
      withBrokenLinks: 1,
    })

    const byName = new Map(report.entries.map((e) => [e.file, e]))
    assert.equal(byName.get('active.md').classification, 'active')
    assert.equal(byName.get('done.md').classification, 'completed-archive-candidate')
    assert.equal(byName.get('stale.md').classification, 'stale-candidate')
    assert.equal(byName.get('bare.md').classification, 'missing-status')
    assert.deepEqual(byName.get('broken.md').brokenLinks, ['./does-not-exist.md'])
    assert.match(formatSummary(report), /with-broken-links: 1/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auditSpecsLifecycle matches Chinese status labels, flags malformed URI links, and rejects empty --stale-days', () => {
  const dir = mkdtempSync(join(tmpdir(), 'specs-audit-zh-'))
  try {
    const nowMs = Date.UTC(2026, 11, 28)
    const freshDate = new Date(nowMs - 24 * 60 * 60 * 1000)
    const zhDone = join(dir, 'zh-done.md')
    const zhActive = join(dir, 'zh-active.md')
    const badUri = join(dir, 'bad-uri.md')

    writeFileSync(zhDone, '# 中文已完成\n状态：已完成\n')
    writeFileSync(zhActive, '# 中文进行中\n状态：进行中\n')
    writeFileSync(badUri, '状态：进行中\nSee [bad](%E0%A4%A).\n')
    for (const f of [zhDone, zhActive, badUri]) utimesSync(f, freshDate, freshDate)

    const report = auditSpecsLifecycle({ dir, staleDays: 45, nowMs })
    const byName = new Map(report.entries.map((e) => [e.file, e]))
    assert.equal(byName.get('zh-done.md').classification, 'completed-archive-candidate')
    assert.equal(byName.get('zh-active.md').classification, 'active')
    assert.equal(byName.get('bad-uri.md').classification, 'active')
    assert.deepEqual(byName.get('bad-uri.md').brokenLinks, ['%E0%A4%A'])
    assert.throws(() => parseArgs(['--stale-days', '']), /--stale-days/)
    assert.throws(() => parseArgs(['--stale-days']), /--stale-days/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('auditSpecsLifecycle reads real repository specs directory read-only', () => {
  const report = auditSpecsLifecycle()
  assert.ok(report.counts.total > 0)
  assert.equal(
    report.counts.active + report.counts.completedArchiveCandidate + report.counts.staleCandidate + report.counts.missingStatus,
    report.counts.total,
  )
})
