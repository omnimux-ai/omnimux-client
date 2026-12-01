import assert from 'node:assert/strict'
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { copyIntoVault } from './ingest.js'

const ASYNC_CLOSE_FLUSH_MS = 60

let root
let vaultRoot
let destDir
let srcFile
let probeFile

/** @param {number | null} fd */
function closeBestEffort(fd) {
  if (typeof fd !== 'number') return
  try {
    closeSync(fd)
  } catch {
    // Ignore cleanup errors when a failing test already triggered async EBADF.
  }
}

/** @param {number} fd */
async function assertFdStaysLiveAfterFlush(fd) {
  try {
    await delay(ASYNC_CLOSE_FLUSH_MS)
    assert.equal(fstatSync(fd).isFile(), true)
    closeSync(fd)
  } catch (err) {
    closeBestEffort(fd)
    throw err
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'assets-fd-ownership-'))
  vaultRoot = join(root, 'vault')
  destDir = join(vaultRoot, 'data', 'files', 'ast_fd')
  srcFile = join(root, 'source.png')
  probeFile = join(root, 'probe.txt')
  mkdirSync(root, { recursive: true })
  writeFileSync(srcFile, 'trusted-bytes')
  writeFileSync(probeFile, 'live-probe-fd')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('copyIntoVault borrowed-fd ownership', () => {
  it('does not async-close a reused fd slot after temp publish failure', async () => {
    let capturedTmpFd = null
    let probeFd = null
    try {
      await assert.rejects(
        () => copyIntoVault({
          sourceAbs: srcFile,
          destDir,
          vaultRoot,
          originalName: 'publish-fail.png',
          fs: {
            openSync(filePath, flags, mode) {
              const fd = openSync(filePath, flags, mode)
              if ((flags & constants.O_CREAT) !== 0) capturedTmpFd = fd
              return fd
            },
            linkSync() {
              // Allocate the just-freed fd slot immediately before error cleanup calls write.destroy().
              probeFd = openSync(probeFile, 'r')
              throw Object.assign(new Error('destination already exists'), { code: 'EEXIST' })
            },
          },
        }),
        (err) => err?.code === 'path-denied',
      )
      assert.equal(typeof capturedTmpFd, 'number')
      assert.equal(probeFd, capturedTmpFd)
      await assertFdStaysLiveAfterFlush(probeFd)
      probeFd = null
    } finally {
      closeBestEffort(probeFd)
    }
  })

  it('keeps caller-owned sourceFd open after publish failure', async () => {
    let srcFd = openSync(srcFile, 'r')
    try {
      await assert.rejects(
        () => copyIntoVault({
          sourceAbs: srcFile,
          sourceFd: srcFd,
          destDir,
          vaultRoot,
          originalName: 'verified-publish-fail.png',
          fs: {
            linkSync() {
              throw Object.assign(new Error('destination already exists'), { code: 'EEXIST' })
            },
          },
        }),
        (err) => err?.code === 'path-denied',
      )
      await assertFdStaysLiveAfterFlush(srcFd)
      srcFd = null
    } finally {
      closeBestEffort(srcFd)
    }
  })

  it('keeps caller-owned sourceFd open when write stream aborts pipeline', async () => {
    let srcFd = openSync(srcFile, 'r')
    try {
      await assert.rejects(
        () => copyIntoVault({
          sourceAbs: srcFile,
          sourceFd: srcFd,
          destDir,
          vaultRoot,
          originalName: 'verified-write-abort.png',
          fs: {
            createWriteStream() {
              return new Writable({
                write(_chunk, _encoding, callback) {
                  callback(new Error('simulated disk error'))
                },
              })
            },
          },
        }),
        (err) => err?.code === 'internal',
      )
      await assertFdStaysLiveAfterFlush(srcFd)
      srcFd = null
    } finally {
      closeBestEffort(srcFd)
    }
  })
})
