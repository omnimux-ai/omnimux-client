import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { materializeInput } from '../engine/remote-media.js'
import { assertLocalVideo } from './pack-video.js'

test('video tools resolve @product/... and image @asset/... via mediaResolver or resolveManagedMedia', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'video-vref-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const imgPath = join(dir, 'cover.png')
  const vidPath = join(dir, 'clip.mp4')
  writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  writeFileSync(vidPath, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]))

  const prodSeat = {
    resolveManagedMedia: (ref) => ref === '@product/prd_img'
      ? { ok: true, path: imgPath }
      : ref === '@product/prd_vid'
        ? { ok: true, path: vidPath }
        : { ok: false, message: 'missing' },
  }
  const assetSeat = {
    resolveManagedMedia: (ref) => ref === '@asset/ast_img' ? { ok: true, path: imgPath } : { ok: false },
    resolveLocalVideo: () => ({ ok: false, message: 'should prefer resolveManagedMedia' }),
  }

  assert.equal(await materializeInput('@product/prd_img', dir, 'img', { productsLibrary: prodSeat }), imgPath)
  assert.equal(await materializeInput('@asset/ast_img', dir, 'img', { assetLibrary: assetSeat }), imgPath)
  assert.equal(await materializeInput(`@"${imgPath}"`, dir, 'img', {}), imgPath)

  const packedVid = await assertLocalVideo('@product/prd_vid', { productsLibrary: prodSeat })
  assert.equal(packedVid.video, vidPath)

  await assert.rejects(
    () => assertLocalVideo('@product/prd_img', { productsLibrary: prodSeat }),
    /must end in \.mp4, \.m4v, \.webm, or \.mov/,
  )
})
