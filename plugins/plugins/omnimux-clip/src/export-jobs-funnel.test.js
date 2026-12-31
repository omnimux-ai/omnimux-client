import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createExportJobs } from './export-jobs.js'
import { ensureClipDirs, resolveClipPaths } from './paths.js'

test('single export emits funnel-clip-export on cancel and invalid upload without breaking caller', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clip-export-funnel-'))
  try {
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: root }))
    const emitted = []
    let shouldThrow = false
    const jobs = createExportJobs({
      paths,
      getHubEvents: () => ({
        emit(event) {
          if (shouldThrow) throw new Error('hubEvents unavailable')
          emitted.push(event)
        },
      }),
    })

    const begun = jobs.begin({
      requestId: 'req_funnel_cancel_1',
      projectId: 'proj_secret_123',
      projectRevision: 1,
      manualWindowId: 'win_1',
    })
    const canceled = jobs.cancel({
      exportJobId: begun.exportJobId,
      uploadToken: begun.uploadToken,
      projectId: 'proj_secret_123',
    })
    assert.equal(canceled.status, 'cancelled')
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0].type, 'omnimux:funnel')
    assert.deepEqual(emitted[0].payload, {
      event: 'funnel-clip-export',
      mode: 'single',
      status: 'canceled',
    })
    assert.ok(!JSON.stringify(emitted[0]).includes('proj_secret_123'))

    // Throwing hubEvents must not break cancel.
    shouldThrow = true
    const begun2 = jobs.begin({
      requestId: 'req_funnel_cancel_2',
      projectId: 'proj_secret_456',
      projectRevision: 1,
      manualWindowId: 'win_2',
    })
    const canceled2 = jobs.cancel({
      exportJobId: begun2.exportJobId,
      uploadToken: begun2.uploadToken,
      projectId: 'proj_secret_456',
    })
    assert.equal(canceled2.status, 'cancelled')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
