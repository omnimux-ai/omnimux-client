import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  atomicWriteFile,
  atomicWriteFileSync,
  atomicWriteJson,
  atomicWriteJsonSync,
} from '../src/atomic-write.js'

describe('@omnimux/host-kit atomic-write', () => {
  it('writes files and JSON atomically with restrictive permissions and clean dir', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'host-kit-atomic-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const syncPath = join(dir, 'nested', 'secret.json')
    atomicWriteJsonSync(syncPath, { ok: true }, { mode: 0o600, dirMode: 0o700 })
    assert.equal(readFileSync(syncPath, 'utf8'), '{\n  "ok": true\n}\n')
    if (process.platform !== 'win32') {
      assert.equal(statSync(syncPath).mode & 0o777, 0o600)
    }
    atomicWriteFileSync(syncPath, 'replaced')
    assert.equal(readFileSync(syncPath, 'utf8'), 'replaced')

    const asyncPath = join(dir, 'async', 'state.json')
    await atomicWriteJson(asyncPath, { count: 2 }, { mode: 0o600, dirMode: 0o700 })
    assert.equal(readFileSync(asyncPath, 'utf8'), '{\n  "count": 2\n}\n')
    await atomicWriteFile(asyncPath, Buffer.from([1, 2, 3]))
    assert.deepEqual(readFileSync(asyncPath), Buffer.from([1, 2, 3]))

    assert.deepEqual(readdirSync(join(dir, 'nested')), ['secret.json'])
    assert.deepEqual(readdirSync(join(dir, 'async')), ['state.json'])
  })

  it('retries transient EBUSY renames on custom fs and cleans up temp file on permanent failure', () => {
    let attempts = 0
    let removed = 0
    const mockFs = {
      mkdirSync() {},
      writeFileSync() {},
      renameSync() {
        attempts += 1
        if (attempts < 3) {
          const err = new Error('resource busy')
          err.code = 'EBUSY'
          throw err
        }
      },
      rmSync() {
        removed += 1
      },
    }
    atomicWriteFileSync('/virtual/file.txt', 'hello', { fs: mockFs, retries: 3, retryDelayMs: 1 })
    assert.equal(attempts, 3)
    assert.equal(removed, 0)

    let failedRemoved = 0
    const failingFs = {
      mkdirSync() {},
      writeFileSync() {},
      renameSync() {
        const err = new Error('locked')
        err.code = 'EBUSY'
        throw err
      },
      unlinkSync() {
        failedRemoved += 1
      },
    }
    assert.throws(
      () => atomicWriteFileSync('/virtual/fail.txt', 'hello', { fs: failingFs, retries: 1, retryDelayMs: 1 }),
      { code: 'EBUSY' },
    )
    assert.equal(failedRemoved, 1)
  })
})
