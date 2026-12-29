import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { assertSafeLocalMediaPath } from './media-security.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])

test('assertSafeLocalMediaPath allows managed cross-plugin media under DSH_HOME and rejects auth.json', async (t) => {
  const prevDshHome = process.env.DSH_HOME
  const dshHome = realpathSync(mkdtempSync(join(tmpdir(), 'inf-media-sec-')))
  process.env.DSH_HOME = dshHome
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(dshHome, { recursive: true, force: true })
  })

  const prodMedia = join(dshHome, 'omnimux', 'products', 'media')
  const inspMedia = join(dshHome, 'omnimux', 'inspirations', 'media')
  const clipExports = join(dshHome, 'omnimux', 'clip', 'snapshots')
  mkdirSync(prodMedia, { recursive: true })
  mkdirSync(inspMedia, { recursive: true })
  mkdirSync(clipExports, { recursive: true })

  const prodImg = join(prodMedia, 'item.png')
  const inspImg = join(inspMedia, 'cover.png')
  const clipImg = join(clipExports, 'frame.png')
  const authFile = join(dshHome, 'auth.json')
  writeFileSync(prodImg, PNG)
  writeFileSync(inspImg, PNG)
  writeFileSync(clipImg, PNG)
  writeFileSync(authFile, '{"secret":true}')

  assert.equal((await assertSafeLocalMediaPath(prodImg, 'image')).physicalPath, prodImg)
  assert.equal((await assertSafeLocalMediaPath(inspImg, 'image')).physicalPath, inspImg)
  assert.equal((await assertSafeLocalMediaPath(clipImg, 'image')).physicalPath, clipImg)

  await assert.rejects(
    () => assertSafeLocalMediaPath(authFile, 'image'),
    (err) => err?.status === 403 && err?.code === 'forbidden-path',
  )
})
