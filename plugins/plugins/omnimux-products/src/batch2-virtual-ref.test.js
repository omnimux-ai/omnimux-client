import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLibraryStore } from './library.js'
import { resolveProductManagedMedia } from './media-provider.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

test('products library resolves @产品/<name>, @products/<id>.json, and emits canonical media[].ref', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'products-vref-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const mediaDir = join(root, 'media')
  mkdirSync(mediaDir, { recursive: true })
  const imgPath = join(mediaDir, 'headphones.png')
  writeFileSync(imgPath, PNG)

  const paths = { dir: root, mediaDir, libraryFile: join(root, 'library.json') }
  const library = createLibraryStore({ paths })
  const created = library.add({
    name: '降噪耳机',
    selling_points: '主动降噪',
    media: [imgPath],
  })

  assert.equal(created.ref, `@product/${created.id}`)
  assert.equal(created.media.length, 1)
  assert.equal(created.media[0].ref, `@product/${created.id}/${created.media[0].id}`)

  assert.equal(library.getView('@产品/降噪耳机')?.id, created.id)
  assert.equal(library.getView(`@products/${created.id}.json`)?.id, created.id)
  assert.equal(library.getView(`@materials/products/${created.id}.prd`)?.id, created.id)

  const resolved = resolveProductManagedMedia({ library, paths }, `@products/${created.id}.json`)
  assert.equal(resolved.ok, true)
  assert.equal(resolved.productId, created.id)
  assert.equal(resolved.mediaId, created.media[0].id)
  assert.equal(resolved.path, imgPath)

  // A symlink inside the managed root must fail closed with path-denied, never not-managed.
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'products-out-')))
  t.after(() => rmSync(outside, { recursive: true, force: true }))
  const outsidePng = join(outside, 'secret.png')
  writeFileSync(outsidePng, PNG)
  const symlinkPath = join(mediaDir, 'escape.png')
  symlinkSync(outsidePng, symlinkPath)
  const denied = resolveProductManagedMedia({ library, paths }, symlinkPath)
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'path-denied')
  const outsideRes = resolveProductManagedMedia({ library, paths }, outsidePng)
  assert.equal(outsideRes.ok, false)
  assert.equal(outsideRes.reason, 'not-managed')
})
