import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMediaStore, sniffSafeMedia } from './media-store.js'

const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary')
const BMP = Buffer.from([0x42, 0x4d, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1a, 0x00, 0x00, 0x00, 0x0c, 0x00, 0x00, 0x00])
const AVIF = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00])
const HEIC = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0x00, 0x00, 0x00, 0x00])

test('social media store sniffs gif/bmp/avif/heic, resolves @product/..., and blocks symlinks & spoofed SVG', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'social-b2-media-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const srcDir = join(root, 'src')
  const mediaDir = join(root, 'media')
  mkdirSync(srcDir, { recursive: true })

  assert.equal(sniffSafeMedia(GIF)?.mimeType, 'image/gif')
  assert.equal(sniffSafeMedia(BMP)?.mimeType, 'image/bmp')
  assert.equal(sniffSafeMedia(AVIF)?.mimeType, 'image/avif')
  assert.equal(sniffSafeMedia(HEIC)?.mimeType, 'image/heic')
  const unknownFtyp = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x78, 0x78, 0x78, 0x78, 0x00, 0x00, 0x00, 0x00])
  assert.equal(sniffSafeMedia(unknownFtyp), null)

  const gifFile = join(srcDir, 'anim.gif')
  const svgSpoof = join(srcDir, 'fake.gif')
  const linkFile = join(srcDir, 'link.gif')
  writeFileSync(gifFile, GIF)
  writeFileSync(svgSpoof, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  symlinkSync(gifFile, linkFile)

  const store = createMediaStore({
    paths: { mediaDir },
    getMediaResolver: () => ({
      async resolveReference(ref) {
        return ref === '@product/prd_1' ? { ok: true, path: gifFile } : { ok: false, message: 'missing' }
      },
    }),
  })

  const staged = await store.stageMedia({ sourcePath: '@product/prd_1' })
  assert.equal(staged.mimeType, 'image/gif')
  await assert.rejects(() => store.stageMedia({ sourcePath: svgSpoof }), (err) => err?.code === 'media-unsupported')
  await assert.rejects(() => store.stageMedia({ sourcePath: linkFile }), (err) => err?.code === 'media-invalid')
})
