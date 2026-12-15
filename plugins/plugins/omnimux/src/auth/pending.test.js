import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { createPendingStore } from './pending.js'

describe('createPendingStore async 0600 persistence', () => {
  let dir
  let filePath

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'omx-pending-auth-'))
    filePath = join(dir, 'nested', 'auth-pending.json')
  })

  afterEach(() => {
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  })

  it('keeps pure in-memory behavior when filePath is omitted', () => {
    const store = createPendingStore()
    const flowId = store.save({
      deviceCode: 'dev_mem_only',
      expiresAt: Date.now() + 60_000,
      intervalMs: 2_000,
      siteBaseUrl: 'https://omnimux.ai',
    })
    assert.equal(store.get(flowId)?.deviceCode, 'dev_mem_only')
    store.remove(flowId)
    assert.equal(store.get(flowId), undefined)
  })

  it('persists active flows with 0600 mode across restart and prunes expired/removed flows', async () => {
    const writer = createPendingStore({ filePath })
    const activeId = writer.save({
      deviceCode: 'dev_active_1',
      expiresAt: Date.now() + 60_000,
      intervalMs: 2_000,
      siteBaseUrl: 'https://omnimux.ai',
    })
    const expiredId = writer.save({
      deviceCode: 'dev_expired_1',
      expiresAt: Date.now() - 1_000,
      intervalMs: 2_000,
      siteBaseUrl: 'https://omnimux.ai',
    })
    await writer.flush()

    assert.equal(statSync(filePath).mode & 0o777, 0o600)

    const restarted = createPendingStore({ filePath })
    assert.equal(restarted.get(activeId)?.deviceCode, 'dev_active_1')
    assert.equal(restarted.get(expiredId), undefined)

    restarted.remove(activeId)
    await restarted.flush()
    assert.equal(existsSync(filePath), false)
  })

  it('degrades gracefully when persisted file is corrupt JSON', () => {
    const corruptPath = join(dir, 'corrupt.json')
    writeFileSync(corruptPath, '{ not-valid-json', { mode: 0o600 })
    const store = createPendingStore({ filePath: corruptPath })
    const id = store.save({
      deviceCode: 'dev_recovered',
      expiresAt: Date.now() + 30_000,
      intervalMs: 2_000,
      siteBaseUrl: 'https://omnimux.ai',
    })
    assert.equal(store.get(id)?.deviceCode, 'dev_recovered')
  })
})
