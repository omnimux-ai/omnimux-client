import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { ROUTE_PREFIX } from '../constants.js'
import { registerSocialRoutes } from '../http-routes.js'
import { createMediaStore } from './media-store.js'

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00])

const tempDirs = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('evidence screenshot store and hardened preview route', () => {
  it('saves valid JPEG/PNG, rejects unsafe payloads/IDs/symlinks, and evicts oldest entries via LRU', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-ev-'))
    tempDirs.push(dir)
    const mediaStore = createMediaStore({ paths: { mediaDir: dir } })

    const ev1 = await mediaStore.saveEvidenceImage({ bytes: JPEG_BYTES, taskId: 'pt_one', maxFiles: 2 })
    assert.match(ev1.id, /^ev_pt_one_[a-f0-9]{12}\.jpg$/)
    assert.equal(ev1.mimeType, 'image/jpeg')

    const ev1Path = join(dir, 'evidence', ev1.id)
    const oldTime = new Date(Date.now() - 60_000)
    await utimes(ev1Path, oldTime, oldTime)

    const ev2 = await mediaStore.saveEvidenceImage({ bytes: PNG_BYTES, taskId: 'pt_two', maxFiles: 2 })
    assert.equal(ev2.mimeType, 'image/png')

    const ev3 = await mediaStore.saveEvidenceImage({ bytes: JPEG_BYTES, taskId: 'pt_three', maxFiles: 2 })
    const files = (await readdir(join(dir, 'evidence'))).sort()
    assert.equal(files.length, 2)
    assert.equal(files.includes(ev1.id), false)
    assert.equal(files.includes(ev2.id), true)
    assert.equal(files.includes(ev3.id), true)

    await assert.rejects(
      () => mediaStore.saveEvidenceImage({ bytes: Buffer.from('<svg></svg>'), taskId: 'pt_bad' }),
      /JPEG or PNG/,
    )
    await assert.rejects(() => mediaStore.openEvidencePreview('../etc/passwd'), /Invalid evidence/)
    await assert.rejects(() => mediaStore.openEvidencePreview('ev_bad.svg'), /Invalid evidence/)

    const outside = join(dir, 'outside.jpg')
    await writeFile(outside, JPEG_BYTES)
    const linkId = 'ev_linkcheck_abcdef123456.jpg'
    await symlink(outside, join(dir, 'evidence', linkId))
    await assert.rejects(() => mediaStore.openEvidencePreview(linkId), /symlink/)
  })

  it('serves evidence preview with nosniff, sandbox CSP, and same-origin CORP headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-ev-http-'))
    tempDirs.push(dir)
    const mediaStore = createMediaStore({ paths: { mediaDir: dir } })
    const ev = await mediaStore.saveEvidenceImage({ bytes: JPEG_BYTES, taskId: 'pt_http' })

    let route = null
    registerSocialRoutes(
      { register(r) { route = r; return () => {} } },
      { openPublishEvidencePreview: (id) => mediaStore.openEvidencePreview(id) },
    )

    let capturedStatus = 0
    let capturedHeaders = {}
    const res = new PassThrough()
    res.writeHead = (status, headers = {}) => {
      capturedStatus = status
      capturedHeaders = headers
    }
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    const done = new Promise((resolve) => res.once('end', resolve))
    const req = { method: 'GET', url: `${ROUTE_PREFIX}/publish/evidence/${ev.id}`, headers: {} }
    await route.handler(req, res, { principal: { kind: 'owner' } })
    await done

    assert.equal(capturedStatus, 200)
    assert.equal(capturedHeaders['X-Content-Type-Options'], 'nosniff')
    assert.equal(capturedHeaders['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(capturedHeaders['Cross-Origin-Resource-Policy'], 'same-origin')
    assert.equal(capturedHeaders['Content-Type'], 'image/jpeg')
    assert.deepEqual(Buffer.concat(chunks), JPEG_BYTES)
  })
})
